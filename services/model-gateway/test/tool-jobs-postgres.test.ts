import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import pg from 'pg';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { createRunKeysRepo } from '../src/repo/run-keys-repo.ts';
import { createToolJobsRepo } from '../src/repo/tool-jobs-repo.ts';
import { createObjectStore } from '@oasis/service-kit';
import { createToolService } from '../src/service/tool-service.ts';
import { pino } from 'pino';

describe.skipIf(!process.env.TEST_DATABASE_URL)('真实 PostgreSQL：工具取消准入、确认卡', () => {
  const schema = 'render_test_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({
    connectionString: process.env.TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
  });
  const repo = createToolJobsRepo(pool),
    runId = randomUUID(),
    payerId = randomUUID();
  const migrations: { file: string; up: string; down: string }[] = [];
  /** 这个迁移和它之后的迁移倒着回滚、再按顺序重新执行：验证能回滚，又不丢后来的迁移加的东西 */
  async function rollBackAndReapply(file: string) {
    const later = migrations.filter((m) => m.file >= file);
    for (const m of [...later].reverse()) await pool.query(m.down);
    for (const m of later) await pool.query(m.up);
  }
  beforeAll(async () => {
    await pool.query(`create schema ${schema}`);
    const root = new URL('../migrations/', import.meta.url);
    for (const file of (await readdir(root)).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = await readFile(new URL(file, root), 'utf8');
      const up = sql.split('-- migrate:up')[1]!.split('-- migrate:down')[0]!;
      migrations.push({ file, up, down: sql.split('-- migrate:down')[1]! });
      await pool.query(up);
    }
  });
  afterAll(async () => {
    await pool.query(`drop schema ${schema} cascade`);
    await pool.end();
  });
  it('取消先到会阻止后续插入，错误付费人不能取消', async () => {
    await repo.cancelRun(runId, payerId);
    await expect(
      repo.insert({
        id: randomUUID(),
        tool: '3d.render',
        providerJobId: '',
        call: { caller: { runId, payerId } },
        requestKey: null,
        requestHash: null,
      }),
    ).rejects.toThrow('fences');
    await expect(repo.cancelRun(runId, randomUUID())).rejects.toThrow('owner');
  });
  it('插入和取消并发：要么拒绝插入，要么已有作业带持久取消意图', async () => {
    const run = randomUUID(),
      id = randomUUID();
    const results = await Promise.allSettled([
      repo.insert({
        id,
        tool: '3d.render',
        providerJobId: '',
        call: { caller: { runId: run, payerId } },
        requestKey: null,
        requestHash: null,
      }),
      repo.cancelRun(run, payerId),
    ]);
    expect(results[1]!.status).toBe('fulfilled');
    const row = await repo.get(id);
    if (row) expect(row.call.cancelRequested).toBe(true);
    else expect(results[0]!.status).toBe('rejected');
    await expect(
      repo.insert({
        id: randomUUID(),
        tool: '3d.render',
        providerJobId: '',
        call: { caller: { runId: run, payerId } },
        requestKey: null,
        requestHash: null,
      }),
    ).rejects.toThrow();
    if (row) await repo.finish(id, 'failed');
  });
  it('同一云 profile 在对账结束前只接纳一个作业', async () => {
    const a = randomUUID(),
      b = randomUUID();
    const make = (id: string) => ({
      id,
      tool: '3d.render',
      providerJobId: '',
      call: { caller: { payerId } },
      requestKey: null,
      requestHash: null,
    });
    expect(await repo.insert(make(a))).toBe(true);
    await expect(repo.insert(make(b))).rejects.toThrow('profile busy');
    await repo.finish(a, 'completed');
    expect(await repo.insert(make(b))).toBe(true);
    await repo.finish(b, 'failed');
  });
  it('取消迁移可在排空作业后回滚', async () => {
    const a = randomUUID(),
      b = randomUUID();
    for (const id of [a, b])
      await repo.insert({
        id,
        tool: 'render.fixture',
        providerJobId: '',
        call: { caller: { payerId } },
        requestKey: null,
        requestHash: null,
      });
    await repo.mergeCall(a, { billingEvidence: { billId: 'unique-bill-line' } });
    await expect(
      repo.mergeCall(b, { billingEvidence: { billId: 'unique-bill-line' } }),
    ).rejects.toMatchObject({ cause: { code: '23505' } });
    await pool.query('delete from tool_jobs');
    await rollBackAndReapply('20261028100000_create_tool_run_controls.sql');
  });
  it('删对话与迟到插入并发时，要么拒绝准入，要么持久标记清理与取消', async () => {
    const conversationId = randomUUID(),
      id = randomUUID();
    const make = (jobId: string) => ({
      id: jobId,
      tool: 'audio.music',
      providerJobId: 'fixture',
      call: { caller: { payerId, conversationId, runId: randomUUID() } },
      requestKey: null,
      requestHash: null,
    });
    const outcomes = await Promise.allSettled([
      repo.insert(make(id)),
      repo.markConversationDeleted(conversationId),
    ]);
    expect(outcomes[1]!.status).toBe('fulfilled');
    const row = await repo.get(id);
    if (row)
      expect(row.call).toMatchObject({
        deleted: true,
        cancelRequested: true,
        filesCleaned: false,
      });
    else expect(outcomes[0]!.status).toBe('rejected');
    expect(await repo.fenced({ conversationId })).toBe(true);
    await expect(repo.insert(make(randomUUID()))).rejects.toThrow('fences');
    if (row) expect((await repo.deletedResults(100)).map((job) => job.id)).toContain(id);
  });
  it('删除先于首个工具调用也会被记住；删除迁移可回滚重建', async () => {
    const conversationId = randomUUID();
    await repo.markConversationDeleted(conversationId);
    await repo.markConversationDeleted(conversationId);
    expect(await repo.fenced({ conversationId })).toBe(true);
    await expect(
      repo.insert({
        id: randomUUID(),
        tool: 'audio.music',
        providerJobId: '',
        call: { caller: { payerId, conversationId } },
        requestKey: null,
        requestHash: null,
      }),
    ).rejects.toThrow('fences');
    await rollBackAndReapply('20261114110000_conversation_attribution.sql');
    expect(await repo.fenced({ conversationId })).toBe(false);
  });
  it('围栏按时间分先后：清空之前发的 Key 拦住，之后发的照常提交；再清空一次围栏挪到新的那一刻', async () => {
    const conversationId = randomUUID();
    const job = (issuedAt: string) => ({
      id: randomUUID(),
      tool: 'audio.music',
      providerJobId: 'fixture',
      call: { caller: { payerId, conversationId, runId: randomUUID(), issuedAt } },
      requestKey: null,
      requestHash: null,
    });
    const before = new Date(Date.now() - 60_000).toISOString();
    await repo.markConversationDeleted(conversationId);
    await sleep(20);
    const after = new Date().toISOString();
    expect(await repo.fenced({ conversationId, issuedAt: before })).toBe(true);
    expect(await repo.fenced({ conversationId, issuedAt: after })).toBe(false);
    await expect(repo.insert(job(before))).rejects.toThrow('fences');
    const kept = job(after);
    expect(await repo.insert(kept)).toBe(true);
    expect((await repo.get(kept.id))?.call).not.toHaveProperty('deleted');
    await repo.markConversationDeleted(conversationId);
    expect(await repo.fenced({ conversationId, issuedAt: after })).toBe(true);
    expect((await repo.get(kept.id))?.call).toMatchObject({ deleted: true, cancelRequested: true });
  });
  it('确认卡：以后都允许记在这一轮的 Key 上、作废时收回、删对话时删掉；迁移可回滚重建', async () => {
    const keys = createRunKeysRepo(pool);
    const run = randomUUID(),
      conversationId = randomUUID(),
      keyId = randomUUID(),
      now = new Date();
    await keys.insert({
      id: keyId,
      keyHash: randomUUID(),
      payerId,
      runId: run,
      conversationId,
      domesticOnly: false,
      askPaid: true,
      expiresAt: new Date(now.getTime() + 60_000),
    });
    const card = (text: string, kind: 'command' | 'tool' = 'command') =>
      keys.addConfirmation({
        id: randomUUID(),
        runId: run,
        kind,
        text,
        callId: null,
        status: 'pending',
      });
    const a = await card('A'),
      b = await card('B');
    const tool = await card('生成图片', 'tool');
    await keys.allowAlways(run, 'command');
    await keys.allowAlways(run, 'command');
    await keys.settleKind(run, 'command', 'allowed', now);
    const [row] = (await pool.query('select auto_allow from run_keys where id = $1', [keyId])).rows;
    expect(row.auto_allow).toEqual(['command']);
    expect((await keys.confirmation(a.id))?.status).toBe('allowed');
    expect((await keys.pendingConfirmations(run)).map((c) => c.id)).toEqual([tool.id]);
    expect((await keys.openToolConfirmation(run, '生成图片'))?.id).toBe(tool.id);
    expect(await keys.settle(b.id, ['pending'], 'denied', now)).toBeUndefined();
    await keys.revoke(keyId, now);
    expect((await keys.confirmation(tool.id))?.status).toBe('cancelled');
    await keys.deleteConfirmations(conversationId);
    expect(await keys.confirmation(a.id)).toBeUndefined();
    await rollBackAndReapply('20261114230000_confirmations.sql');
    expect(await keys.pendingConfirmations(run)).toEqual([]);
  });
  it.skipIf(!process.env.TEST_S3_ENDPOINT)(
    '真实对象存储随对话清除结果，重复清理不会重建对象',
    async () => {
      await pool.query("update tool_jobs set status='failed',phase='failed'");
      const conversationId = randomUUID(),
        id = randomUUID(),
        key = `tool-results/${id}/0`;
      const objects = createObjectStore({
        endpoint: process.env.TEST_S3_ENDPOINT!,
        region: process.env.S3_REGION ?? 'us-east-1',
        bucket: process.env.S3_BUCKET ?? 'oasis-model-gateway',
        accessKey: process.env.S3_ACCESS_KEY!,
        secretKey: process.env.S3_SECRET_KEY!,
      });
      const store = objects.store;
      const tools = createToolService({
        jobs: repo,
        store,
        logger: pino({ level: 'silent' }),
        jobTimeoutMs: 60000,
      } as Parameters<typeof createToolService>[0]);
      try {
        await objects.ensureBucket();
        await store.put(key, Buffer.alloc(128 * 1024, 57), 'application/octet-stream');
        await repo.insert({
          id,
          tool: 'fixture.media',
          providerJobId: 'fixture',
          call: { caller: { payerId, conversationId }, resultFileIds: ['0'] },
          requestKey: null,
          requestHash: null,
        });
        await repo.update(id, {
          result: {
            tool: 'fixture.media',
            text: 'fixture',
            files: [
              {
                id: '0',
                name: 'fixture.bin',
                mediaType: 'application/octet-stream',
                base64: '',
                size: 128 * 1024,
              },
            ],
            costMicro: 0,
          },
          cost: { costMicro: 0, source: 'provider' },
        });
        await repo.finish(id, 'completed');
        expect((await store.get(key)).length).toBe(128 * 1024);
        await tools.purgeConversation(conversationId);
        await tools.purgeConversation(conversationId);
        await expect(store.get(key)).rejects.toThrow();
        expect(await repo.get(id)).toMatchObject({
          status: 'completed',
          phase: 'expired',
          result: null,
          cost: { costMicro: 0 },
        });
      } finally {
        await tools.close();
        await store.delete(key);
        await objects.resource.close();
      }
    },
  );
});
