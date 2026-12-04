import type { StartRunBody } from '@oasis/contracts/harness';
import { and, asc, desc, eq, gt, inArray, notInArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { runEvents, runs, sessionVersions } from './schema.ts';

export type Run = typeof runs.$inferSelect;
export type RunEvent = typeof runEvents.$inferSelect;
/** 和运行行在同一事务里存下的启动请求：重启接管时按它原样再起 */
export interface DurableRunRequest {
  body: StartRunBody & Required<Pick<StartRunBody, 'materials'>>;
}
type NewRun = Pick<
  typeof runs.$inferInsert,
  | 'id'
  | 'payerId'
  | 'actorId'
  | 'conversationId'
  | 'model'
  | 'prompt'
  | 'sessionId'
  | 'placeId'
  | 'continueFrom'
  | 'workplace'
  | 'cloud'
>;
type RunPatch = Partial<
  Pick<Run, 'status' | 'error' | 'containerId' | 'runKeyId' | 'startedAt' | 'outputs' | 'summary'>
>;
export type RunOutcome = Pick<Run, 'status' | 'error' | 'outputs' | 'summary'> & {
  finishedAt: Date;
  changes?: Run['changes'];
};

const UNFINISHED = ['queued', 'starting', 'running'] as const;
/** 一份会话留几版会话记录：能连着撤回最近的几轮（留 n 版能连着撤 n - 1 轮） */
export const VERSIONS_KEPT = 4;

export interface RunsRepo {
  /** 插入一条新运行；ID 已存在时不插入，返回 false（调用方自带 ID 时用于幂等） */
  insert(run: NewRun, request?: DurableRunRequest): Promise<boolean>;
  request(runId: string): Promise<unknown>;
  control(runId: string): Promise<'stop' | 'cancel' | undefined>;
  suspension?(
    runId: string,
  ): Promise<{ endedAt: string; cores: number; keyId?: string | null } | undefined>;
  hasRootPrompt(runId: string): Promise<boolean>;
  get(id: string): Promise<Run | undefined>;
  update(id: string, patch: RunPatch): Promise<void>;
  /** 写下结局 */
  finish(id: string, outcome: RunOutcome): Promise<void>;
  listUnfinished(): Promise<Run[]>;
  appendEvents(runId: string, events: Pick<RunEvent, 'seq' | 'kind' | 'data'>[]): Promise<void>;
  listEvents(runId: string, afterSeq: number, limit: number): Promise<RunEvent[]>;
  nextSequence(runId: string): Promise<number>;
  /** 属于这个对话的全部运行（删对话、开新话题时清理） */
  listByConversation(conversationId: string): Promise<Run[]>;
  listBySession(sessionId: string): Promise<Run[]>;
  /** 在这个共用的工作目录（群）里做的运行 */
  listByPlace(placeId: string): Promise<Run[]>;
  /** 删掉这些运行（运行事件、存的会话记录级联删除） */
  removeMany(ids: string[]): Promise<void>;
  /** 存下这一轮结束时的会话记录；这份会话只留最近 {@link VERSIONS_KEPT} 版 */
  saveVersion(run: Pick<Run, 'id' | 'sessionId'>, archive: Buffer): Promise<void>;
  /** 这一轮结束时的会话记录：有没有存、要不要在下一轮起 dsh 前放回去 */
  version(runId: string): Promise<{ archive: Buffer; restore: boolean } | undefined>;
  hasVersion(runId: string): Promise<boolean>;
  /** 下一轮起 dsh 前要不要先把这一版放回去 */
  setRestore(runId: string, restore: boolean): Promise<void>;
}

export function createRunsRepo(pool: pg.Pool): RunsRepo {
  const db = drizzle(pool);
  return {
    async insert(run, request) {
      return db.transaction(async (tx) => {
        const rows = await tx
          .insert(runs)
          .values({ ...run, status: 'queued' })
          .onConflictDoNothing()
          .returning({ id: runs.id });
        if (rows.length && request)
          await tx.insert(runEvents).values({
            runId: run.id,
            seq: 0,
            kind: 'status',
            data: { status: 'admitted', request },
          });
        return rows.length > 0;
      });
    },
    async request(runId) {
      const [event] = await db
        .select()
        .from(runEvents)
        .where(and(eq(runEvents.runId, runId), eq(runEvents.seq, 0)));
      return event?.data.request;
    },
    async control(runId) {
      const [event] = await db
        .select()
        .from(runEvents)
        .where(
          and(eq(runEvents.runId, runId), sql`${runEvents.data}->>'status' = 'control_requested'`),
        )
        .orderBy(desc(runEvents.seq))
        .limit(1);
      return event?.data.how === 'stop'
        ? 'stop'
        : event?.data.how === 'cancel'
          ? 'cancel'
          : undefined;
    },
    async suspension(runId) {
      const [event] = await db
        .select()
        .from(runEvents)
        .where(and(eq(runEvents.runId, runId), sql`${runEvents.data}->>'status' = 'suspended'`))
        .orderBy(desc(runEvents.seq))
        .limit(1);
      const endedAt = event?.data.endedAt;
      const cores = event?.data.cores;
      return typeof endedAt === 'string' &&
        Number.isFinite(Date.parse(endedAt)) &&
        typeof cores === 'number' &&
        cores > 0
        ? { endedAt, cores, keyId: typeof event?.data.keyId === 'string' ? event.data.keyId : null }
        : undefined;
    },
    async hasRootPrompt(runId) {
      const rows = await db
        .select({ seq: runEvents.seq })
        .from(runEvents)
        .where(
          and(
            eq(runEvents.runId, runId),
            eq(runEvents.kind, 'user_message'),
            sql`${runEvents.data}->>'parentSessionId' is null`,
          ),
        )
        .limit(1);
      return rows.length > 0;
    },
    async get(id) {
      const [row] = await db.select().from(runs).where(eq(runs.id, id));
      return row;
    },
    async update(id, patch) {
      await db.update(runs).set(patch).where(eq(runs.id, id));
    },
    async finish(id, outcome) {
      await db.update(runs).set(outcome).where(eq(runs.id, id));
    },
    listUnfinished: () =>
      db
        .select()
        .from(runs)
        .where(inArray(runs.status, [...UNFINISHED])),
    async appendEvents(runId, events) {
      if (events.length === 0) return;
      await db
        .insert(runEvents)
        .values(events.map((e) => ({ ...e, runId })))
        .onConflictDoNothing();
    },
    listEvents: (runId, afterSeq, limit) =>
      db
        .select()
        .from(runEvents)
        .where(and(eq(runEvents.runId, runId), gt(runEvents.seq, afterSeq)))
        .orderBy(asc(runEvents.seq))
        .limit(limit),
    async nextSequence(runId) {
      const [row] = await db
        .select({ next: sql<number>`coalesce(max(${runEvents.seq}), -1) + 1` })
        .from(runEvents)
        .where(eq(runEvents.runId, runId));
      return Number(row?.next ?? 0);
    },
    listByConversation: (conversationId) =>
      db.select().from(runs).where(eq(runs.conversationId, conversationId)),
    listBySession: (sessionId) => db.select().from(runs).where(eq(runs.sessionId, sessionId)),
    listByPlace: (placeId) => db.select().from(runs).where(eq(runs.placeId, placeId)),
    async removeMany(ids) {
      if (ids.length) await db.delete(runs).where(inArray(runs.id, ids));
    },
    async saveVersion(run, archive) {
      const sessionId = run.sessionId ?? run.id;
      await db.transaction(async (tx) => {
        await tx
          .insert(sessionVersions)
          .values({ runId: run.id, sessionId, archive })
          .onConflictDoUpdate({ target: sessionVersions.runId, set: { archive } });
        const kept = tx
          .select({ runId: sessionVersions.runId })
          .from(sessionVersions)
          .where(eq(sessionVersions.sessionId, sessionId))
          .orderBy(desc(sessionVersions.createdAt))
          .limit(VERSIONS_KEPT);
        await tx
          .delete(sessionVersions)
          .where(
            and(eq(sessionVersions.sessionId, sessionId), notInArray(sessionVersions.runId, kept)),
          );
      });
    },
    async version(runId) {
      const [row] = await db
        .select({ archive: sessionVersions.archive, restore: sessionVersions.restore })
        .from(sessionVersions)
        .where(eq(sessionVersions.runId, runId));
      return row;
    },
    async hasVersion(runId) {
      const rows = await db
        .select({ runId: sessionVersions.runId })
        .from(sessionVersions)
        .where(eq(sessionVersions.runId, runId));
      return rows.length > 0;
    },
    async setRestore(runId, restore) {
      await db.update(sessionVersions).set({ restore }).where(eq(sessionVersions.runId, runId));
    },
  };
}
