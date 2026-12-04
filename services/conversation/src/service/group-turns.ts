// 一个群就是一份会话（用户 2026-12-01 定）：群这一行自己开一轮，一次一个 AI，每一轮用这个 AI 的型号和人设，
// 接着同一份会话记录、同一个工作目录（换了 AI，harness 换一个 dsh 接着原会话，见 harness 的 hosts.ts）。
// 有一轮在做时群里说的话：没 @ 谁、@ 正在做的那个 AI 的，作为插话送进去；@ 别的 AI 的、派到云端的、
// 让 AI 改任务的排着，这一轮做完按先后接着做。
import type { Logger } from '@oasis/service-kit';
import { HttpError } from '@oasis/service-kit';
import {
  withMessageLock,
  type Conversation,
  type ConversationRepo,
  type Message,
} from '../repo/conversation-repo.ts';
import type { GroupSeats } from '../repo/group-seats.ts';
import {
  called,
  calledBrief,
  hearingText,
  seatBrief,
  type Heard,
  type Roster,
  type SeatBrief,
} from './group-hearing.ts';
import type { Turns } from './turns.ts';

/** 一次从群里取多少条没听过的话（交给 AI 的条数和字数另有上限） */
const HEARING_LIMIT = 200;

export type Hearing = { roster: Roster; heard: Heard[]; skipped: number };

export function createGroupTurns(deps: {
  store: ConversationRepo;
  seats: GroupSeats;
  turns: Turns;
  /** 开一轮前带上人新传的群文件、群里各 AI 的型号 */
  brief: { attach(group: Conversation, brief: SeatBrief): Promise<SeatBrief> };
  logger: Logger;
}) {
  const { seats, turns } = deps;

  /**
   * 群有空时开一轮（调用方拿着群的 message 锁）：make 看着群里的新消息给出这一轮交给哪个 AI、交什么，
   * 给不出（没有叫 AI 的话）就不开；include 这一条听过了也带上。先记下听到哪了、轮到的是谁（打开群时按它备
   * 干活的地方）再开：开不成也不重来，原因写在 AI 的那条消息上。
   */
  async function begin(
    locked: ConversationRepo,
    group: Conversation,
    requestId: string,
    make: (hearing: Hearing) => SeatBrief | undefined,
    include?: number,
  ): Promise<Message | undefined> {
    if (group.turn) return undefined;
    const hearing = await seats.hearing(group.id, HEARING_LIMIT, include);
    const brief = hearing && make(hearing);
    if (!hearing || !brief) return undefined;
    const last = hearing.heard.at(-1);
    if (last) await seats.setHeard(group.id, last.seq);
    await seats.setLast(group.id, brief.key);
    const [message] = await turns.begin(
      locked,
      group,
      [],
      requestId,
      await deps.brief.attach(group, brief),
    );
    return message;
  }

  /**
   * 排在最前面的那个 AI：交给它群里新说的话，连同叫它的那一句（插话时已经交给过前一个 AI，再给它看一遍）
   */
  async function queued(locked: ConversationRepo, group: Conversation, requestId: string) {
    for (;;) {
      const next = await seats.dequeue(group.id);
      if (!next) return undefined;
      if (!(await seats.seat(group.id, next.key))) continue;
      const opened = await begin(
        locked,
        group,
        requestId,
        (h) =>
          calledBrief(next.key, h.roster, h.heard, h.skipped) ?? {
            ...seatBrief(
              next.key,
              h.roster,
              h.heard,
              h.skipped,
              '轮到你了：上面这句叫了你（别的 AI 在做的时候说的，前因后果在会话记录里）。',
            ),
            callers: [next.by],
          },
        next.seq,
      );
      if (opened) return opened;
    }
  }

  return {
    begin,

    /**
     * 群有空了（调用方拿着群的锁）：接着做——先是排着的 AI，再是群里叫了 AI、还没听过的话（叫了几个的，
     * 第一个先做，其余的排着）。返回开了没有。
     */
    async next(locked: ConversationRepo, group: Conversation, requestId: string) {
      if (group.turn) return false;
      if (await queued(locked, group, requestId)) return true;
      const hearing = await seats.hearing(group.id, HEARING_LIMIT);
      const keys = new Set(hearing?.roster.ais.map((ai) => ai.key));
      const call = hearing?.heard.find((item) => called(item).some((key) => keys.has(key)));
      if (!call) return false;
      const [first, ...rest] = called(call).filter((key) => keys.has(key));
      await seats.enqueue(
        group.id,
        rest.map((key) => ({ key, seq: call.seq, by: call.authorId })),
      );
      return Boolean(
        await begin(locked, group, requestId, (heard) =>
          calledBrief(first!, heard.roster, heard.heard, heard.skipped),
        ),
      );
    },

    /**
     * 有一轮在做时群里第 seq 条话（调用方拿着群的锁）：没 @ 谁、@ 正在做的那个 AI 的，连同之前没听过的作为
     * 插话送进去，它做完手上这一步就看到（正在做的是任务箱时，箱子里、箱子外说的话都这样进去）；@ 了
     * 别的 AI 的排着。派送的、让 AI 改成果的、在另一个任务箱里说的整句排着（要另开一轮）。返回送进去了
     * 或排上了没有（没叫 AI、也没送进去是 false）。
     */
    async during(locked: ConversationRepo, group: Conversation, seq: number): Promise<boolean> {
      const running = group.turn?.key;
      if (!group.turn || !running) return false;
      const hearing = await seats.hearing(group.id, HEARING_LIMIT);
      const said = hearing?.heard.find((item) => item.seq === seq);
      if (!hearing || !said) return false;
      const keys = called(said);
      // 派送的话（一个新任务）、让 AI 改成果的话、另一个任务箱里说的话要单开一轮，不插话
      const whole =
        said.dispatch !== undefined ||
        Boolean(said.revising?.length) ||
        (said.box !== undefined && said.box !== group.turn.cardId);
      const others = keys.filter((key) => key !== running || whole);
      await seats.enqueue(
        group.id,
        others.map((key) => ({ key, seq, by: said.authorId })),
      );
      if (whole || (keys.length && !keys.includes(running))) return true;
      const heard = hearing.heard.filter((item) => item.seq <= seq);
      // 最后一行只写事实：这句是怎么说给它的。任务箱里没点名的话没有 @ 它，写成「@ 了你」它对不上上面的话
      // （2026-12-05 实测：上一句 @ 的是别的 AI，它当成不是问自己的，没回）
      const named = said.mentions.some((m) => m.kind === 'ai' && m.key === running);
      const ending = named
        ? `${said.name} 在你做的时候 @ 了你。`
        : said.box !== undefined
          ? `${said.name} 最后这句是点开你正在做的这个任务、在任务箱里说的：任务箱里没 @ 谁的话是说给做这个任务的 AI 的。`
          : keys.includes(running)
            ? `${said.name} 在你做的时候 @ 了全体 AI，这句由你出来负责。`
            : `${said.name} 在你做的时候在群里说的（没有 @ 谁）。`;
      try {
        await turns.interject(
          locked,
          group,
          hearingText(heard, hearing.roster, hearing.skipped, ending),
        );
      } catch (err) {
        // 正在交接或收尾：送不进去，这一轮做完由它接着看这句
        if (!(err instanceof HttpError && err.code === 'turn_not_ready')) throw err;
        await seats.enqueue(group.id, [{ key: running, seq, by: said.authorId }]);
        return true;
      }
      await seats.setHeard(group.id, seq);
      return true;
    },

    /**
     * 拿着群的锁开一轮（分工单、自己接话用）：返回这一轮的编号；群正忙、锁被占着返回 undefined
     * （之后再试）；开不成返回 error
     */
    async open(
      groupId: string,
      requestId: string,
      make: (hearing: Hearing) => SeatBrief | undefined,
    ): Promise<{ runId: string } | { error: string } | undefined> {
      try {
        return await withMessageLock(deps.store, groupId, async (locked) => {
          const group = await locked.find(groupId);
          if (!group || group.turn) return undefined;
          const message = await begin(locked, group, requestId, make);
          if (!message) return undefined;
          const runId = (message.data as { runId?: string }).runId;
          return message.status === 'failed' || !runId
            ? { error: message.error ?? '这一轮没能开始' }
            : { runId };
        });
      } catch (err) {
        if (err instanceof HttpError && err.code === 'conversation_busy') return undefined;
        deps.logger.warn({ err, groupId }, '没能在群里开一轮');
        return undefined;
      }
    },
  };
}
export type GroupTurns = ReturnType<typeof createGroupTurns>;
