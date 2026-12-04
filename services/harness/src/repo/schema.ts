// 与 migrations/ 里的表一一对应（表结构以 SQL 迁移为准）。
import type { RunEventKind, RunOutputFile, RunStatus, Workplace } from '@oasis/contracts/harness';
import type { MachineSize } from '@oasis/contracts/machine';
import {
  boolean,
  customType,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

const at = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const runs = pgTable('runs', {
  id: uuid('id').primaryKey(),
  /** 花哪个账户的钱：个人的账户号是用户 ID，群的金库是群的 ID */
  payerId: uuid('payer_id').notNull(),
  /** 这一轮替谁做的（他的电脑、他名下的文件）；空就是付钱的那个人自己 */
  actorId: uuid('actor_id'),
  conversationId: uuid('conversation_id').notNull(),
  model: text('model').notNull(),
  prompt: text('prompt').notNull(),
  status: text('status').$type<RunStatus>().notNull(),
  error: text('error'),
  containerId: text('container_id'),
  runKeyId: uuid('run_key_id'),
  outputs: jsonb('outputs').$type<RunOutputFile[]>().notNull().default([]),
  /** 在用户电脑上：这一轮里项目中改了、新建了的文件（相对项目文件夹） */
  changes: jsonb('changes').$type<RunOutputFile[]>().notNull().default([]),
  summary: text('summary'),
  sessionId: text('session_id'),
  /** 几份会话共用的工作目录（群的 ID）；空是这份会话自己一个 */
  placeId: uuid('place_id'),
  continueFrom: uuid('continue_from'),
  /** 在用户的哪台电脑、哪个项目文件夹里跑；空是云端沙箱 */
  workplace: jsonb('workplace').$type<Extract<Workplace, { kind: 'device' }>>(),
  /** 用户打开「云端派送」发的事：这一轮可以租云端机器 */
  cloud: boolean('cloud').notNull().default(false),
  createdAt: at('created_at').notNull().defaultNow(),
  startedAt: at('started_at'),
  finishedAt: at('finished_at'),
});

export const runEvents = pgTable(
  'run_events',
  {
    runId: uuid('run_id').notNull(),
    seq: integer('seq').notNull(),
    kind: text('kind').$type<RunEventKind>().notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.seq] })],
);

/** 一轮结束时的 dsh 会话记录（tar 包，不含附件）；一份会话只留最近几版 */
export const sessionVersions = pgTable('session_versions', {
  runId: uuid('run_id').primaryKey(),
  sessionId: text('session_id').notNull(),
  archive: bytea('archive').notNull(),
  /** 撤回了后面那一轮：下一轮新起 dsh 之前先把这一版放回去 */
  restore: boolean('restore').notNull().default(false),
  createdAt: at('created_at').notNull().defaultNow(),
});

/** 云端机器：一段对话最多一台（service/machines.ts） */
export const machines = pgTable('machines', {
  conversationId: uuid('conversation_id').primaryKey(),
  size: text('size').$type<MachineSize>().notNull(),
  /** 执行器给的号（E2B 的沙箱号、Docker 的容器号） */
  machineId: text('machine_id').notNull(),
  /** 正在跑的这一段从什么时候起；歇着是空的 */
  runningSince: at('running_since'),
  /** 这一段的算力冻结（歇下时按时长结算）；不计费时是空的 */
  holdCallId: uuid('hold_call_id'),
  /** 这一段记在哪一轮、花谁的钱 */
  runId: uuid('run_id'),
  payerId: uuid('payer_id'),
  actorId: uuid('actor_id'),
  lastUsedAt: at('last_used_at').notNull().defaultNow(),
  createdAt: at('created_at').notNull().defaultNow(),
});
