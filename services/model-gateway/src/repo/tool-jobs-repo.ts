// 长任务的提交、文件持久化、结算与清理共用同一行；租约防止多个进程重复处理。
import { and, eq, gte, isNull, lt, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { toolConversationDeletions, toolJobs, toolRunControls } from './schema.ts';
export type ToolJob = typeof toolJobs.$inferSelect;
export class ToolAdmissionError extends Error {}
/** 调用方里和长任务有关的部分（存在 tool_jobs.call.caller 里） */
interface JobCaller {
  runId?: string;
  payerId: string;
  conversationId?: string;
  /** 它的运行 Key 是什么时候发的（ISO 时间）；没有的（早先存下的、不带运行的）算在一切删除之前 */
  issuedAt?: string;
}
/** 围栏只看调用方的这两样 */
type Fenceable = Pick<JobCaller, 'conversationId' | 'issuedAt'>;
export interface ToolJobsRepo {
  /**
   * 删对话、清空对话：到此刻为止这个对话的工具结果都不要了——在途的请求取消，已有结果标记待清理，
   * 并立起围栏（记下此刻）。可以重复调用，围栏挪到最新的这一刻。
   */
  markConversationDeleted(conversationId: string): Promise<void>;
  /**
   * 这个调用方在围栏后面吗：它的对话删过（或清空过），而它的 Key 是在那之前发的——那时还在跑的一轮迟到的
   * 提交、那时存下的结果。清空之后对话还在，之后新开的一轮（Key 是之后发的）不拦。
   */
  fenced(caller: Fenceable): Promise<boolean>;
  deletedResults(limit: number): Promise<ToolJob[]>;
  cancelRun(runId: string, payerId: string, conversationId?: string): Promise<void>;
  mergeCall(id: string, patch: Record<string, unknown>): Promise<void>;
  insert(
    job: Pick<ToolJob, 'id' | 'tool' | 'providerJobId' | 'call' | 'requestKey' | 'requestHash'>,
  ): Promise<boolean>;
  byRequest(key: string): Promise<ToolJob | undefined>;
  requestCancel(id: string): Promise<void>;
  forRun(runId: string): Promise<ToolJob[]>;
  get(id: string): Promise<ToolJob | undefined>;
  update(
    id: string,
    patch: Partial<
      Pick<ToolJob, 'providerJobId' | 'phase' | 'result' | 'cost' | 'expiresAt' | 'error'>
    >,
  ): Promise<void>;
  claim(id: string, token: string, until: Date): Promise<boolean>;
  unlock(id: string, token: string): Promise<void>;
  pending(limit: number): Promise<ToolJob[]>;
  expired(now: Date, limit: number): Promise<ToolJob[]>;
  finish(id: string, status: 'completed' | 'failed', error?: string): Promise<boolean>;
}
const conversationLock = (conversationId: string) =>
  sql`select pg_advisory_xact_lock(hashtextextended(${`conversation:${conversationId}`},0))`;
export function createToolJobsRepo(pool: pg.Pool): ToolJobsRepo {
  const db = drizzle(pool);
  /** 围栏立在这个调用方的 Key 发出之后（含同一刻）的那一行 */
  const fenceOf = (executor: Pick<typeof db, 'select'>, caller: Fenceable) =>
    executor
      .select()
      .from(toolConversationDeletions)
      .where(
        and(
          eq(toolConversationDeletions.conversationId, caller.conversationId ?? ''),
          caller.issuedAt
            ? gte(toolConversationDeletions.deletedAt, new Date(caller.issuedAt))
            : undefined,
        ),
      );
  return {
    async fenced(caller) {
      if (!caller.conversationId) return false;
      return (await fenceOf(db, caller)).length > 0;
    },
    async markConversationDeleted(conversationId) {
      await db.transaction(async (tx) => {
        await tx.execute(conversationLock(conversationId));
        await tx
          .insert(toolConversationDeletions)
          .values({ conversationId })
          .onConflictDoUpdate({
            target: toolConversationDeletions.conversationId,
            set: { deletedAt: sql`now()` },
          });
        await tx
          .update(toolJobs)
          .set({
            call: sql`${toolJobs.call} || '{"deleted":true,"filesCleaned":false}'::jsonb || case when ${toolJobs.status} = 'pending' then '{"cancelRequested":true}'::jsonb else '{}'::jsonb end`,
          })
          .where(sql`${toolJobs.call}->'caller'->>'conversationId' = ${conversationId}`);
      });
    },
    deletedResults: (limit) =>
      db
        .select()
        .from(toolJobs)
        .where(
          and(
            sql`${toolJobs.call}->>'deleted' = 'true'`,
            or(
              sql`coalesce(${toolJobs.call}->>'filesCleaned','false') <> 'true'`,
              and(sql`${toolJobs.status} <> 'pending'`, sql`${toolJobs.phase} <> 'expired'`),
            ),
          ),
        )
        .limit(limit),
    async insert(job) {
      return db.transaction(async (tx) => {
        const caller = job.call.caller as JobCaller;
        if (caller.conversationId) {
          await tx.execute(conversationLock(caller.conversationId));
          if ((await fenceOf(tx, caller)).length)
            throw new Error('Conversation deletion fences new tool admission');
        }
        if (job.tool === '3d.render') {
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended('oasis-render-admission',0))`,
          );
          const [active] = await tx
            .select()
            .from(toolJobs)
            .where(and(eq(toolJobs.tool, '3d.render'), eq(toolJobs.status, 'pending')))
            .limit(1);
          if (active) {
            if (job.requestKey && active.requestKey === job.requestKey) return false;
            throw new ToolAdmissionError('GPU profile busy or awaiting cost reconciliation');
          }
        }
        if (caller.runId) {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${caller.runId},0))`);
          await tx
            .insert(toolRunControls)
            .values({
              runId: caller.runId,
              payerId: caller.payerId,
              conversationId: caller.conversationId ?? null,
            })
            .onConflictDoNothing();
          const [control] = await tx
            .select()
            .from(toolRunControls)
            .where(eq(toolRunControls.runId, caller.runId));
          if (control?.cancelledAt) throw new Error('Run cancellation fences new tool admission');
          if (
            control?.payerId !== caller.payerId ||
            (control.conversationId && control.conversationId !== caller.conversationId)
          )
            throw new Error('Run owner mismatch');
        }
        return (
          (
            await tx
              .insert(toolJobs)
              .values({
                ...job,
                status: 'pending',
                phase:
                  job.tool === '3d.render'
                    ? 'uploading'
                    : job.providerJobId
                      ? 'pending'
                      : 'submitting',
              })
              .onConflictDoNothing()
              .returning({ id: toolJobs.id })
          ).length > 0
        );
      });
    },
    async cancelRun(runId, payerId, conversationId) {
      await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${runId},0))`);
        await tx
          .insert(toolRunControls)
          .values({
            runId,
            payerId,
            conversationId: conversationId ?? null,
            cancelledAt: new Date(),
          })
          .onConflictDoNothing();
        const [control] = await tx
          .select()
          .from(toolRunControls)
          .where(eq(toolRunControls.runId, runId));
        if (
          control?.payerId !== payerId ||
          (control.conversationId && conversationId && control.conversationId !== conversationId)
        )
          throw new Error('Run owner mismatch');
        await tx
          .update(toolRunControls)
          .set({ cancelledAt: new Date() })
          .where(eq(toolRunControls.runId, runId));
        await tx
          .update(toolJobs)
          .set({
            call: sql`${toolJobs.call} || '{"cancelRequested":true}'::jsonb`,
            phase: 'cancel_requested',
          })
          .where(
            and(
              eq(toolJobs.status, 'pending'),
              sql`${toolJobs.call}->'caller'->>'runId' = ${runId}`,
            ),
          );
      });
    },
    async mergeCall(id, patch) {
      await db
        .update(toolJobs)
        .set({ call: sql`${toolJobs.call} || ${JSON.stringify(patch)}::jsonb` })
        .where(eq(toolJobs.id, id));
    },
    async byRequest(key) {
      const [row] = await db.select().from(toolJobs).where(eq(toolJobs.requestKey, key));
      return row;
    },
    async requestCancel(id) {
      await db
        .update(toolJobs)
        .set({
          call: sql`${toolJobs.call} || '{"cancelRequested":true}'::jsonb`,
          phase: 'cancel_requested',
        })
        .where(and(eq(toolJobs.id, id), eq(toolJobs.status, 'pending')));
    },
    forRun: (runId) =>
      db
        .select()
        .from(toolJobs)
        .where(
          and(eq(toolJobs.status, 'pending'), sql`${toolJobs.call}->'caller'->>'runId' = ${runId}`),
        ),
    async get(id) {
      const [row] = await db.select().from(toolJobs).where(eq(toolJobs.id, id));
      return row;
    },
    async update(id, patch) {
      await db.update(toolJobs).set(patch).where(eq(toolJobs.id, id));
    },
    async claim(id, token, until) {
      return (
        (
          await db
            .update(toolJobs)
            .set({ leaseToken: token, leaseUntil: until })
            .where(
              and(
                eq(toolJobs.id, id),
                or(
                  eq(toolJobs.leaseToken, token),
                  isNull(toolJobs.leaseUntil),
                  lt(toolJobs.leaseUntil, new Date()),
                ),
              ),
            )
            .returning({ id: toolJobs.id })
        ).length > 0
      );
    },
    async unlock(id, token) {
      await db
        .update(toolJobs)
        .set({ leaseToken: null, leaseUntil: null })
        .where(and(eq(toolJobs.id, id), eq(toolJobs.leaseToken, token)));
    },
    pending: (limit) =>
      db
        .select()
        .from(toolJobs)
        .where(
          and(
            sql`coalesce((${toolJobs.call}->>'nextCheckAt')::bigint,0) <= ${Date.now()}`,
            or(
              eq(toolJobs.status, 'pending'),
              and(eq(toolJobs.status, 'completed'), isNull(toolJobs.result)),
            ),
            or(
              eq(toolJobs.phase, 'pending'),
              eq(toolJobs.phase, 'stored'),
              eq(toolJobs.phase, 'cancel_requested'),
              eq(toolJobs.phase, 'uploading'),
              eq(toolJobs.phase, 'awaiting_cost'),
              and(eq(toolJobs.phase, 'uncertain'), eq(toolJobs.tool, '3d.render')),
              and(
                eq(toolJobs.phase, 'submitting'),
                lt(toolJobs.createdAt, new Date(Date.now() - 120_000)),
              ),
            ),
          ),
        )
        .limit(limit),
    expired: (now, limit) =>
      db
        .select()
        .from(toolJobs)
        .where(and(lt(toolJobs.expiresAt, now), eq(toolJobs.phase, 'completed')))
        .limit(limit),
    async finish(id, status, error) {
      return (
        (
          await db
            .update(toolJobs)
            .set({ status, phase: status, error: error ?? null, finishedAt: new Date() })
            .where(eq(toolJobs.id, id))
            .returning({ id: toolJobs.id })
        ).length > 0
      );
    },
  };
}
