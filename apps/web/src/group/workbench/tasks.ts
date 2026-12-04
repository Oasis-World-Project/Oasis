// 这段聊天里的任务（聊天里的任务箱、任务弹窗、工作台「任务」页签用的是同一份），四栏：待开始、进行中、已完成、
// 修改中。是不是任务由用户定：派送出去的才有任务卡，一张卡一条；在箱子里接着说的、让 AI 改的那几轮算在同一条上
// （箱子里接着说的回到「进行中」，从外面要求改的在「修改中」）；停下的、出错的、等人回答的都还没完，在「进行中」；
// 分工单里还没开工的每一项也是一条（在「待开始」）。
// 从消息里拼出来：任务卡（任务名、花费、交的文件、做过的每一轮），和这个任务里的每一句话——派送的那句、
// 在箱子里说的、在聊天里插进来的，AI 的每一段（带步骤、待办）；在这个任务里说的话 AI 正在做别的事时回的那一段，
// 也放一份在这里（回在哪就在哪写着，这里标着是在别处回的）。
import type {
  AssignItem,
  Dispatch,
  MessagePart,
  TaskFile,
  TodoItem,
} from '@oasis/contracts/conversation';
import type { GroupMessage } from '@oasis/contracts/group';
import { splitBlocks } from '../../chat/blocks.ts';
import { cardState, type TaskState } from '../../chat/task-status.ts';

export type TaskColumn = 'wait' | 'doing' | 'done' | 'fixing';
export const TASK_COLUMNS: { id: TaskColumn; title: string }[] = [
  { id: 'wait', title: '待开始' },
  { id: 'doing', title: '进行中' },
  { id: 'done', title: '已完成' },
  { id: 'fixing', title: '修改中' },
];

/**
 * 任务里的一句：用户的话带着在哪说的（派送时、在箱子里、在聊天里）；AI 的一段没有，回这个任务里的话、却是在它
 * 做别的事时回的那一段标着 elsewhere
 */
export interface ThreadEntry {
  message: Extract<GroupMessage, { kind: 'text' }>;
  where?: 'dispatch' | 'box' | 'chat';
  elsewhere?: boolean;
}

export interface RoomTask {
  /** 最近的那一轮 */
  runId: string;
  /** 做过的每一轮（点开任务用哪一轮的编号都找得到它）；分工单里还没有自己那张卡的一项没有 */
  runs?: string[];
  /** 任务箱：任务卡那条消息的 ID（在箱子里说的话带着它）。分工单里还没有自己那张卡的一项没有 */
  box?: string;
  /** 最近做它的那个 AI */
  key: string;
  /** 做过它的 AI，按先后（箱子跟任务走，不跟 AI 走） */
  ais: string[];
  /** 哪种派送（2026-12-04 以前的任务没记，按本地的显示） */
  via: Dispatch;
  title: string;
  column: TaskColumn;
  /** 现在的状态：任务箱、弹窗上写的那个词 */
  state: TaskState;
  /** 这个任务里的每一句，按先后 */
  thread: ThreadEntry[];
  /** 那句说明：正在做哪一步、在等什么、做了几步 */
  note: string;
  /** 在等人：回答它的问题、点确认卡（这一条上亮一个红点） */
  asking?: boolean;
  /** 出错或停下了，还能让它继续 */
  resumable?: boolean;
  /** 进行中：待办做完了百分之几（没列待办就没有） */
  percent?: number;
  /** 过程：这一轮按先后的每一段（步骤、边做边说的话、提示） */
  parts: MessagePart[];
  todos?: TodoItem[];
  /** 交的文件；有主成果时它排在最前面（任务卡上就是这个顺序） */
  files: TaskFile[];
  /** 主成果的路径：AI 收尾时自己写明的；没写就没有 */
  main?: string;
  /** 用户电脑上项目里改了的文件（相对项目）；能直接看的另外在 files 里 */
  changed?: string[];
  spentMicro: number;
  startedAt: string;
  finishedAt: string | null;
  live: boolean;
  /** 能从任务里删掉：结束了的（做完、没做成、没接、撤掉的）；在做的、还没开工的不能 */
  removable: boolean;
  /** 这张卡是分工单里的一项：哪份单子、哪一项、单子关上没有、谁发的、谁引来的（他们和群主能改） */
  plan?: { messageId: string; item: AssignItem; open: boolean; lead: string; callers: string[] };
}

type Text = Extract<GroupMessage, { kind: 'text' }>;
type Card = Extract<GroupMessage, { kind: 'task' }>;
type Assign = Extract<GroupMessage, { kind: 'assign' }>;

/** 分工单里的一项现在到哪了，写成一句话 */
export function itemNote(item: AssignItem): string {
  const why = item.note ? `：${item.note}` : '';
  switch (item.status) {
    case 'waiting':
      return item.after.length ? `等第 ${item.after.join('、')} 项交了再开工` : '等它有空就开工';
    case 'running':
      return '正在做';
    case 'done':
      return '交了';
    case 'declined':
      return `没接${why}`;
    case 'failed':
      return `没做成${why}`;
    case 'stopped':
      return `停下了${why}`;
    case 'dropped':
      return '人撤掉了';
  }
}

const planOf = (message: Assign, item: AssignItem): NonNullable<RoomTask['plan']> => ({
  messageId: message.id,
  item,
  open: message.data.status === 'open',
  lead: message.authorId,
  callers: message.data.callers ?? [],
});

/** 分工单里还没有自己那一轮可看的几项（还没开工的、刚开工还没动手的、没接的）：各一张卡 */
function itemTasks(message: Assign, shown: Set<string>): RoomTask[] {
  return message.data.items
    .filter((item) => !item.removed && (!item.runId || !shown.has(item.runId)))
    .map((item) => ({
      runId: `${message.id}:${item.id}`,
      key: item.key,
      ais: [item.key],
      via: 'local' as const,
      title: item.task,
      column: item.status === 'waiting' ? 'wait' : item.status === 'running' ? 'doing' : 'done',
      state: item.status === 'waiting' ? 'wait' : item.status === 'running' ? 'doing' : 'done',
      thread: [],
      note: itemNote(item),
      parts: [],
      files: [],
      spentMicro: 0,
      startedAt: message.createdAt,
      finishedAt: null,
      live: item.status === 'running',
      removable: item.status !== 'waiting' && item.status !== 'running',
      plan: planOf(message, item),
    }));
}

/** 话里还有没答的问卷、没确认的任务单 */
const asks = (message: Text) =>
  message.status === 'complete' &&
  splitBlocks(message.content).some((block) => block.kind !== 'text');

/**
 * 把消息拼成任务，新的在前。messages 里可以有重复（工作台另读的和聊天里已有的）：同一条以后面的为准。
 */
export function tasksOf(messages: GroupMessage[]): RoomTask[] {
  const unique = [...new Map(messages.map((message) => [message.id, message])).values()].sort(
    (a, b) => a.seq - b.seq,
  );
  const cards = unique.filter((message): message is Card => message.kind === 'task');
  /** 一轮算在哪个任务上：改过的任务，它做过的每一轮都算在最近那一轮名下 */
  const taskOf = new Map(
    cards.flatMap((card) =>
      (card.data.runs ?? []).map((runId): [string, string] => [runId, card.data.runId]),
    ),
  );
  const runs = new Map<string, { texts: Text[]; said: Text[]; replies: Text[]; card?: Card }>();
  const textById = new Map(
    unique.flatMap((message) => (message.kind === 'text' ? [[message.id, message] as const] : [])),
  );
  /** 用户的一句话算在哪个任务里：在它箱子里说的、派送出它的那句、开了或插进了它某一轮的 */
  const taskOfSaid = (message: Text) => {
    const { box, runId } = message.data;
    const card =
      (box && cards.find((found) => found.id === box)) ||
      cards.find((found) => found.data.from === message.id);
    return card?.data.runId ?? (runId ? (taskOf.get(runId) ?? runId) : undefined);
  };
  const plans: Assign[] = [];
  /** 每个 AI 最新说的那条话：只有它上面的问卷还等着人答，只有它出错、停下了还等着人说「继续」 */
  const latest = new Map<string, string>();
  for (const message of unique) {
    if (message.role !== 'assistant') {
      // 送不进去、还排着的话不算（送进去让 AI 回过、排着单开一轮的算）
      const runId =
        message.kind === 'text' &&
        !(message.data.pending && !message.data.interjection) &&
        taskOfSaid(message);
      if (runId && message.kind === 'text') {
        const run = runs.get(runId) ?? { texts: [], said: [], replies: [] };
        runs.set(runId, run);
        run.said.push(message);
      }
      continue;
    }
    if (message.kind === 'assign') {
      plans.push(message);
      continue;
    }
    const own = message.kind === 'topic' ? undefined : message.data.runId;
    if (!own) continue;
    const runId = taskOf.get(own) ?? own;
    const run = runs.get(runId) ?? { texts: [], said: [], replies: [] };
    runs.set(runId, run);
    if (message.kind === 'text') {
      run.texts.push(message);
      latest.set(message.authorId, message.id);
      // 它回的是在另一个任务里说的话（它正在做这件事时有人在那边说话）：那个任务里也放一份
      const asked = message.data.replyTo ? textById.get(message.data.replyTo) : undefined;
      const there = asked && taskOfSaid(asked);
      if (there && there !== runId) runs.get(there)?.replies.push(message);
    } else if (message.kind === 'task') run.card = message;
  }
  const tasks: RoomTask[] = [];
  for (const [runId, { texts, said, replies, card }] of runs) {
    const last = texts.at(-1);
    const parts = texts.flatMap((message) => message.data.parts ?? []);
    const steps = parts.filter((part) => part.type === 'step');
    const newest = last !== undefined && latest.get(last.authorId) === last.id;
    const answering = last !== undefined && newest && asks(last);
    if (!card) continue;
    const live = texts.some((message) => message.status === 'streaming');
    const running = live || card.data.status === 'running';
    const failed = last?.status === 'failed' || card.data.status === 'failed';
    const stopped = Boolean(last?.data.stopped) || card.data.status === 'stopped';
    // 现在的状态：卡上记的，加上从消息里看出来的（这一段还在写、最新这段话里的问卷还没人答）
    const known = cardState(card.data);
    const state: TaskState = running
      ? known === 'confirm' || known === 'fixing'
        ? known
        : 'doing'
      : failed
        ? 'failed'
        : stopped
          ? 'paused'
          : answering
            ? 'asking'
            : known === 'asking'
              ? 'asking'
              : 'done';
    // 已完成里只有做完的；修改中是从箱子外面要求改的那一轮正在做；别的都还没完，在进行中
    const column: TaskColumn =
      state === 'done' ? 'done' : running && card.data.fixing ? 'fixing' : 'doing';
    const resumable = !running && (failed || stopped);
    const asking = state === 'asking' || state === 'confirm';
    const todos = texts.findLast((message) => message.data.todos?.length)?.data.todos;
    const doing = steps.findLast((step) => step.status === 'running');
    const { files } = card.data;
    const changed = card.data.changed ?? [];
    const did = [
      `做了 ${steps.length} 步`,
      files.length ? `交了 ${files.length} 个文件` : '',
      changed.length ? `改了 ${changed.length} 个文件` : '',
    ]
      .filter(Boolean)
      .join('，');
    tasks.push({
      runId,
      runs: card.data.runs ?? [card.data.runId],
      box: card.id,
      key: (last ?? card).authorId,
      ais: card.data.ais ?? [card.authorId],
      via: card.data.via ?? 'local',
      title: card.data.title ?? texts.find((message) => message.data.title)?.data.title ?? '任务',
      column,
      state,
      thread: [
        ...texts.map((message) => ({ message })),
        ...replies.map((message) => ({ message, elsewhere: true })),
        ...said.map((message) => ({
          message,
          where: message.data.dispatch
            ? ('dispatch' as const)
            : message.data.box
              ? ('box' as const)
              : ('chat' as const),
        })),
      ].sort((a, b) => a.message.seq - b.message.seq),
      note:
        state === 'asking'
          ? '在等人回答它的问题'
          : running
            ? card.data.asking
              ? '在等确认'
              : (doing?.label ?? '正在想…')
            : failed
              ? '出错了，点开可以让它继续'
              : stopped
                ? '停下了，点开可以让它继续'
                : did,
      ...(asking ? { asking } : {}),
      ...(resumable ? { resumable } : {}),
      ...(running && todos?.length
        ? {
            percent: Math.round(
              (todos.filter((todo) => todo.status === 'done').length / todos.length) * 100,
            ),
          }
        : {}),
      parts,
      ...(todos ? { todos } : {}),
      files,
      ...(card.data.main ? { main: card.data.main } : {}),
      ...(changed.length ? { changed } : {}),
      spentMicro: card.data.spentMicro,
      startedAt: card.data.startedAt,
      finishedAt: running ? null : card.data.finishedAt,
      live: Boolean(running),
      removable: !running && card.data.status !== 'running',
    });
  }
  const shown = new Set(tasks.map((task) => task.runId));
  // 已经开工、有自己那一轮的项：那一轮的卡上也记着它是分工单里的哪一项
  for (const message of plans)
    for (const item of message.data.items) {
      const task = tasks.find((found) => found.runId === item.runId);
      if (task) task.plan = planOf(message, item);
    }
  return [...tasks, ...plans.flatMap((plan) => itemTasks(plan, shown))].reverse();
}

/** 任务有没有变的记号：有任务开始、结束、换了状态，工作台就重新读一遍 */
export const workMark = (messages: GroupMessage[]) =>
  messages
    .filter((message) => message.role === 'assistant' && message.kind !== 'topic')
    .map((message) =>
      message.kind === 'assign'
        ? `${message.id}:${message.data.status}:${message.data.items.map((item) => `${item.status}${item.key}${item.task.length}${item.removed ? 'x' : ''}`).join('')}`
        : message.kind === 'task'
          ? `${message.id}:${message.data.status}:${message.data.runId}:${message.data.asking ?? ''}${message.data.open ?? ''}`
          : message.status === 'streaming'
            ? `${message.id}:live`
            : '',
    )
    .filter(Boolean)
    .join(',');
