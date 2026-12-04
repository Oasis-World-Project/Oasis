// 群里每个 AI 一份自己的会话（用户 2026-12-05 定）：名单上它那一行记着它正在做的一轮、听到群里第几条、排在它
// 手上那件后面的事；消息照旧写在群里，干活都在群的那一个工作目录里。几个 AI 可以同时各做各的。
// 一句话进群（arrive）时对每个 AI 分别定：叫了它、它闲着就马上开一轮；它正忙就马上作为插话送进它这一轮——它做完
// 手上这一步就看到、先回这句（不能等它把手上的事做完才回，用户 2026-12-05 定）；要单开一轮的（派给它的新任务、让它
// 改成果、在它没在做的另一个任务箱里说的）也先送进去让它回，再排在它后面。没 @ 谁的话，正在做的每个 AI 都听到。
// 一个 AI 做完（next）：接着做排在它后面的，再是叫了它、它还没听过的话。
// 锁：一句话进群拿着群的 message 锁（一句一句按先后定），开一轮、插话再拿那个 AI 那一行的 message 锁；
// 拿着 AI 那一行的锁时不再去拿群的锁。
import type { Logger } from '@oasis/service-kit';
import { HttpError } from '@oasis/service-kit';
import {
  withMessageLock,
  type Conversation,
  type ConversationRepo,
  type Message,
} from '../repo/conversation-repo.ts';
import type { Queued } from '../repo/group-rows.ts';
import type { GroupSeats, Heard } from '../repo/group-seats.ts';
import {
  called,
  calledBrief,
  hearingText,
  seatBrief,
  type Roster,
  type SeatBrief,
} from './group-hearing.ts';
import type { Turns } from './turns.ts';

/** 一次从群里取多少条没听过的话（交给 AI 的条数和字数另有上限） */
const HEARING_LIMIT = 200;

export type Hearing = { roster: Roster; heard: Heard[]; skipped: number };

/** 群里一个 AI 的会话交给 turns 的样子：它那一行带上群在哪干活、权限（都是群的，它那一行上没有） */
export const seatOf = (group: Conversation, seat: Conversation): Conversation => ({
  ...seat,
  workplace: group.workplace,
  permissions: group.permissions,
});

/** 这句话要单开一轮（不是插一句就完的）：派送的新任务、让 AI 改成果、在它没在做的另一个任务箱里说的 */
const ownTurn = (said: Heard, seat: Conversation) =>
  said.dispatch !== undefined ||
  Boolean(said.revising?.length) ||
  (said.box !== undefined && said.box !== seat.turn?.cardId);

/**
 * 插进一个正忙的 AI 这一轮时的最后一行：只写事实，这句是怎么说给它的（2026-12-05 实测：写成「@ 了你」而上一句
 * @ 的是别的 AI，它当成不是问自己的，没回）；要单开一轮的写明会在它手上这件做完后接着做
 */
function interjectionEnding(said: Heard, seat: Conversation, keys: string[]): string {
  const named = said.mentions.some((m) => m.kind === 'ai' && m.key === seat.modelKey);
  const sent = said.dispatch ? (said.dispatch === 'cloud' ? '云端派送' : '本地派送') : '';
  if (ownTurn(said, seat)) {
    const how = said.revising?.length
      ? '让你改一个任务的成果'
      : sent
        ? named
          ? `@ 了你，用「${sent}」派了一个新任务`
          : `用「${sent}」派了一个新任务，判断下来你最对口，由你负责`
        : '点开另一个任务、在那个任务箱里说的';
    return `${said.name} 在你做的时候${how}。这件事要单开一轮来做：等你手上这件做完接着做。`;
  }
  if (named) return `${said.name} 在你做的时候 @ 了你。`;
  if (said.box !== undefined)
    return `${said.name} 最后这句是点开你正在做的这个任务、在任务箱里说的：任务箱里没 @ 谁的话是说给做这个任务的 AI 的。`;
  if (seat.modelKey && keys.includes(seat.modelKey))
    return `${said.name} 在你做的时候 @ 了全体 AI，这句由你出来负责。`;
  return `${said.name} 在你做的时候在群里说的（没有 @ 谁）。`;
}

export function createGroupTurns(deps: {
  store: ConversationRepo;
  seats: GroupSeats;
  turns: Turns;
  /** 开一轮前带上人新传的群文件、群里各 AI 的型号 */
  brief: { attach(group: Conversation, brief: SeatBrief): Promise<SeatBrief> };
  logger: Logger;
}) {
  const { store, seats, turns } = deps;

  /** 拿着这个 AI 那一行的 message 锁做事：读出群和它那一行（不在了返回 undefined） */
  function withSeat<T>(
    groupId: string,
    seatId: string,
    work: (locked: ConversationRepo, group: Conversation, seat: Conversation) => Promise<T>,
  ): Promise<T | undefined> {
    return withMessageLock(store, seatId, async (locked) => {
      const [group, seat] = await Promise.all([locked.find(groupId), locked.find(seatId)]);
      if (!group || seat?.parentId !== groupId) return undefined;
      return work(locked, group, seat);
    });
  }

  /**
   * 给这个 AI 开一轮（调用方拿着它那一行的 message 锁；它闲着才开）：make 看着它没听过的群里的话给出交给它什么，
   * 给不出就不开；include 这一条听过了也带上。先记下它听到哪了、最近开工的是它（打开群时按它备干活的地方）
   * 再开：开不成也不重来，原因写在 AI 的那条消息上。
   */
  async function begin(
    locked: ConversationRepo,
    group: Conversation,
    seat: Conversation,
    requestId: string,
    make: (hearing: Hearing) => SeatBrief | undefined,
    include?: number,
  ): Promise<Message | undefined> {
    if (seat.turn || !seat.modelKey) return undefined;
    const hearing = await seats.hearing(group.id, seat.id, HEARING_LIMIT, include);
    const brief = hearing && make(hearing);
    if (!hearing || !brief) return undefined;
    await seats.setHeard(seat.id, hearing.upTo, hearing.partial);
    await seats.setLast(group.id, seat.modelKey);
    const [message] = await turns.begin(
      locked,
      seatOf(group, seat),
      [],
      requestId,
      await deps.brief.attach(group, brief),
    );
    return message;
  }

  /** 排在它后面最前面的那件：交给它群里新说的话，连同那一句 */
  async function fromQueue(
    locked: ConversationRepo,
    group: Conversation,
    seat: Conversation,
    requestId: string,
  ) {
    const key = seat.modelKey!;
    for (;;) {
      const next = await seats.dequeue(seat.id);
      if (!next) return undefined;
      // 当时已经送给它看过、回过了的（派给它的新任务这类）：写明，免得它当成新说的再回一遍
      const again = next.told ? '这句你上一轮做的时候已经看过、回过了，现在单开这一轮来做。' : '';
      const opened = await begin(
        locked,
        group,
        seat,
        requestId,
        (h) => {
          const brief = calledBrief(key, h.roster, h.heard, h.skipped, next.seq, again);
          if (brief) return brief;
          return {
            ...seatBrief(
              key,
              h.roster,
              h.heard,
              h.skipped,
              '上面有一句是你上一轮快结束时群里说的，当时没能送进你那一轮；现在接着看。',
            ),
            callers: [next.by],
          };
        },
        next.seq,
      );
      if (opened) return opened;
    }
  }

  /**
   * 一句话进群时交给这个 AI（调用方拿着它那一行的锁）：它闲着、叫了它就开一轮；它正忙就作为插话送进去，要单开
   * 一轮的再排在它后面；送不进去（正在交接、收尾）就排着，它做完马上接着看。返回交到它手上没有
   */
  async function reach(
    locked: ConversationRepo,
    group: Conversation,
    seat: Conversation,
    said: Heard,
    keys: string[],
    requestId: string,
  ): Promise<boolean> {
    const key = seat.modelKey!;
    const named = keys.includes(key);
    // 它刚开的一轮已经带上了这句（它在这句进群和拿到锁之间做完、接着开了一轮）
    if (Number(seat.heardSeq) >= said.seq) return true;
    if (!seat.turn)
      return (
        named &&
        Boolean(
          await begin(locked, group, seat, requestId, (h) =>
            calledBrief(key, h.roster, h.heard, h.skipped),
          ),
        )
      );
    const whole = named && ownTurn(said, seat);
    const hearing = await seats.hearing(group.id, seat.id, HEARING_LIMIT);
    if (!hearing) return false;
    const heard = hearing.heard.filter((item) => item.seq <= said.seq);
    const listed = new Set(hearing.heard.map((item) => item.id));
    const partial = hearing.partial.filter(
      (id) => !listed.has(id) || heard.some((item) => item.id === id),
    );
    const waiting: Queued = { seq: said.seq, by: said.authorId };
    try {
      await turns.interject(
        locked,
        seat,
        hearingText(heard, hearing.roster, hearing.skipped, interjectionEnding(said, seat, keys)),
        said.id,
      );
    } catch (err) {
      // 正在交接或收尾：送不进去，它做完马上接着看这句
      if (!(err instanceof HttpError && err.code === 'turn_not_ready')) throw err;
      await seats.enqueue(seat.id, waiting);
      return true;
    }
    await seats.setHeard(seat.id, said.seq, partial);
    if (whole) await seats.enqueue(seat.id, { ...waiting, told: true });
    return true;
  }

  return {
    begin,

    /**
     * 群里第 seq 句话（人说的）进群了（调用方拿着群的 message 锁）：叫到的每个 AI 闲着就开一轮、正忙就马上插话
     * （要单开一轮的再排在它后面）；没 @ 谁的，正在做的每个 AI 都插一句让它听到。返回有没有交到哪个 AI 手上
     * （没有的话，闲着的 AI 接不接看群的发言档位）
     */
    async arrive(groupId: string, seq: number, requestId: string): Promise<boolean> {
      const said = await seats.message(groupId, seq);
      if (!said) return false;
      const keys = called(said);
      let reached = false;
      for (const row of await seats.list(groupId)) {
        // 叫了别的 AI 的话它下次听到；没叫谁的话闲着的 AI 接不接看发言档位
        if (!keys.includes(row.model_key) && (keys.length || !row.turn)) continue;
        const done = await withSeat(groupId, row.id, (locked, group, seat) =>
          reach(locked, group, seat, said, keys, requestId),
        );
        reached ||= Boolean(done);
      }
      return reached;
    },

    /**
     * 这个 AI 空下来了（调用方拿着它那一行的锁）：接着做排在它后面的，再是叫了它、它还没听过的话。
     * 返回开了没有
     */
    async next(
      locked: ConversationRepo,
      group: Conversation,
      seat: Conversation,
      requestId: string,
    ): Promise<boolean> {
      if (seat.turn || !seat.modelKey) return false;
      if (await fromQueue(locked, group, seat, requestId)) return true;
      const key = seat.modelKey;
      return Boolean(
        await begin(locked, group, seat, requestId, (h) =>
          calledBrief(key, h.roster, h.heard, h.skipped),
        ),
      );
    },

    /**
     * 拿着 key 这个 AI 那一行的锁给它开一轮（分工单、自己接话用）：返回这一轮的编号；它正忙、锁被占着返回
     * undefined（之后再试）；开不成返回 error
     */
    async open(
      groupId: string,
      key: string,
      requestId: string,
      make: (hearing: Hearing) => SeatBrief | undefined,
    ): Promise<{ runId: string } | { error: string } | undefined> {
      const row = await seats.seat(groupId, key);
      if (!row || row.turn) return undefined;
      try {
        return await withSeat(groupId, row.id, async (locked, group, seat) => {
          const message = await begin(locked, group, seat, requestId, make);
          if (!message) return undefined;
          const runId = (message.data as { runId?: string }).runId;
          return message.status === 'failed' || !runId
            ? { error: message.error ?? '这一轮没能开始' }
            : { runId };
        });
      } catch (err) {
        if (err instanceof HttpError && err.code === 'conversation_busy') return undefined;
        deps.logger.warn({ err, groupId, key }, '没能在群里开一轮');
        return undefined;
      }
    },
  };
}
export type GroupTurns = ReturnType<typeof createGroupTurns>;
