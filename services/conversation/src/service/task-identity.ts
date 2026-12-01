// 一轮算在哪个任务上（用户 2026-12-02 定：任务主题没变就不新开）。
// - 用户在画布里点了改哪个任务的成果：算在那个任务上（修改，task-cards 的 revised）。
// - 开这一轮时最近的任务没做完（出错、停下、在等用户回答问卷或确认任务单、待办没做完），这一轮又动手了：
//   接着算在它上面（「继续」「接着干」不会单开一个任务）。
// - AI 收尾时在 oasis-deliver 里写明这一轮是哪个任务：按它的（「AI 大于程序」）——写的是已有任务的名字就算在
//   那个任务上（做完了的算修改），写的是新名字就是一个新任务、用它当任务名。用户在画布里点的不换。
// 开每一轮时把这份会话里最近的任务告诉 AI，它才写得出名字。
import type { TaskCard } from '@oasis/contracts/conversation';
import {
  inGroup,
  roomOf,
  type Conversation,
  type ConversationRepo,
  type Message,
} from '../repo/conversation-repo.ts';
import type { Turn } from '../repo/schema.ts';

const STATUS_TEXT: Record<TaskCard['status'], string> = {
  running: '在做',
  done: '已完成',
  stopped: '停下了',
  failed: '出错了',
};
/** AI 问了用户、给了任务单：等用户答 */
const OPEN_BLOCK = /```oasis-(questions|plan)\b/;
/** 告诉 AI 最近几个任务 */
const NOTE_TASKS = 8;

/** 这段对话里这个 AI 的任务卡（群里只看它自己的），最近的在前 */
async function cardsOf(store: ConversationRepo, conversation: Conversation, limit: number) {
  const cards = await store.recentTaskCards(roomOf(conversation), limit);
  return inGroup(conversation)
    ? cards.filter((card) => card.authorId === conversation.modelKey)
    : cards;
}

/** 这一轮算在 card 上：修改它（revision 加一），或接着做它（没做完的） */
export function attachTo(
  card: Message,
  how: 'revise' | 'continue',
): Pick<Turn, 'cardId' | 'revises'> {
  const before = card.data as TaskCard;
  return {
    cardId: card.id,
    revises: {
      ...(before.title ? { title: before.title } : {}),
      runs: before.runs ?? [before.runId],
      revision: (before.revision ?? 0) + (how === 'revise' ? 1 : 0),
      spentMicro: before.spentMicro,
      files: before.files,
      ...(before.main ? { main: before.main } : {}),
      ...(before.changed ? { changed: before.changed } : {}),
      before,
      ...(how === 'continue' ? { continues: true } : {}),
    },
  };
}

/** 最近的任务没做完：返回它的卡（消息 ID） */
export async function unfinishedTask(
  store: ConversationRepo,
  conversation: Conversation,
): Promise<string | undefined> {
  const [latest] = await cardsOf(store, conversation, 10);
  if (!latest) return undefined;
  const card = latest.data as TaskCard;
  if (card.status === 'failed' || card.status === 'stopped' || card.asking) return latest.id;
  if (card.status !== 'done') return undefined;
  // 做完了但在等用户：它最后那段话问了问题、给了任务单，或者待办没做完
  const runs = new Set(card.runs ?? [card.runId]);
  const last = (await store.listMessages(roomOf(conversation), 30))
    .filter((m) => m.authorKind === 'ai' && m.kind === 'text' && runs.has(String(m.data.runId)))
    .at(-1);
  if (!last) return undefined;
  const todos = (last.data.todos ?? []) as { status: string }[];
  return OPEN_BLOCK.test(last.content) || todos.some((todo) => todo.status !== 'done')
    ? latest.id
    : undefined;
}

/** 给 AI 的：这份会话（群里是它自己）最近的任务和它们现在怎么样了；一个都没有就是空的 */
export async function tasksNote(
  store: ConversationRepo,
  conversation: Conversation,
): Promise<string> {
  const cards = (await cardsOf(store, conversation, NOTE_TASKS * 2))
    .map((message) => message.data as TaskCard)
    .filter((card) => card.title)
    .slice(0, NOTE_TASKS);
  if (!cards.length) return '';
  const whose = inGroup(conversation) ? '你在这个群里做过的任务' : '这份会话里已有的任务';
  return `（${whose}，最近的在前：${cards.map((card) => `「${card.title}」${STATUS_TEXT[card.status]}`).join('；')}。）`;
}

/** 开这一轮时没做完的那个任务：这一轮动手了，接着算在它上面 */
export async function followTask(
  store: ConversationRepo,
  conversation: Conversation,
  turn: Turn,
): Promise<void> {
  if (turn.cardId || !turn.follows) return;
  const card = await store.findMessage(roomOf(conversation), turn.follows);
  if (!card || (card.data as TaskCard).status === 'running') return;
  Object.assign(turn, attachTo(card, 'continue'));
  await store.updateTurn(conversation.id, turn.runId, {
    cardId: turn.cardId,
    revises: turn.revises,
  });
}

/** 把这一轮从它现在算在的任务上拿下来：这一轮自己开的卡删掉，接上的那张照原来的样子放回去 */
async function releaseTask(store: ConversationRepo, turn: Turn): Promise<void> {
  if (!turn.cardId) return;
  const before = turn.revises?.before;
  if (before)
    await store.updateMessage(turn.cardId, {
      content: before.status === 'running' ? '任务进行中' : '任务结束',
      data: before,
    });
  else if (!turn.revises) await store.deleteMessage(turn.cardId);
  else return; // 早先开的一轮没记原来的样子：放不回去，就不换
  delete turn.cardId;
  delete turn.revises;
}

/**
 * AI 收尾时写明这一轮是哪个任务（claim 是它写的任务名）：已有的就算在那个任务上（做完了的算修改，没做完的
 * 算接着做），新的就是新任务、用这个名字。用户在画布里点了改哪个任务的，不换
 */
export async function claimTask(
  store: ConversationRepo,
  conversation: Conversation,
  turn: Turn,
  claim: string,
): Promise<void> {
  if (turn.revises && !turn.revises.continues) return;
  const named = (await cardsOf(store, conversation, 50)).find(
    (card) => (card.data as TaskCard).title === claim,
  );
  if (!named) {
    // 新的事：程序猜成接着做的放回去；这一轮自己开的卡换个名字
    if (turn.revises) await releaseTask(store, turn);
    if (!turn.revises) turn.title = claim;
    return;
  }
  if (named.id === turn.cardId || (named.data as TaskCard).status === 'running') return;
  await releaseTask(store, turn);
  if (turn.cardId) return;
  Object.assign(
    turn,
    attachTo(named, (named.data as TaskCard).status === 'done' ? 'revise' : 'continue'),
  );
}
