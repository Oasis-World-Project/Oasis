// conversation 的对外接口：私聊（群聊见 group.ts）。私聊里的 AI 就是干活的主 AI：用户说一句话开一轮
// （harness 的一次运行），一轮进行中再说的话是插话；AI 说的话和做的每一步写进 AI 的消息里。
import { z } from 'zod';
import { ArtifactCategory, UploadBody } from './canvas.ts';
import { Permissions, Workplace } from './harness.ts';
import { Confirmation, ConfirmDecision } from './model-gateway.ts';

/** 正在进行的一轮 */
export const TurnState = z.object({
  runId: z.uuid(),
  startedAt: z.iso.datetime(),
  /** 这一轮在等用户点的确认卡（AI 要做超出权限的事、要用花钱的工具） */
  confirmations: z.array(Confirmation).default([]),
});
export type TurnState = z.infer<typeof TurnState>;

export const ConversationBody = z.object({
  id: z.uuid(),
  kind: z.enum(['dm', 'group']),
  title: z.string(),
  /** 用户给这段私聊起的标题（没起就没有，显示 AI 的名字） */
  customTitle: z.string().optional(),
  modelKey: z.string().nullable(),
  createdAt: z.iso.datetime(),
  lastMessageAt: z.iso.datetime().nullable(),
  /** 正在进行的一轮；没有为 null */
  turn: TurnState.nullable(),
  /** 这个私聊在哪干活、权限（下一轮起用） */
  workplace: Workplace,
  permissions: Permissions,
});
export type ConversationBody = z.infer<typeof ConversationBody>;

/** 改在哪干活和权限：换地方从新话题开始（AI 的记忆在原来那边）；一轮进行中不能换地方 */
export const SetupBody = z.object({ workplace: Workplace, permissions: Permissions });
export type SetupBody = z.infer<typeof SetupBody>;

/** 用户点确认卡 */
export const ConfirmBody = z.object({ decision: ConfirmDecision });

export const ConversationList = z.object({ conversations: z.array(ConversationBody) });

export const CreateDmBody = z.object({ modelKey: z.string().min(1).max(50) });

/** 消息上的附件：canvas 里的一个上传文件 */
export const MessageAttachment = UploadBody.pick({
  id: true,
  name: true,
  size: true,
  contentType: true,
});
export type MessageAttachment = z.infer<typeof MessageAttachment>;

/** 一条消息最多带几个文件 */
export const MAX_ATTACHMENTS = 10;

/**
 * 「让 AI 改」时消息带上的画布成果：还在 AI 这个话题工作目录里的直接改原文件，
 * 之前话题做的连同它用到的文件拷一份进去。name 是给人看的（应用是应用目录名）。
 */
export const MessageArtifact = z.object({
  id: z.uuid(),
  name: z.string(),
  path: z.string(),
});
export type MessageArtifact = z.infer<typeof MessageArtifact>;

/** 群里的一句话 @ 了谁：某个 AI（它的 key）、全体 AI、某个人 */
export const Mention = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('ai'), key: z.string().min(1).max(50) }),
  z.object({ kind: z.literal('all') }),
  z.object({ kind: z.literal('user'), userId: z.uuid() }),
]);
export type Mention = z.infer<typeof Mention>;

/** 一步里一个长任务的进展（见 StepPart.jobs） */
export const StepJob = z.object({
  id: z.string(),
  state: z.enum(['submitted', 'waiting', 'done', 'failed']),
  files: z.array(z.string()).optional(),
});
export type StepJob = z.infer<typeof StepJob>;

/** AI 在一轮里做的一步：调了什么工具（读写文件、跑命令、生图……），给人看的一句话和结果 */
export const StepPart = z.object({
  type: z.literal('step'),
  /** 工具调用的编号 */
  id: z.string(),
  /** dsh 的工具名，如 bash、write */
  tool: z.string(),
  label: z.string(),
  status: z.enum(['running', 'done', 'failed']),
  /** 失败的原因（截断过） */
  detail: z.string().optional(),
  /** 开始、结束的时间 */
  startedAt: z.iso.datetime().optional(),
  finishedAt: z.iso.datetime().optional(),
  /** 跑的是 oasis-tool 的哪个工具（如 image.generate）：生图、视频这类在进度页上是长任务 */
  oasisTool: z.string().optional(),
  /** 生图、视频这类工具通常要多久（秒，按调用记录）；没有记录时没有 */
  expectSeconds: z.number().int().positive().optional(),
  /**
   * 这一步写的、存下的文件（相对工作目录，如 out/海报.png）：写文件那一步还在做时是要写的文件，
   * 做完才算数；oasis-tool 说已保存的都算
   */
  files: z.array(z.string()).optional(),
  /**
   * 这一步里长任务（视频、音乐……）的进展，按任务号：submitted 交上去没等、waiting 等到上限还没好、
   * done 做好了（连同存下的文件）、failed 没做出来。几段先交后一起等时，进度页按任务号把交的那一步
   * 和等到的结果连成一张卡。
   */
  jobs: z.array(StepJob).optional(),
});
export type StepPart = z.infer<typeof StepPart>;

/** AI 消息按发生的顺序由几段组成：说的话、做的步骤、系统的提示（如服务中断后恢复） */
export const MessagePart = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  StepPart,
  z.object({ type: z.literal('notice'), text: z.string() }),
]);
export type MessagePart = z.infer<typeof MessagePart>;

/** AI 列的待办（只作参考，进度以真实发生的步骤为准） */
export const TodoItem = z.object({
  text: z.string(),
  status: z.enum(['pending', 'doing', 'done']),
});
export type TodoItem = z.infer<typeof TodoItem>;

/** 一轮做出或改了的成品（已登记进画布） */
export const TaskFile = z.object({
  artifactId: z.uuid(),
  name: z.string(),
  path: z.string(),
  size: z.number().int().nonnegative(),
  category: ArtifactCategory,
});
export type TaskFile = z.infer<typeof TaskFile>;

/** 派送的两种：local 就在这段对话干活的地方做；cloud 另租一台云端机器把重活放上去做（machine.ts） */
export const Dispatch = z.enum(['local', 'cloud']);
export type Dispatch = z.infer<typeof Dispatch>;

/**
 * 任务卡（聊天里画成任务箱）：**是不是任务由用户定**（用户 2026-12-04）——用「本地派送」「云端派送」发出去的那件事
 * 才是任务，哪怕只是聊聊天；没派送的话，交代得再明确也不出卡，AI 照常在聊天里做。派送开的那一轮一开始就有卡，
 * 进行中实时更新状态、花费和登记进画布的成果（做好一个进一个），结束时写上用时、花费和全部成果。
 * 一个任务不止一轮（runs）：用户在箱子里接着说的、画布里让 AI 改的、AI 收尾时在 oasis-deliver 里写明是这个任务的，
 * 都算在这张卡上，花费累加，成果原地换新。箱子跟任务走、不跟 AI 走：群里几个 AI 做同一件事是同一张卡（ais）。
 */
export const TaskCard = z.object({
  /** 最近的一轮（看过程看的是它） */
  runId: z.uuid(),
  /** 这个任务的每一轮，先后顺序：第一次做、之后每次修改（没改过的任务卡没有） */
  runs: z.array(z.uuid()).optional(),
  /** 改过几次（包括正在改的这一次） */
  revision: z.number().int().positive().optional(),
  /** 这一轮正等着用户点确认卡 */
  asking: z.boolean().optional(),
  /** 最近一轮结束时 AI 在等用户回答（问卷、任务单）：还没做完，算进行中 */
  open: z.boolean().optional(),
  /** 正在做的这一轮是修改（画布里让 AI 改，或箱子外面说要改）：在「修改中」；箱子里接着说的不算 */
  fixing: z.boolean().optional(),
  /** 哪种派送（2026-12-04 以前的卡没有，按本地的显示） */
  via: Dispatch.optional(),
  /** 派送它的那条用户消息：群里一次派送叫了几个 AI，靠它找到同一张卡 */
  from: z.uuid().optional(),
  /** 做过它的 AI（key），按先后；只有一个时就是这条消息的作者，不记 */
  ais: z.array(z.string()).optional(),
  /**
   * 做它的那份会话：群里是开这个任务的那个 AI 那一行（2026-12-05 起群里每个 AI 一份会话；12-01 到 12-05 是群）；
   * 更早的私聊云端任务、群里的席位是挂在下面的那一行。私聊自己做的不记
   */
  seat: z.uuid().optional(),
  /** 主成果：files 里的一个路径，AI 收尾时自己写明的（oasis-deliver）；没写就没有 */
  main: z.string().optional(),
  /** 任务名：任务单的标题，没有就是用户要求的开头（以前的任务卡没有） */
  title: z.string().optional(),
  status: z.enum(['running', 'done', 'stopped', 'failed']),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  spentMicro: z.number().int().nonnegative(),
  files: z.array(TaskFile),
  /**
   * 在用户电脑上改了、新建了项目里的哪些文件（相对项目文件夹，最多 200 个）：代码这类不进画布，只在任务里
   * 列出来；能直接看的（文档、表格、图片、音视频、3D）同时登记进画布、在 files 里
   */
  changed: z.array(z.string()).max(200).optional(),
});
export type TaskCard = z.infer<typeof TaskCard>;

/**
 * 任务现在在哪一栏（用户 2026-12-04）：已完成里只有做完的；停下的、出错的、等用户回答的都还没完，在进行中；
 * 修改中是做完过、从箱子外面要求改的（画布里让 AI 改、聊天里说要改）。待开始的还没有卡
 */
export type TaskPhase = 'doing' | 'fixing' | 'done';
export const taskPhase = (card: Pick<TaskCard, 'status' | 'fixing' | 'open'>): TaskPhase =>
  card.status === 'running'
    ? card.fixing
      ? 'fixing'
      : 'doing'
    : card.status === 'done' && !card.open
      ? 'done'
      : 'doing';

/**
 * 画布上的一个任务：任务卡，加上做它的那份会话（conversationId，成果上记的也是这个 ID）和聊天在哪
 * （room：私聊或群的 ID）。群里的另带 group：哪个群、哪个 AI（只有群主的画布里有群里的任务）。
 */
export const TaskSummary = TaskCard.extend({
  conversationId: z.uuid(),
  room: z.uuid(),
  group: z.object({ id: z.uuid(), title: z.string(), key: z.string() }).optional(),
});
export type TaskSummary = z.infer<typeof TaskSummary>;
export const TaskList = z.object({ tasks: z.array(TaskSummary) });

/** 分工单里的一项：交给群里哪个 AI、做什么、等哪几项交了再开工，现在到哪了 */
export const AssignItem = z.object({
  id: z.string(),
  /** 交给哪个 AI（它的 key） */
  key: z.string(),
  task: z.string(),
  /** 等这几项（编号）交了才开工 */
  after: z.array(z.string()),
  /** waiting 还没开工；declined 它没接；failed、stopped 没做成；dropped 人撤掉了 */
  status: z.enum(['waiting', 'running', 'done', 'declined', 'failed', 'stopped', 'dropped']),
  /** 它做这一项的那一轮 */
  runId: z.uuid().nullable(),
  /** 没接、没做成的原因 */
  note: z.string().optional(),
  /** 没接、没做成这件事已经告诉过发分工单的 AI */
  told: z.boolean().optional(),
  /** 人改派过正在做的这一项：之前做过一部分的那个 AI（它交的文件在群文件里） */
  from: z.string().optional(),
  /** 人把这一项从任务里删掉了：工作台不再列它（分工单那条消息还在聊天里） */
  removed: z.boolean().optional(),
});
export type AssignItem = z.infer<typeof AssignItem>;
/**
 * 分工单：群里一个 AI 把一件事的几部分交给别的 AI（《群聊》§6）。存成群里的一条消息，进行中原地更新；
 * 都结束、轮到发单的 AI 收口时关上。
 */
export const AssignCard = z.object({
  /** 发这份分工单的那一轮 */
  runId: z.uuid(),
  title: z.string(),
  status: z.enum(['open', 'closed']),
  items: z.array(AssignItem),
  /** 发单的那一轮是谁的话引来的（用户 ID）：他们和群主能改这份单子 */
  callers: z.array(z.uuid()).optional(),
});
export type AssignCard = z.infer<typeof AssignCard>;

const MessageBase = {
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  /** 文字内容（AI 消息是它说过的话连起来） */
  content: z.string(),
  status: z.enum(['complete', 'streaming', 'failed']),
  error: z.string().nullable(),
  createdAt: z.iso.datetime(),
};

/** 私聊里的一条消息：文字（用户的话、AI 一轮里说的话和步骤）、任务卡、开新话题的分隔 */
export const MessageBody = z.discriminatedUnion('kind', [
  z.object({
    ...MessageBase,
    kind: z.literal('text'),
    data: z.object({
      /** 用户随消息发的文件（存在 canvas） */
      attachments: z.array(MessageAttachment).optional(),
      /** 「让 AI 改」：要改的画布成果 */
      artifacts: z.array(MessageArtifact).optional(),
      /** 属于哪一轮：用户的话开了这一轮或插话进这一轮；AI 的话是这一轮说的 */
      runId: z.uuid().optional(),
      /** 用户：这句是 AI 干活时说的，马上送进了它正在做的那一轮（它做完手上这一步就看到、先回这句） */
      interjection: z.boolean().optional(),
      /**
       * 用户：还排着，AI 手上这件做完接着单开一轮做它。带 interjection 的已经送给 AI 看过、回过了（新派的任务、
       * 另一个任务箱里的事、让它改成果）；不带的是没送进去（那一轮正在交接或收尾），显示在输入框上面
       */
      pending: z.boolean().optional(),
      /** 群里，用户：这句 @ 了谁 */
      mentions: z.array(Mention).optional(),
      /** 用户：用派送发的——这句话是一个任务，下面跟着它的任务箱 */
      dispatch: Dispatch.optional(),
      /**
       * 在哪个任务箱里（任务卡那条消息的 ID）。用户：这句是点开箱子在里面说的；AI：这一段是在箱子里做的
       * （派送开的轮、箱子里说话开的轮）。带着它的消息聊天里不单独显示，只在箱子里
       */
      box: z.uuid().optional(),
      /** 群里，用户：对全体说的话（@ 了全体，或派送时没点名），挑中先出来负责的那个 AI（它的 key） */
      lead: z.string().optional(),
      /** 群里，用户：这句引用的群文件 */
      refs: z.array(z.object({ path: z.string(), name: z.string() })).optional(),
      /** AI：这一轮的任务名（工作台的任务卡上用） */
      title: z.string().optional(),
      /**
       * AI：这一段是看到哪句插话后接着写的（那句用户消息的 ID）：它回的就是那句。那句在别的任务箱里（或在箱子外）
       * 时，网页在那句旁边也显示这段回答
       */
      replyTo: z.uuid().optional(),
      /** AI：按顺序说的话和做的步骤 */
      parts: z.array(MessagePart).optional(),
      /** AI：最新的待办 */
      todos: z.array(TodoItem).optional(),
      /** AI：用户停下了这一轮 */
      stopped: z.boolean().optional(),
      /** AI：这一轮结束时的花费（写在这一轮最后一段话上） */
      spentMicro: z.number().int().nonnegative().optional(),
      /** AI：不是任务的一轮交的成果（已登记进画布），写在这一轮最后一段话上；任务的成果在任务卡上 */
      files: z.array(TaskFile).optional(),
    }),
  }),
  z.object({ ...MessageBase, kind: z.literal('task'), data: TaskCard }),
  /** 群里的分工单 */
  z.object({ ...MessageBase, kind: z.literal('assign'), data: AssignCard }),
  /** 用户开了新话题：AI 从这里起不记得之前的事，之前的工作目录清空 */
  z.object({ ...MessageBase, kind: z.literal('topic'), data: z.object({}) }),
]);
export type MessageBody = z.infer<typeof MessageBody>;
export type MessageKind = MessageBody['kind'];

/** 消息列表，带上正在进行的一轮（前端据此显示停止按钮、刷新进度） */
export const MessageList = z.object({
  messages: z.array(MessageBody),
  turn: TurnState.nullable(),
});
export type MessageList = z.infer<typeof MessageList>;

export const SendMessageBody = z.object({
  content: z.string().trim().min(1).max(8000),
  /** 先传到 canvas 的文件 id */
  attachments: z.array(z.uuid()).max(MAX_ATTACHMENTS).default([]),
  /** 「让 AI 改」：画布里要改的成果 id（画布里批注后点「让 AI 改」时带上） */
  artifacts: z.array(z.uuid()).max(MAX_ATTACHMENTS).default([]),
  /** 派送：这句话是一个任务（本地派送、云端派送），聊天里出一个任务箱 */
  dispatch: Dispatch.optional(),
  /** 点开任务箱在里面说的：任务卡那条消息的 ID */
  box: z.uuid().optional(),
});

/** 发消息的结果：这次新增的消息（用户的话，开了新一轮时还有 AI 的消息）和正在进行的一轮 */
export const SendResult = z.object({
  messages: z.array(MessageBody),
  turn: TurnState.nullable(),
});
export type SendResult = z.infer<typeof SendResult>;

/** 删掉我的一句话的结果：删掉的消息（这句话；交给 AI 了的还有 AI 对它的回复） */
export const RemovedMessages = z.object({ removed: z.array(z.uuid()) });

/** 改了在哪干活和权限：改好的私聊；换了地方时还有一条新话题的分隔消息 */
export const SetupResult = z.object({
  conversation: ConversationBody,
  message: MessageBody.nullable(),
});
export type SetupResult = z.infer<typeof SetupResult>;

// ---- AI 回复里的卡片：AI 用代码块写，前端画成卡片；用户的回答是一条普通消息 ----

/** ```oasis-questions 代码块：要用户选的几道题（用户也可以自己写答案） */
export const QuestionsBlock = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().min(1).max(20),
        text: z.string().trim().min(1).max(200),
        options: z.array(z.string().trim().min(1).max(80)).min(2).max(5),
      }),
    )
    .min(1)
    .max(4),
});
export type QuestionsBlock = z.infer<typeof QuestionsBlock>;

/**
 * ```oasis-assign 代码块：群里的 AI 把一件事的几部分交给群里别的 AI。to 写对方的名字；
 * after 是要等的那几项的编号（没有就同时开工）
 */
export const AssignBlock = z.object({
  title: z.string().trim().max(100).default(''),
  items: z
    .array(
      z.object({
        id: z.coerce.string().trim().min(1).max(20),
        to: z.string().trim().min(1).max(50),
        task: z.string().trim().min(1).max(2000),
        after: z.array(z.coerce.string().trim().min(1).max(20)).max(8).default([]),
      }),
    )
    .min(1)
    .max(8),
});
export type AssignBlock = z.infer<typeof AssignBlock>;
/** ```oasis-decline 代码块：分工单里交给自己的那一项不接，写明原因 */
export const DeclineBlock = z.object({ reason: z.string().trim().max(500).default('') });

/** ```oasis-deliver 代码块：AI 收尾时写明这一轮是哪个任务、主成果是哪个文件（out/ 下的路径）；不显示在话里 */
export const DeliverBlock = z
  .object({
    /** 主成果：out/ 下的路径 */
    main: z.string().trim().min(1).max(500).optional(),
    /** 这一轮做的是哪个任务：接着做或修改的写原来的名字，新的事起的名字 */
    task: z.string().trim().min(1).max(100).optional(),
  })
  .refine((block) => block.main !== undefined || block.task !== undefined);

/** ```oasis-plan 代码块：大活开工前给用户看的任务单，用户确认后照着做 */
export const PlanBlock = z.object({
  title: z.string().trim().min(1).max(100),
  steps: z.array(z.string().trim().min(1).max(300)).min(1).max(20),
  estimate: z.string().trim().max(100).optional(),
});
export type PlanBlock = z.infer<typeof PlanBlock>;
