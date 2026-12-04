// 与 migrations/ 里的表一一对应（表结构以 SQL 迁移为准）。
import type { Dispatch, TaskCard, TaskFile } from '@oasis/contracts/conversation';
import type { Permissions, Workplace } from '@oasis/contracts/harness';
import type { Confirmation } from '@oasis/contracts/model-gateway';
import { bigint, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** 正在进行的一轮：harness 的一次运行，以及跟进它写消息时要记住的位置 */
export interface Turn {
  runId: string;
  startedAt: string;
  /** 任务名：画布上任务框的标题、成果在电脑上的文件夹名（以前开的轮没有） */
  title?: string;
  /** 已经写进消息的最后一个运行事件序号（从 -1 开始） */
  cursor: number;
  /** 正在写的那条 AI 消息（AI 看到插话后换一条新的） */
  segmentId: string;
  /** 送进这一轮、AI 还没看到的插话条数 */
  unheard?: number;
  /** 上次写到任务卡上的这一轮的花费：卡上的总花费按「现在的减去上次的」接上（几个 AI 同时做一个任务时互不覆盖） */
  cardSpent?: number;
  /**
   * 这几条插话各是因为哪句话送进来的（用户消息 ID，按先后）：AI 看到时新起的那一段记着它回的是哪句（replyTo），
   * 话是在别处（另一个任务箱、聊天里）说的，网页在那里也显示它回的那几句
   */
  asked?: string[];
  /**
   * 任务卡消息：这一轮算在哪个任务上。是不是任务由用户定（2026-12-04）——派送开的一轮一开始就建卡；箱子里
   * 说话开的、画布里让 AI 改的一轮一开始就是那个任务的卡；AI 收尾时写明是哪个已有任务的，那时才接上。别的轮没有
   */
  cardId?: string;
  /** 这一轮是派送开的：哪种派送、哪句话派的（记在它的任务卡上） */
  dispatch?: { via: Dispatch; from: string };
  /** 这一轮是在任务箱里做的（派送开的，或用户在箱子里说话开的）：它的 AI 消息带着 box，聊天里只在箱子里显示 */
  boxed?: boolean;
  /**
   * 这一轮算在一个已有的任务上：那张卡在这一轮之前的样子（名字、做过的每一轮、成果、已经花的、哪种派送、
   * 做过它的 AI）。continues：接着做（用户在箱子里接着说的、同一次派送的另一个 AI、没做完的任务），做完的任务
   * 也是回到进行中；没有它就是修改（画布里让 AI 改、箱子外面说要改），卡在修改中、revision 加一
   */
  revises?: Pick<
    TaskCard,
    'title' | 'spentMicro' | 'files' | 'main' | 'changed' | 'via' | 'from'
  > & {
    runs: string[];
    revision: number;
    ais: string[];
    continues?: boolean;
  };
  /** 这一轮在等用户点的确认卡（跟进时从 model-gateway 拿来） */
  confirmations?: Confirmation[];
  /** 做好了、还没登记进画布的文件（out/ 下，相对工作目录）：跟进时登记，做好一个进一个 */
  delivering?: string[];
  /** 这一轮已经登记进画布的成果 */
  files?: TaskFile[];
  /** 群里的一轮：是谁的话引来的（用户 ID）。他们和群主能停下这一轮 */
  callers?: string[];
}

export const conversations = pgTable('conversations', {
  id: uuid('id').primaryKey().defaultRandom(),
  /**
   * dm 和 AI 的私聊；group 群（聊天记录、在哪干活、群的设置；它自己不开轮）；seat 群里一个 AI（parentId 指向群）：
   * 名字、负责什么、移出时间，也是这个 AI 在群里的那一份会话——它正在做的一轮、接着哪一轮、听到群里第几条、
   * 排在它后面的事都记在这一行，群里几个 AI 可以同时做（用户 2026-12-05 定）；direct 两个好友的私聊（两人都是
   * 成员，消息和推送用群的那一套）。task、home 是早先的：私聊、群里派到云端的任务各自的会话，群里成员的家
   * （parentId 指向那段对话；2026-12-01、12-02 起不再新开，留着等删对话、解散群时清掉它们在别的服务里的东西）
   */
  kind: text('kind', { enum: ['dm', 'group', 'seat', 'direct', 'task', 'home'] }).notNull(),
  ownerId: uuid('owner_id').notNull(),
  modelKey: text('model_key'),
  title: text('title').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  lastMessageAt: at('last_message_at'),
  nextMessageSeq: bigint('next_message_seq', { mode: 'number' }).notNull().default(0),
  /** 正在进行的一轮；没有为 null */
  turn: jsonb('turn').$type<Turn>(),
  /** 当前会话最近的一轮：下一轮接着它的会话做；清空后为 null */
  lastRunId: uuid('last_run_id'),
  /** 在哪干活：空是云端沙箱 */
  workplace: jsonb('workplace').$type<Workplace>(),
  /** 权限：空按在哪干活的默认 */
  permissions: jsonb('permissions').$type<Permissions>(),
  /** 群里的 AI 挂在哪个群（它干活也在群的那一个工作目录里）；私聊早先派到云端的任务挂在哪段私聊 */
  parentId: uuid('parent_id'),
  /** 群里一个 AI 的会话听到群里第几条消息了（群里的话交给它到哪了） */
  heardSeq: bigint('heard_seq', { mode: 'number' }).notNull().default(0),
  /** 群：光色、发言方式、群文件拿到第几版；群里的 AI：负责什么、什么时候被移出、排在它后面的事 */
  options: jsonb('options').$type<Record<string, unknown>>().notNull().default({}),
});

export const messages = pgTable('messages', {
  id: uuid('id').primaryKey().defaultRandom(),
  conversationId: uuid('conversation_id').notNull(),
  seq: bigint('seq', { mode: 'number' }).notNull().default(0),
  authorKind: text('author_kind', { enum: ['user', 'ai'] }).notNull(),
  authorId: text('author_id').notNull(),
  content: text('content').notNull(),
  status: text('status', { enum: ['complete', 'streaming', 'failed'] }).notNull(),
  error: text('error'),
  kind: text('kind', { enum: ['text', 'task', 'topic', 'assign'] })
    .notNull()
    .default('text'),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: at('created_at').notNull().defaultNow(),
});

// 群成员（group_members）、好友申请和好友关系（friend_requests、friendships）只用手写 SQL 读写
// （group-repo.ts、friend-repo.ts），表结构见 migrations。
