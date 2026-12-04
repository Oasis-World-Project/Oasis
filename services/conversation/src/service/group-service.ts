// 群：建群、成员（群主直接拉好友）、群里的 AI、发消息。两个好友的私聊读消息、发消息也走这里（它没有 AI）。
// 一个群就是一份会话（用户 2026-12-01 定）：群这一行自己开一轮，一次一个 AI，所有过程全群看得到，都在建群的人
// 定的地方做（group-turns.ts）。一句话进群后：@ 了 AI 的，群有空就由它开一轮，正忙就排着；没 @ 谁的，正有一轮
// 在做就作为插话送进去，没有就看有没有 AI 想接话（group-speak.ts）。群里 AI 花的钱从群的金库出。
import { randomUUID } from 'node:crypto';
import { ModelRoute } from '@oasis/contracts/agent';
import type { Dispatch, Mention, TaskCard } from '@oasis/contracts/conversation';
import type { AssignEditBody, GroupOptions, GroupSnapshot } from '@oasis/contracts/group';
import { HttpError, type Logger, type ServiceClient } from '@oasis/service-kit';
import {
  withMessageLock,
  type Conversation,
  type ConversationRepo,
} from '../repo/conversation-repo.ts';
import type { GroupRepo } from '../repo/group-repo.ts';
import type { GroupSeats } from '../repo/group-seats.ts';
import { toAttachment, type GroupFiles } from './group-files.ts';
import { groupPersona } from './group-hearing.ts';
import type { GroupTurns } from './group-turns.ts';
import type { Profiles } from './profiles.ts';
import type { Purge } from './purge.ts';
import type { Turns } from './turns.ts';
import type { Vault } from './vault.ts';

/** 只核对是不是群成员、看看群现在的样子时用的游标：不取消息 */
const NO_MESSAGES = { after: Number.MAX_SAFE_INTEGER };

export function createGroupService(deps: {
  repo: GroupRepo;
  seats: GroupSeats;
  store: ConversationRepo;
  turns: Turns;
  /** 群这份会话开一轮、插话、接着做（group-turns.ts） */
  groupTurns: GroupTurns;
  agent: ServiceClient;
  /** 账号的名字和头像（在 identity） */
  profiles: Profiles;
  /** 群文件：人发的文件进群文件，开一轮时带上新传的 */
  files: GroupFiles;
  /** 提前备好干活的地方时，人设后面接上群里各 AI 的型号（和开一轮时一字不差） */
  brief?: { persona?(group: Conversation, base: string): Promise<string> };
  /**
   * 群里有了新的话：没人 @ 的时候谁接话；对全体说的话谁先出来负责（group-speak.ts）。
   * 没有 lead 时按进群先后挑第一个。
   */
  speak: { nudge(groupId: string): void; lead?(groupId: string): Promise<string | undefined> };
  /** 分工单（group-assign.ts）：一轮结束时记下结果、收下这一轮发的分工单，再推进 */
  assign?: {
    settled(
      group: Conversation,
      turn: { runId: string; key?: string; callers?: string[] },
    ): Promise<void>;
    schedule(groupId: string): void;
    setLead(groupId: string, seq: number, key: string): Promise<void>;
    edit(input: {
      groupId: string;
      messageId: string;
      userId: string;
      owner: boolean;
      change: AssignEditBody;
    }): Promise<string>;
  };
  purge: Purge;
  /** 群的金库（钱在 billing） */
  vault: Pick<Vault, 'get' | 'deposit' | 'dissolve'>;
  logger: Logger;
}) {
  const { repo, seats, store, turns, profiles, groupTurns } = deps;

  /** 只有群有金库（两个好友的私聊、和 AI 的私聊没有）：不是群、不是成员一律 404 */
  async function group(userId: string, id: string) {
    if ((await repo.get(userId, id, NO_MESSAGES)).kind !== 'group')
      throw new HttpError(404, 'group_not_found', '没有这个群，或你已不在群里');
  }

  /**
   * 给群现在的样子补上成员的头像（群里的名字在库里记着，账号改名时 profiles 会让它跟着改）。
   * 和 AI 的私聊没有成员表：主人的名字用账号的，他说的话上也是。
   */
  async function seen(snapshot: GroupSnapshot): Promise<GroupSnapshot> {
    const people = await profiles.get(snapshot.members.map((member) => member.userId));
    const members = snapshot.members.map((member) => ({
      ...member,
      avatarVersion: people.get(member.userId)?.avatarVersion ?? 0,
    }));
    if (snapshot.kind !== 'dm') return { ...snapshot, members };
    const name = people.get(snapshot.ownerId)?.name ?? '我';
    const said = (messages: GroupSnapshot['messages']) =>
      messages.map((message) =>
        message.role === 'user' ? { ...message, displayName: name } : message,
      );
    return {
      ...snapshot,
      members: members.map((member) => ({ ...member, displayName: name })),
      messages: said(snapshot.messages),
      live: said(snapshot.live),
    };
  }

  /** 这个 AI 现在的名字（群主给它起了名字就是那个）；不是能聊天的 AI 就 400 */
  async function aiName(ownerId: string, key: string, requestId: string): Promise<string> {
    try {
      const route = await deps.agent.json(
        'GET',
        `/internal/models/${encodeURIComponent(key)}/route?userId=${ownerId}`,
        { requestId, schema: ModelRoute },
      );
      return route.name;
    } catch (err) {
      if (err instanceof HttpError && err.statusCode < 500)
        throw new HttpError(400, 'group_ai_unavailable', '这个 AI 现在不能进群');
      throw err;
    }
  }

  /** 群空下来了：先记下分工单的结果，再接着做——排着的 AI、叫了 AI 还没听过的话；都没有就推进分工单、看谁想接话 */
  turns.onGroupIdle(async (locked, group, turn) => {
    await deps.assign?.settled(group, turn);
    if (await groupTurns.next(locked, group, `group:${turn.runId}`)) return;
    deps.assign?.schedule(group.id);
    deps.speak.nudge(group.id);
  });

  /**
   * 对全体 AI 说的话（@ 了全体，或派到云端又没点名）谁先出来负责：判断模型挑最对口的那个；
   * 挑不出来就按进群先后
   */
  async function pickLead(groupId: string): Promise<string | undefined> {
    const all = await seats.list(groupId);
    const picked = await deps.speak.lead?.(groupId).catch((err: unknown) => {
      deps.logger.warn({ err, groupId }, '没问出谁最对口，按进群先后挑');
      return undefined;
    });
    if (picked && all.some((seat) => seat.model_key === picked)) return picked;
    return all[0]?.model_key;
  }

  return {
    list: repo.list,
    get: async (...args: Parameters<GroupRepo['get']>) => seen(await repo.get(...args)),
    /** 移除成员、自己退出（他叫的 AI 正在做的那一轮接着做完） */
    async remove(userId: string, id: string, target: string) {
      await repo.remove(userId, id, target);
    },
    setOptions: async (...args: Parameters<GroupRepo['setOptions']>) =>
      seen(await repo.setOptions(...args)),
    setRole: async (...args: Parameters<GroupRepo['setRole']>) => seen(await repo.setRole(...args)),
    setNickname: async (...args: Parameters<GroupRepo['setNickname']>) =>
      seen(await repo.setNickname(...args)),

    /**
     * 建群：建的人是群主，叫进来的 AI 各有一个席位（用群主给它们的名字和设定），
     * members 里的好友一起拉进来（不用对方同意）。在群里都显示账号的名字。
     */
    async create(
      userId: string,
      body: { title: string; ais: string[]; members: string[] } & GroupOptions,
      requestId: string,
    ) {
      const friends = [...new Set(body.members)].filter((id) => id !== userId);
      const [ais, people] = await Promise.all([
        Promise.all(
          [...new Set(body.ais)].map(async (key) => ({
            key,
            name: await aiName(userId, key, requestId),
          })),
        ),
        profiles.get([userId, ...friends], requestId),
      ]);
      const nameOf = (id: string) => {
        const name = people.get(id)?.name;
        if (!name) throw new HttpError(404, 'user_not_found', '没有这个人');
        return name;
      };
      const { light, speak } = body;
      return seen(
        await repo.create(
          userId,
          body.title,
          nameOf(userId),
          { light, speak },
          ais,
          friends.map((id) => ({ userId: id, name: nameOf(id) })),
        ),
      );
    },

    /** 群主把一个好友直接拉进群 */
    async addMember(userId: string, id: string, target: string, requestId: string) {
      const { name } = await profiles.one(target, requestId);
      return seen(await repo.addMember(userId, id, target, name));
    },

    /** 群主叫一个 AI 进群 */
    addAi: async (userId: string, id: string, key: string, requestId: string) =>
      seen(await repo.addAi(userId, id, key, await aiName(userId, key, requestId))),

    /**
     * 群主把一个 AI 移出群：它不再接话、不再排着，它正在做的那一轮停下（已经做出来的存下）。它说过的话、
     * 做过的东西还在群这份会话里。
     */
    async removeAi(userId: string, id: string, key: string) {
      await repo.removeAi(userId, id, key);
      await seats.unqueue(id, key);
      const group = await store.find(id);
      if (group?.turn?.key === key) await turns.stop(group.turn);
    },

    /**
     * 解散群（用户 2026-12-02 定）：群的记录和任务彻底删掉——正在做的一轮取消，群这份会话、工作目录、工具结果、
     * 人发的文件、消息（任务卡）和群都删掉；之前做好的成果留在群主的画布里
     */
    async destroy(userId: string, id: string, requestId: string) {
      const { children } = await repo.toPurge(userId, id);
      const group = await store.find(id);
      if (group) await deps.purge.cancelTurn(group);
      await deps.purge.remote(id, userId, requestId, true);
      // 2026-12-01 以前群里的 AI、成员的家、云端任务各有会话：一样删掉，成果留着
      for (const child of children) await deps.purge.remote(child.id, userId, requestId, true);
      await deps.files.purge(id, requestId);
      // 金库里剩下的按各人存入的比例退回各自的钱包；退不成就先不删群（钱不能丢），可以再点一次
      const { refunds } = await deps.vault.dissolve(id);
      await repo.destroy(userId, id);
      deps.logger.info({ groupId: id, refunds: refunds.length }, '群已解散');
    },

    /** 金库：现在有多少、每个人存了多少、叫 AI 花了多少（群成员都能看） */
    async vault(userId: string, id: string) {
      await group(userId, id);
      return deps.vault.get(id);
    },

    /** 从自己的钱包往金库里存（群成员都能存；存进去就是群的） */
    async deposit(userId: string, id: string, amountMicro: number) {
      await group(userId, id);
      const vault = await deps.vault.deposit(id, userId, amountMicro);
      deps.logger.info({ groupId: id, userId, amountMicro }, '往金库里存了钱');
      return vault;
    },

    /**
     * 发一句话，可以带文件、引用群文件、让 AI 改它做的成果。群里发的文件同时进群文件。@ 了 AI 的：群有空
     * 就由它开一轮，正忙就排着；没 @ 谁的：正有一轮在做就作为插话送进去，没有就看有没有 AI 想接话。
     * dispatch：派送出去的才是任务，没点名就挑最对口的一个负责；box：在哪个任务箱里说的，没点名就交给
     * 最近做这个任务的那个 AI。返回这句话和刚开的那一轮里 AI 的消息。
     */
    async send(
      userId: string,
      id: string,
      content: string,
      requestId: string,
      mentions: Mention[],
      files: {
        attachments: string[];
        refs: string[];
        dispatch?: Dispatch;
        box?: string;
        artifacts?: string[];
      } = {
        attachments: [],
        refs: [],
      },
    ) {
      // 先核对是成员；引用群文件、派送、任务箱、让 AI 改成果只有群里能用（私聊发话走 dm-service）
      const room = await repo.get(userId, id, NO_MESSAGES);
      const inGroup = room.kind === 'group';
      const card = inGroup && files.box ? await store.findMessage(id, files.box) : undefined;
      if (files.box && card?.kind !== 'task')
        throw new HttpError(404, 'task_not_found', '这个任务已经不在了');
      // 在箱子里说的就是接着做那个任务，不另派一个
      const dispatch = inGroup && !card ? files.dispatch : undefined;
      if (!inGroup && (files.refs.length || files.artifacts?.length))
        throw new HttpError(400, 'file_not_found', '引用的文件已经不在群文件里');
      const uploads = await deps.files.resolve(userId, files.attachments, requestId);
      const refs = await deps.files.refs(id, files.refs);
      const artifacts = await deps.files.artifacts(room.ownerId, files.artifacts ?? [], requestId);
      const sent = await repo.send(userId, id, content, requestId, mentions, {
        attachments: uploads.map(toAttachment),
        refs,
        ...(dispatch ? { dispatch } : {}),
        ...(card ? { box: card.id } : {}),
        artifacts,
      });
      if (sent.seq === undefined) return seen(sent.snapshot);
      if (!inGroup) return seen(await repo.get(userId, id, { after: sent.seq - 1 }));
      await deps.files.uploaded(id, userId, uploads, requestId);
      if (!room.aiCount) return seen(await repo.get(userId, id, { after: sent.seq - 1 }));
      const named = mentions.some((m) => m.kind === 'ai');
      // 没点名由谁负责，记在这句话上：任务箱里说的交给最近做这个任务的那个 AI；对全体说的（@ 了全体，
      // 或派送时没点名）挑一个先出来
      if (card && !named) {
        const last = (card.data as TaskCard).ais?.at(-1) ?? card.authorId;
        await deps.assign?.setLead(id, sent.seq, last);
      } else if (mentions.some((m) => m.kind === 'all') || (dispatch && !named)) {
        const lead = await pickLead(id);
        if (lead) await deps.assign?.setLead(id, sent.seq, lead);
      }
      const handled = await withMessageLock(store, id, async (locked) => {
        const group = await locked.find(id);
        if (!group) return false;
        return group.turn
          ? groupTurns.during(locked, group, sent.seq)
          : groupTurns.next(locked, group, requestId);
      });
      // 没叫到哪个 AI、也没送进正在做的一轮：等群里安静一会儿，看有没有 AI 想接话
      if (!handled && !named && !dispatch && !card && !artifacts.length) deps.speak.nudge(id);
      return seen(await repo.get(userId, id, { after: sent.seq - 1 }));
    },

    /**
     * 打开群：群这份会话干活的地方现在就备好（turn-prepare），按上一轮的 AI（没有就是第一个 AI）的设定备；
     * 下一轮换了 AI，harness 换一个 dsh 接着原会话。给 harness 的人设和开一轮时是同一份。备不成抛错
     */
    async prepare(userId: string, id: string, requestId: string) {
      await repo.get(userId, id, NO_MESSAGES);
      const group = await store.find(id);
      const ais = await seats.list(id);
      const last = typeof group?.options.lastKey === 'string' ? group.options.lastKey : undefined;
      const key = ais.find((ai) => ai.model_key === last)?.model_key ?? ais[0]?.model_key;
      const hearing = key && (await seats.hearing(id, 0));
      if (!group || group.kind !== 'group' || !key || !hearing) return;
      const base = groupPersona(key, hearing.roster);
      await turns.prepare(store, { ...group, modelKey: key }, requestId, {
        persona: (await deps.brief?.persona?.(group, base)) ?? base,
        callers: [userId],
      });
    },

    /**
     * 人改分工单：改派、改要求、撤掉一项，或整份全部停下（群主和引来这份单子的人可以）。改了什么在群里
     * 记一句——人看得到是谁改的，AI 下次轮到时听得到；这一句不叫谁接话。
     */
    async editAssign(userId: string, id: string, messageId: string, change: AssignEditBody) {
      const group = await repo.get(userId, id, NO_MESSAGES);
      if (!deps.assign) throw new HttpError(409, 'assign_closed', '这份分工单已经关上了');
      const said = await deps.assign.edit({
        groupId: id,
        messageId,
        userId,
        owner: group.ownerId === userId,
        change,
      });
      await repo.send(userId, id, said, randomUUID(), []);
      deps.assign.schedule(id);
    },

    /**
     * 停下正在做的一轮（已经做出来的会存下）：群这份会话的，和 AI 的私聊里是它自己的那一轮。
     * 群主（私聊的主人）和引来这一轮的人可以。
     */
    async stopRun(userId: string, id: string, runId: string) {
      const room = await repo.get(userId, id, NO_MESSAGES);
      const session = await store.find(id);
      if (session?.turn?.runId !== runId) return;
      if (room.ownerId !== userId && !(session.turn.callers ?? []).includes(userId))
        throw new HttpError(403, 'stop_not_allowed', '只有群主和叫它做这件事的人可以停下');
      await turns.stop(session.turn);
    },
  };
}
export type GroupService = ReturnType<typeof createGroupService>;
