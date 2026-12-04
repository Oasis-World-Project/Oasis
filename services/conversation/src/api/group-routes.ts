// 群的接口：建群、成员（群主拉好友）、群里的 AI、发消息、推送。非成员读取或操作一律 404。
// 两个好友的私聊读消息、发消息、推送也用这里的接口（GET、messages、events）；清空（clear）、重命名（title）
// 三种房间（群、好友的私聊、和 AI 的私聊）都走这里。
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  AddGroupAiBody,
  AddGroupMemberBody,
  AssignEditBody,
  CreateGroupBody,
  GroupAiRoleBody,
  GroupNicknameBody,
  GroupOptionsPatch,
  GroupSendBody,
  inFlux,
  RoomTitleBody,
  VaultDepositBody,
} from '@oasis/contracts/group';
import { ConfirmBody, SetupBody } from '@oasis/contracts/conversation';
import { HttpError, parseWith, requireUserId, type ServiceApp } from '@oasis/service-kit';
import type { GroupPlace } from '../service/group-place.ts';
import type { GroupService } from '../service/group-service.ts';
import type { RoomEdit } from '../service/room-edit.ts';
import { createRoomWake, type RoomWake } from '../service/room-wake.ts';

const Id = z.object({ id: z.uuid() });
const AiParams = Id.extend({ key: z.string().min(1).max(50) });
const MessageParams = Id.extend({ messageId: z.uuid() });
const Cursor = z
  .object({
    after: z.coerce.number().int().nonnegative().safe().optional(),
    before: z.coerce.number().int().positive().safe().optional(),
  })
  .refine(
    (value) => value.after === undefined || value.before === undefined,
    '不能同时指定前后游标',
  );
export function registerGroupRoutes(
  app: ServiceApp,
  groups: GroupService,
  /** 各人在群里的家、等他点的确认卡 */
  place: GroupPlace,
  /** 清空、重命名（群、好友的私聊、和 AI 的私聊同一套） */
  edit: RoomEdit,
  streamLimit: number,
  /** 每个群现在有几条推送连着：有人开着群，「积极参与」的 AI 才会自己起话头 */
  watching = new Map<string, number>(),
  /** 房间里的消息变了就叫醒它的推送 */
  rooms: Pick<RoomWake, 'wait'> = createRoomWake(),
) {
  const streams = new Map<string, Set<AbortController>>();
  app.addHook('preClose', async () => {
    for (const group of streams.values()) for (const controller of group) controller.abort();
  });
  app.get('/v1/groups', async (request) => ({ groups: await groups.list(requireUserId(request)) }));
  app.post('/v1/groups', async (request, reply) => {
    const body = parseWith(CreateGroupBody, request.body);
    return reply.code(201).send(await groups.create(requireUserId(request), body, request.id));
  });
  app.get('/v1/groups/:id', async (request) =>
    groups.get(
      requireUserId(request),
      parseWith(Id, request.params).id,
      parseWith(Cursor, request.query),
    ),
  );
  /** 群主改群的设置：光色、发言方式、分工方式 */
  app.put('/v1/groups/:id/options', async (request) =>
    groups.setOptions(
      requireUserId(request),
      parseWith(Id, request.params).id,
      parseWith(GroupOptionsPatch, request.body),
    ),
  );
  /** 群主叫一个 AI 进群 */
  app.post('/v1/groups/:id/ais', async (request) =>
    groups.addAi(
      requireUserId(request),
      parseWith(Id, request.params).id,
      parseWith(AddGroupAiBody, request.body).key,
      request.id,
    ),
  );
  /** 群主写这个 AI 在群里负责什么 */
  app.put('/v1/groups/:id/ais/:key', async (request) => {
    const { id, key } = parseWith(AiParams, request.params);
    const { role } = parseWith(GroupAiRoleBody, request.body);
    return groups.setRole(requireUserId(request), id, key, role);
  });
  /** 群主把一个 AI 移出群 */
  app.delete('/v1/groups/:id/ais/:key', async (request, reply) => {
    const { id, key } = parseWith(AiParams, request.params);
    await groups.removeAi(requireUserId(request), id, key);
    return reply.code(204).send();
  });
  /** 打开群时调：我和群里每个 AI 干活的地方现在就备好，备好了回 204；备不成回错误 */
  app.post('/v1/groups/:id/prepare', async (request, reply) => {
    await groups.prepare(requireUserId(request), parseWith(Id, request.params).id, request.id);
    return reply.code(204).send();
  });
  /** 停下正在做的一轮：席位的、云端任务的；和 AI 的私聊也用它 */
  app.post('/v1/groups/:id/runs/:runId/stop', async (request, reply) => {
    const { id, runId } = parseWith(Id.extend({ runId: z.uuid() }), request.params);
    await groups.stopRun(requireUserId(request), id, runId);
    return reply.code(204).send();
  });
  /** 人改分工单：改派、改要求、撤掉一项，或整份全部停下 */
  app.post('/v1/groups/:id/assigns/:messageId', async (request, reply) => {
    const { id, messageId } = parseWith(MessageParams, request.params);
    await groups.editAssign(
      requireUserId(request),
      id,
      messageId,
      parseWith(AssignEditBody, request.body),
    );
    return reply.code(204).send();
  });
  /** 群主把一个好友直接拉进群（不用对方同意） */
  app.post('/v1/groups/:id/members', async (request) =>
    groups.addMember(
      requireUserId(request),
      parseWith(Id, request.params).id,
      parseWith(AddGroupMemberBody, request.body).userId,
      request.id,
    ),
  );
  /** 改自己在这个群里的昵称 */
  app.put('/v1/groups/:id/nickname', async (request) =>
    groups.setNickname(
      requireUserId(request),
      parseWith(Id, request.params).id,
      parseWith(GroupNicknameBody, request.body).nickname,
    ),
  );
  app.delete('/v1/groups/:id/members/:userId', async (request, reply) => {
    const params = parseWith(Id.extend({ userId: z.uuid() }), request.params);
    await groups.remove(requireUserId(request), params.id, params.userId);
    return reply.code(204).send();
  });
  app.delete('/v1/groups/:id', async (request, reply) => {
    await groups.destroy(requireUserId(request), parseWith(Id, request.params).id, request.id);
    return reply.code(204).send();
  });
  /** 群主改群在哪干活、动手前问不问 */
  app.put('/v1/groups/:id/title', async (request) => {
    const userId = requireUserId(request),
      id = parseWith(Id, request.params).id;
    await edit.rename(userId, id, parseWith(RoomTitleBody, request.body).title);
    return groups.get(userId, id);
  });
  app.post('/v1/groups/:id/clear', async (request) => {
    const userId = requireUserId(request),
      id = parseWith(Id, request.params).id;
    await edit.clear(userId, id, request.id);
    return groups.get(userId, id);
  });
  app.put('/v1/groups/:id/home', async (request) => {
    const userId = requireUserId(request);
    const { id } = parseWith(Id, request.params);
    await place.setHome(userId, id, parseWith(SetupBody, request.body));
    return groups.get(userId, id);
  });
  /** 点确认卡：群正在做的那一轮在等群主点的 */
  app.post('/v1/groups/:id/confirmations/:confirmationId', async (request) => {
    const params = parseWith(Id.extend({ confirmationId: z.uuid() }), request.params);
    return place.confirm({
      userId: requireUserId(request),
      groupId: params.id,
      confirmationId: params.confirmationId,
      decision: parseWith(ConfirmBody, request.body).decision,
      requestId: request.id,
    });
  });
  app.get('/v1/groups/:id/vault', async (request) =>
    groups.vault(requireUserId(request), parseWith(Id, request.params).id),
  );
  app.post('/v1/groups/:id/vault/deposits', async (request) =>
    groups.deposit(
      requireUserId(request),
      parseWith(Id, request.params).id,
      parseWith(VaultDepositBody, request.body).amountMicro,
    ),
  );
  app.post('/v1/groups/:id/messages', async (request) => {
    const body = parseWith(GroupSendBody, request.body);
    return groups.send(
      requireUserId(request),
      parseWith(Id, request.params).id,
      body.content,
      body.requestId,
      body.mentions,
      body,
    );
  });
  app.get('/v1/groups/:id/events', async (request, reply) => {
    const userId = requireUserId(request),
      id = parseWith(Id, request.params).id;
    const raw = request.headers['last-event-id'];
    let after = parseWith(Cursor, request.query).after;
    if (typeof raw === 'string')
      after = parseWith(z.coerce.number().int().nonnegative().safe(), raw);
    // 务必在开始 SSE 前鉴权；之后每次读取都重新核对成员资格。
    let snapshot = await groups.get(userId, id, { after });
    const active = streams.get(userId) ?? new Set<AbortController>();
    if (active.size >= streamLimit)
      throw new HttpError(429, 'group_stream_limit', '打开的群连接太多，请关闭一些页面');
    const controller = new AbortController();
    active.add(controller);
    streams.set(userId, active);
    watching.set(id, (watching.get(id) ?? 0) + 1);
    const close = () => controller.abort();
    reply.raw.once('close', close);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    // 连接一直开着（登录还有没有效由 gateway 隔一会儿重验）；真断了让浏览器 1 秒后重连
    reply.raw.write('retry: 1000\n\n');
    try {
      while (!controller.signal.aborted) {
        if (reply.raw.writableLength > 256 * 1024) break;
        if (snapshot.messages.length) after = snapshot.messages.at(-1)!.seq;
        after ??= 0;
        reply.raw.write(
          `id: ${after}\ndata: ${JSON.stringify({ type: 'snapshot', snapshot })}\n\n`,
        );
        // AI 的消息是原地更新的（序号不变）：还在变的下次连同最新的样子再给一遍，直到它不再变
        const watch = snapshot.live.filter(inFlux).map((message) => message.id);
        // 消息变了马上再读（稍等一下，把挨着的几次变化并成一次）；没人叫就隔一秒自己查
        await rooms.wait(id, 1000, controller.signal);
        await delay(60, undefined, { signal: controller.signal });
        snapshot = await groups.get(userId, id, { after }, watch);
      }
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 404 && !reply.raw.destroyed)
        reply.raw.write('data: {"type":"removed"}\n\n');
      else if (!controller.signal.aborted) request.log.warn({ err: error }, '群消息连接中断');
    } finally {
      reply.raw.off('close', close);
      active.delete(controller);
      if (!active.size) streams.delete(userId);
      const left = (watching.get(id) ?? 1) - 1;
      if (left > 0) watching.set(id, left);
      else watching.delete(id);
      reply.raw.end();
    }
  });
}
