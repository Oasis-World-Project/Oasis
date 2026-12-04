// 一轮进行中说的话交给 AI（用户 2026-12-05 定：什么情况都不能等 AI 把手上的事做完才回）：马上作为插话送进这一轮，
// AI 做完手上这一步就看到、先回它；这一轮正在交接或收尾、送不进去就排着，做完马上接着开。没有一轮在做就用它开一轮。
import { HttpError, type ServiceClient } from '@oasis/service-kit';
import type { Conversation, ConversationRepo, Message } from '../repo/conversation-repo.ts';

type Begin = (
  store: ConversationRepo,
  conversation: Conversation,
  userMessages: Message[],
  requestId: string,
) => Promise<Message[]>;

export function createDelivery(deps: {
  harness: ServiceClient;
  /** 跟进这个对话正在进行的一轮（AI 看到插话时在它后面接着写） */
  follow: (conversationId: string) => void;
  begin: Begin;
}) {
  const { harness, follow } = deps;

  /**
   * 把一句话作为插话送进正在进行的一轮：AI 做完手上这一步就看到（还没开始的话开头那句之后就看到）。
   * asked：因为哪句话送的（AI 看到时新起的那一段记着它回的是哪句）。这一轮在交接或收尾、送不进去时 409。
   */
  async function interject(
    store: ConversationRepo,
    conversation: Conversation,
    text: string,
    asked: string,
  ) {
    const { turn } = conversation;
    if (!turn) throw new HttpError(409, 'turn_not_active', '这一轮已经结束了');
    follow(conversation.id);
    try {
      await harness.json('POST', `/internal/runs/${turn.runId}/messages`, { body: { text } });
    } catch (err) {
      if (err instanceof HttpError && (err.statusCode === 409 || err.statusCode === 404))
        throw new HttpError(
          409,
          'turn_not_ready',
          '这一轮正在交接或收尾，暂时送不进去；这句还排着，做完会接着做',
        );
      throw err;
    }
    await store.updateTurn(conversation.id, turn.runId, {
      unheard: (turn.unheard ?? 0) + 1,
      asked: [...(turn.asked ?? []), asked],
    });
  }

  return {
    interject,

    /**
     * 一句话交给这个对话（调用方拿着 message 锁），返回新增的消息：有一轮在做就马上作为插话送进去，送进去的是
     * text；later：这句还要单开一轮来做（text 里写明了），送进去以后排着，这一轮做完接着开。没有一轮在做就用它
     * 开一轮。这一轮正在交接或收尾、送不进去时这句排着，做完接着开。
     */
    async deliver(
      store: ConversationRepo,
      conversation: Conversation,
      user: Message,
      text: string,
      requestId: string,
      later = false,
    ): Promise<Message[]> {
      const { turn } = conversation;
      if (!turn) {
        const replies = await deps.begin(store, conversation, [user], requestId);
        return [(await store.findMessage(conversation.id, user.id)) ?? user, ...replies];
      }
      try {
        await interject(store, conversation, text, user.id);
      } catch (err) {
        if (!(err instanceof HttpError && err.code === 'turn_not_ready')) throw err;
        const queued = await store.updateMessage(user.id, {
          data: { ...user.data, pending: true },
        });
        return [queued ?? user];
      }
      const updated = await store.updateMessage(user.id, {
        data: later
          ? { ...user.data, interjection: true, pending: true }
          : { ...user.data, runId: turn.runId, interjection: true },
      });
      return [updated ?? user];
    },
  };
}
