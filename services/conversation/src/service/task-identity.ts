// 一轮算在哪个任务上。是不是任务由用户定（用户 2026-12-04）：派送出去的才是任务，程序不再按「动没动手、
// 交没交文件、上一件做没做完」去猜。一轮接到一个已有的任务上只有这几种：
// - 用户点开任务箱在里面说话：接着做那个任务（做完的也是回到进行中，代表这个任务还没结束）；
// - 群里同一次派送叫了几个 AI、分工单分出去的活：接着做同一个任务（箱子跟任务走，不跟 AI 走）；
// - 用户在画布里让 AI 改这个任务的成果：修改（卡在修改中，task-cards 的 revised）；
// - 箱子外面说到一个已有的任务：AI 收尾时在 oasis-deliver 里写明这一轮是哪个任务（「AI 大于程序」）——
//   做完的算修改，没做完的算接着做。AI 写的是新名字：这一轮是派送开的就给它的任务改名，不是派送的不出卡。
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
/** 告诉 AI 最近几个任务 */
const NOTE_TASKS = 8;

/** 这一轮算在 card 上：修改它（revision 加一），或接着做它 */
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
      ais: before.ais ?? [card.authorId],
      ...(before.main ? { main: before.main } : {}),
      ...(before.changed ? { changed: before.changed } : {}),
      ...(before.via ? { via: before.via } : {}),
      ...(before.from ? { from: before.from } : {}),
      ...(how === 'continue' ? { continues: true } : {}),
    },
  };
}

/** 给 AI 的：这份会话（群里是全群）最近的任务和它们现在怎么样了；一个都没有就是空的 */
export async function tasksNote(
  store: ConversationRepo,
  conversation: Conversation,
): Promise<string> {
  const cards = (await store.recentTaskCards(roomOf(conversation), NOTE_TASKS * 2))
    .map((message) => message.data as TaskCard)
    .filter((card) => card.title)
    .slice(0, NOTE_TASKS);
  if (!cards.length) return '';
  const whose = inGroup(conversation) ? '这个群里已有的任务' : '这份会话里已有的任务';
  return `（${whose}，最近的在前：${cards.map((card) => `「${card.title}」${STATUS_TEXT[card.status]}`).join('；')}。）`;
}

/**
 * AI 收尾时写明这一轮是哪个任务（claim 是它写的任务名）。这一轮已经在一个任务上（派送开的、箱子里说的、
 * 画布里让改的，都是用户定的）：不换，只有派送新开的那张卡跟着改名。不在任务上的一轮：写的是已有任务的
 * 名字就接上去（做完的算修改，没做完的算接着做）；写的是新名字不出卡
 */
export async function claimTask(
  store: ConversationRepo,
  conversation: Conversation,
  turn: Turn,
  claim: string,
): Promise<void> {
  const named = (await store.recentTaskCards(roomOf(conversation), 50)).find(
    (card) => (card.data as TaskCard).title === claim,
  );
  if (turn.cardId) {
    if (!turn.revises && !named) turn.title = claim;
    return;
  }
  if (!named || (named.data as TaskCard).status === 'running') return;
  Object.assign(
    turn,
    attachTo(named, (named.data as TaskCard).status === 'done' ? 'revise' : 'continue'),
  );
}
