import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createServiceClient } from '@oasis/service-kit';
import Fastify from 'fastify';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCallsRepo, type Call, type CallsRepo } from '../src/repo/calls-repo.ts';
import { createComputeService } from '../src/service/compute-service.ts';
import { createMeter } from '../src/service/metering.ts';

const PAYER = '7d0c2f1e-1b2a-4c3d-8e4f-5a6b7c8d9e0f';
const RUN = '3c3c3c3c-3c3c-4c3c-8c3c-3c3c3c3c3c3c';
const HOLD = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

const billingCalls: { path: string; body: Record<string, unknown> }[] = [];
const billing = Fastify();
billing.post('/internal/holds', async (request, reply) => {
  billingCalls.push({ path: 'hold', body: request.body as Record<string, unknown> });
  return reply.code(201).send({ holdId: HOLD, heldMicro: 1 });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('真实 PostgreSQL 算力接管', () => {
  const schema = 'compute_test_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({
    connectionString: process.env.TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
  });
  beforeAll(async () => {
    await pool.query(`create schema ${schema}`);
    const directory = new URL('../migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = await readFile(new URL(file, directory), 'utf8');
      await pool.query(sql.split('-- migrate:up')[1]!.split('-- migrate:down')[0]!);
    }
  });
  afterAll(async () => {
    await pool.query(`drop schema if exists ${schema} cascade`);
    await pool.end();
  });
  it('只结算同一付费人的原运行沙箱窗口，保留浏览器检查与其他付费人，重复接管不重复结算；这一轮的花费按运行汇总', async () => {
    const actual = createCallsRepo(pool);
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    for (const [index, id] of ids.entries()) {
      await actual.start({
        id,
        kind: 'compute',
        model: index === 2 ? 'application-check' : 'sandbox',
        payerId: index === 3 ? randomUUID() : PAYER,
        runId: RUN,
        holdId: randomUUID(),
      });
      await pool.query('update calls set created_at=$2 where id=$1', [
        id,
        new Date(Date.parse('2026-11-03T00:00:00Z') + index * 30000),
      ]);
    }
    const compute = createComputeService({
      repo: actual,
      pricePerCoreHourMicro: 3600000,
      machine: { perCoreHourMicro: 0, perGibHourMicro: 0 },
      meter: createMeter({
        billing: createServiceClient('billing', billingUrl),
        repo: actual,
        logger: pino({ level: 'silent' }),
      }),
    });
    const cutoff = { payerId: PAYER, cores: 2, endedAt: '2026-11-03T00:00:45Z' };
    await compute.recover(RUN, cutoff);
    expect((await actual.get(ids[0]!))?.chargedMicro).toBe(60000);
    expect((await actual.get(ids[1]!))?.chargedMicro).toBe(30000);
    expect((await actual.get(ids[2]!))?.status).toBe('running');
    expect((await actual.get(ids[3]!))?.status).toBe('running');
    await compute.recover(RUN, cutoff);
    expect(billingCalls.filter((c) => c.path === 'settle')).toHaveLength(2);
    expect(await actual.runSpend(RUN, PAYER)).toEqual({ spentMicro: 90000, tools: [] });
    expect(await actual.runSpend(randomUUID(), PAYER)).toEqual({ spentMicro: 0, tools: [] });
    // 这一轮用过的工具（同一个工具多次只列一次）
    for (const tool of ['image.generate', 'image.generate', 'web.search'])
      await actual.start({
        id: randomUUID(),
        kind: 'tool',
        model: 'm',
        tool,
        payerId: PAYER,
        runId: RUN,
        holdId: randomUUID(),
      });
    expect((await actual.runSpend(RUN, PAYER)).tools.sort()).toEqual([
      'image.generate',
      'web.search',
    ]);
    // 同时在做的生成：还没做完的按工具数；别的付费人、开始得早于 since 的不算
    const generations = ['image.generate', 'video.generate'];
    const minuteAgo = new Date(Date.now() - 60_000);
    expect(await actual.runningTools(PAYER, generations, minuteAgo)).toEqual(
      new Map([['image.generate', 2]]),
    );
    expect((await actual.runningTools(randomUUID(), generations, minuteAgo)).size).toBe(0);
    expect(
      (await actual.runningTools(PAYER, generations, new Date(Date.now() + 60_000))).size,
    ).toBe(0);
  });
});
billing.post('/internal/holds/:id/settle', async (request) => {
  billingCalls.push({ path: 'settle', body: request.body as Record<string, unknown> });
  return { chargedMicro: (request.body as { costMicro: number }).costMicro };
});

/** 内存里的调用记录 */
const rows = new Map<string, Call>();
const charged = () => [...rows.values()].filter((row) => row.chargedMicro !== null);
const repo: CallsRepo = {
  async start(call) {
    rows.set(call.id, {
      ...call,
      runId: call.runId ?? null,
      conversationId: call.conversationId ?? null,
      tool: call.tool ?? null,
      requestId: call.requestId ?? null,
      holdId: call.holdId ?? null,
      status: 'running',
      promptTokens: null,
      completionTokens: null,
      cachedTokens: null,
      cacheWriteTokens: null,
      provider: null,
      inputChars: null,
      upstreamCostMicro: null,
      chargedMicro: null,
      costSource: null,
      error: null,
      refused: false,
      createdAt: new Date(),
      finishedAt: null,
    });
  },
  get: async (id) => rows.get(id),
  async finish(id, outcome) {
    const row = rows.get(id)!;
    rows.set(id, { ...row, ...outcome, status: outcome.status ?? row.status } as Call);
  },
  runSpend: async (runId) => {
    const mine = charged().filter((row) => row.runId === runId);
    return {
      spentMicro: mine.reduce((sum, row) => sum + (row.chargedMicro ?? 0), 0),
      tools: [...new Set(mine.flatMap((row) => (row.tool ? [row.tool] : [])))],
    };
  },
  usage: async () => [],
  computeForRun: async (runId, payerId) =>
    [...rows.values()].filter(
      (r) =>
        r.runId === runId && r.payerId === payerId && r.kind === 'compute' && r.model === 'sandbox',
    ),
  refusedModels: async () => [],
  staleRunning: async () => [],
  typicalUsage: async () => ({ tools: new Map() }),
  measured: async () => new Map(),
  runningTools: async () => new Map(),
  promptShortfalls: async () => [],
};

let billingUrl = '';
const build = (pricePerCoreHourMicro: number) =>
  createComputeService({
    meter: createMeter({
      billing: createServiceClient('billing', billingUrl),
      repo,
      logger: pino({ level: 'silent' }),
    }),
    repo,
    pricePerCoreHourMicro,
    machine: { perCoreHourMicro: 50_400, perGibHourMicro: 16_200 },
  });
const run = { runId: RUN, payerId: PAYER, requestId: 'r' };

beforeAll(async () => {
  billingUrl = await billing.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(() => billing.close());
beforeEach(() => {
  billingCalls.length = 0;
  rows.clear();
});

describe('算力计费', () => {
  it('按最长运行时间冻结（留够时间），按实际时长 × 核数 × 单价结算，记在这一轮上；只结算一次', async () => {
    const compute = build(15_000);
    const { callId } = await compute.hold({ ...run, cores: 2, maxMs: 30 * 60_000 });
    // 2 核 × 0.5 小时 × $0.015
    expect(billingCalls[0]?.body).toMatchObject({ amountMicro: 15_000, ttlMs: 40 * 60_000 });

    await compute.settle(callId!, { cores: 2, elapsedMs: 6 * 60_000 });
    expect(billingCalls[1]).toMatchObject({ path: 'settle', body: { costMicro: 3_000 } });
    expect(rows.get(callId!)).toMatchObject({ kind: 'compute', runId: RUN, chargedMicro: 3_000 });
    expect((await repo.runSpend(RUN, PAYER)).spentMicro).toBe(3_000);

    await compute.settle(callId!, { cores: 2, elapsedMs: 6 * 60_000 });
    expect(billingCalls).toHaveLength(2);
  });

  it('接管按相邻冻结窗口截断计量，避免失败结算的旧窗口与新窗口重复收费', async () => {
    const compute = build(3600000);
    const first = (await compute.hold({ ...run, cores: 2, maxMs: 60000 })).callId!;
    const second = (await compute.hold({ ...run, cores: 2, maxMs: 60000 })).callId!;
    const start = new Date('2026-11-03T00:00:00Z');
    rows.get(first)!.createdAt = start;
    rows.get(second)!.createdAt = new Date(start.getTime() + 30000);
    await compute.recover(RUN, {
      payerId: PAYER,
      cores: 2,
      endedAt: new Date(start.getTime() + 45000).toISOString(),
    });
    expect(billingCalls.filter((c) => c.path === 'settle').map((c) => c.body.costMicro)).toEqual([
      60000, 30000,
    ]);
    await compute.recover(RUN, {
      payerId: PAYER,
      cores: 2,
      endedAt: new Date(start.getTime() + 45000).toISOString(),
    });
    expect(billingCalls.filter((c) => c.path === 'settle')).toHaveLength(2);
    expect(charged()).toHaveLength(2);
  });

  it('单价为 0：不冻结，也不用结算', async () => {
    expect(await build(0).hold({ ...run, cores: 2, maxMs: 60_000 })).toEqual({
      callId: null,
      heldMicro: 0,
    });
    expect(billingCalls).toHaveLength(0);
  });
  it('云端机器按核数和内存照 E2B 的价收：大档（8 核 8 GB）半小时；沙箱照旧只按核数', async () => {
    const compute = build(15_000);
    const machine = { ...run, cores: 8, memoryMb: 8192, purpose: 'machine' as const };
    const { callId } = await compute.hold({ ...machine, maxMs: 3600_000 });
    expect(rows.get(callId!)?.model).toBe('machine');
    // 8 × $0.0504 + 8 × $0.0162 = $0.5328 一小时
    expect(billingCalls[0]?.body).toMatchObject({ amountMicro: 532_800 });
    await compute.settle(callId!, { cores: 8, memoryMb: 8192, elapsedMs: 30 * 60_000 });
    expect(rows.get(callId!)).toMatchObject({ chargedMicro: 266_400 });
    // 机器的价不影响沙箱：2 核一小时还是 $0.03
    const sandbox = await compute.hold({ ...run, requestId: 's', cores: 2, maxMs: 3600_000 });
    expect(billingCalls.at(-1)?.body).toMatchObject({ amountMicro: 30_000 });
    await compute.settle(sandbox.callId!, { cores: 2, elapsedMs: 3600_000 });
    expect(rows.get(sandbox.callId!)).toMatchObject({ chargedMicro: 30_000 });
  });

  it('一轮的沙箱与检查用浏览器的调用类型分开标识', async () => {
    const compute = build(15_000);
    const sandbox = await compute.hold({ ...run, requestId: 'run', cores: 2, maxMs: 60_000 });
    expect(rows.get(sandbox.callId!)?.model).toBe('sandbox');
    const check = await compute.hold({
      ...run,
      requestId: 'check',
      cores: 2,
      maxMs: 60_000,
      purpose: 'application-check',
    });
    expect(rows.get(check.callId!)?.model).toBe('application-check');
  });
});
