// AI 的话里能做的事（答问卷、确认任务单、「继续」）都是往对话里发一句话：群里是 @ 着它发，私聊里直接发。
// 停下是停它这一轮；私聊里排着的话可以删掉。
import { removeMessage, stopRun, stopTurn } from '../api/queries.ts';
import type { ChatActions } from '../chat/use-chat-actions.ts';
import { dmAct, type Room } from './room.ts';

/** box：这些事是在哪个任务箱里做的（答它在箱子里问的、让它接着做）——发的话带着它，接着做那个任务 */
export function actionsFor(room: Room, key: string, box?: string): ChatActions {
  const { group } = room;
  const dm = group.kind === 'dm';
  // 它正在做的那一轮（群里每个 AI 各有各的；私聊是这段私聊的）
  const runId = group.ais.find((ai) => ai.key === key)?.runId;
  return {
    conversationId: group.id,
    busy: room.sending || room.busy ? 'send' : null,
    error: null,
    turnActive: Boolean(runId),
    say: (_name, content, attachments) =>
      room.send(content, dm ? [] : [{ kind: 'ai', key }], {
        ...(attachments ? { attachments } : {}),
        ...(box ? { box } : {}),
      }),
    unqueue: async (messageId) =>
      dm ? dmAct(room, () => removeMessage(group.id, messageId)) : false,
    stop: async () => {
      if (dm) await dmAct(room, () => stopTurn(group.id));
      else if (runId) await room.act(() => stopRun(group.id, runId));
    },
    focusComposer: (hint) => {
      if (!dm) room.mention({ kind: 'ai', key });
      room.focus(hint);
    },
  };
}
