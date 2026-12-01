// 云端机器的记录：一段对话最多一台（service/machines.ts）。
import { and, eq, isNotNull, isNull, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { machines } from './schema.ts';

export type Machine = typeof machines.$inferSelect;
/** 正在跑的这一段：从什么时候起、冻结是哪一笔、记在哪一轮、花谁的钱 */
export type Running = Pick<
  Machine,
  'runningSince' | 'holdCallId' | 'runId' | 'payerId' | 'actorId'
>;

export function createMachinesRepo(pool: pg.Pool) {
  const db = drizzle(pool);
  return {
    async get(conversationId: string): Promise<Machine | undefined> {
      const [row] = await db
        .select()
        .from(machines)
        .where(eq(machines.conversationId, conversationId));
      return row;
    },
    async insert(row: Pick<Machine, 'conversationId' | 'size' | 'machineId'>) {
      await db.insert(machines).values(row);
    },
    /** 开始跑或歇下：歇下时 running 各项都是空的 */
    async setRunning(conversationId: string, running: Running) {
      await db
        .update(machines)
        .set({ ...running, lastUsedAt: new Date() })
        .where(eq(machines.conversationId, conversationId));
    },
    async touch(conversationId: string) {
      await db
        .update(machines)
        .set({ lastUsedAt: new Date() })
        .where(eq(machines.conversationId, conversationId));
    },
    async remove(conversationId: string) {
      await db.delete(machines).where(eq(machines.conversationId, conversationId));
    },
    /** 记着在跑的（服务重启后要让它们歇下、结算） */
    listRunning: (): Promise<Machine[]> =>
      db.select().from(machines).where(isNotNull(machines.runningSince)),
    /** 歇着、before 之后没用过的（留够了时间，删掉） */
    listStale: (before: Date): Promise<Machine[]> =>
      db
        .select()
        .from(machines)
        .where(and(isNull(machines.runningSince), lt(machines.lastUsedAt, before))),
  };
}

export type MachinesRepo = ReturnType<typeof createMachinesRepo>;
