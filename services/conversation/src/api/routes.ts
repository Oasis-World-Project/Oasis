// 私聊的接口（群聊见 group-routes.ts）。发消息立即返回：AI 这一轮在后台做，前端刷新消息看进度。
import { Readable } from 'node:stream';
import {
  ConfirmBody,
  CreateDmBody,
  SendMessageBody,
  SetupBody,
} from '@oasis/contracts/conversation';
import { parseWith, requireUserId, type ServiceApp } from '@oasis/service-kit';
import { z } from 'zod';
import type { DmService } from '../service/dm-service.ts';
import type { TaskRemove } from '../service/task-remove.ts';

const IdParams = z.object({ id: z.uuid() });
/** 一个任务：一轮的 ID，或分工单里没有自己那一轮的一项（分工单消息 ID:第几项） */
const TaskParams = z.object({
  taskId: z.string().regex(/^[0-9a-f-]{36}(:[\w-]{1,40})?$/i),
});
const ConfirmationParams = z.object({ id: z.uuid(), confirmationId: z.uuid() });
const MessageParams = z.object({ id: z.uuid(), messageId: z.uuid() });
const RunFileParams = z.object({
  id: z.uuid(),
  runId: z.uuid(),
  '*': z.string().min(1).max(1000),
});

export function registerRoutes(app: ServiceApp, dms: DmService, removeTask: TaskRemove): void {
  app.get('/v1/dms', async (request) => ({
    conversations: await dms.listDms(requireUserId(request)),
  }));

  /** 私聊里的任务（任务卡）：画布按任务分框 */
  app.get('/v1/tasks', async (request) => ({
    tasks: await dms.listTasks(requireUserId(request)),
  }));

  /** 删掉一个任务：任务卡和它交的成果，聊天记录留着（私聊里的、自己当群主的群里的、群解散后留下的） */
  app.delete('/v1/tasks/:taskId', async (request, reply) => {
    const { taskId } = parseWith(TaskParams, request.params);
    await removeTask(requireUserId(request), taskId, request.id);
    return reply.code(204).send();
  });

  app.post('/v1/dms', async (request) => {
    const { modelKey } = parseWith(CreateDmBody, request.body);
    return dms.createDm(requireUserId(request), modelKey, request.id);
  });

  /** 删除私聊（真删除）：正在进行的一轮先取消，消息、成品、AI 的会话记录和工作目录都删掉 */
  app.delete('/v1/conversations/:id', async (request, reply) => {
    const { id } = parseWith(IdParams, request.params);
    await dms.deleteDm(requireUserId(request), id, request.id);
    return reply.code(204).send();
  });

  /** 消息和正在进行的一轮（有一轮在进行时前端定时刷新） */
  app.get('/v1/conversations/:id/messages', async (request) => {
    const { id } = parseWith(IdParams, request.params);
    return dms.listMessages(requireUserId(request), id);
  });

  /** 发一条消息：开一轮，或排队等正在进行的这一轮做完；可以带文件、带要改的画布成果 */
  app.post('/v1/conversations/:id/messages', async (request, reply) => {
    const { id } = parseWith(IdParams, request.params);
    const body = parseWith(SendMessageBody, request.body);
    return reply.code(201).send(
      await dms.sendMessage({
        ownerId: requireUserId(request),
        conversationId: id,
        ...body,
        requestId: request.id,
      }),
    );
  });

  /** 「引导」：排着队的一句现在交给 AI（插话进正在进行的这一轮） */
  app.post('/v1/conversations/:id/messages/:messageId/steer', async (request) => {
    const { id, messageId } = parseWith(MessageParams, request.params);
    return dms.steer({
      ownerId: requireUserId(request),
      conversationId: id,
      messageId,
      requestId: request.id,
    });
  });

  /** 删掉我的一句话：排着队的，或交给 AI 了的最后一句（AI 的记忆退回这句话之前） */
  app.delete('/v1/conversations/:id/messages/:messageId', async (request) => {
    const { id, messageId } = parseWith(MessageParams, request.params);
    return { removed: await dms.remove(requireUserId(request), id, messageId, request.id) };
  });

  /** 某一轮工作目录里的一个文件：进度页预览这一轮做出的中间产物和成品 */
  app.get('/v1/conversations/:id/runs/:runId/files/*', async (request, reply) => {
    const { id, runId, '*': path } = parseWith(RunFileParams, request.params);
    const file = await dms.runFile(requireUserId(request), id, runId, path);
    reply.header('content-type', file.contentType).header('cache-control', 'no-store');
    if (file.size) reply.header('content-length', file.size);
    return reply.send(file.body ? Readable.fromWeb(file.body) : '');
  });

  /** 停下正在进行的一轮 */
  /** 打开私聊时调：AI 干活的地方（沙箱、dsh）现在就备好，备好了回 204；备不成回错误 */
  app.post('/v1/conversations/:id/prepare', async (request, reply) => {
    const { id } = parseWith(IdParams, request.params);
    await dms.prepare(requireUserId(request), id, request.id);
    return reply.code(204).send();
  });

  app.post('/v1/conversations/:id/stop', async (request, reply) => {
    const { id } = parseWith(IdParams, request.params);
    await dms.stop(requireUserId(request), id);
    return reply.code(204).send();
  });

  /** 改在哪干活和权限：换了地方从新话题开始，回改好的私聊和分隔消息 */
  app.put('/v1/conversations/:id/setup', async (request) => {
    const { id } = parseWith(IdParams, request.params);
    const body = parseWith(SetupBody, request.body);
    return dms.setup(requireUserId(request), id, body, request.id);
  });

  /** 点确认卡：允许一次 / 以后都允许 / 拒绝 */
  app.post('/v1/conversations/:id/confirmations/:confirmationId', async (request) => {
    const { id, confirmationId } = parseWith(ConfirmationParams, request.params);
    const { decision } = parseWith(ConfirmBody, request.body);
    return dms.confirm({
      ownerId: requireUserId(request),
      conversationId: id,
      confirmationId,
      decision,
      requestId: request.id,
    });
  });

  /** 开新话题：AI 从这里起不记得之前的事 */
  app.post('/v1/conversations/:id/topics', async (request, reply) => {
    const { id } = parseWith(IdParams, request.params);
    const message = await dms.newTopic(requireUserId(request), id, request.id);
    return reply.code(201).send({ message });
  });
}
