// 云端机器：只有「云端派送」的那一轮能租；一段对话一台、换大小先退；传文件、跑命令（输出接着给）、取回；
// 开着按时长结算（核数和内存），空着歇下；这一轮结束时没跑完的命令停下；删对话时删掉；服务重启前在跑的
// 歇下并结算，留够了时间没用的删掉。真实数据库 + 假执行器 + 假 model-gateway。
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createServiceClient } from '@oasis/service-kit';
import Fastify from 'fastify';
import pg from 'pg';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { MachineBackend } from '../src/executor/machine.ts';
import { createMachinesRepo } from '../src/repo/machines-repo.ts';
import { createRunsRepo } from '../src/repo/runs-repo.ts';
import { createMachines } from '../src/service/machines.ts';

/** 假执行器：机器上的文件放内存里，命令由测试决定什么时候跑完 */
function fakeBackend() {
  const boxes = new Map<string, { size: string; files: Map<string, Buffer>; paused: boolean }>();
  const commands: { line: string; say(text: string): void; end(code: number | null): void }[] = [];
  const backend: MachineBackend = {
    async create(size) {
      const id = randomUUID();
      boxes.set(id, { size, files: new Map(), paused: false });
      return id;
    },
    async open(id) {
      const box = boxes.get(id)!;
      box.paused = false;
      return {
        async start(line, onOutput) {
          let end = (_code: number | null) => {};
          const done = new Promise<number | null>((resolve) => (end = resolve));
          commands.push({ line, say: onOutput, end: (code) => end(code) });
          return { done, kill: async () => end(null) };
        },
        async write(path, _size, body) {
          box.files.set(path, Buffer.concat(await body.toArray()));
        },
        async read(path) {
          const content = box.files.get(path);
          return content && { size: content.length, content: Readable.from([content]) };
        },
        async list(path) {
          return [...box.files]
            .filter(([name]) => name === path || name.startsWith(`${path}/`))
            .map(([name, content]) => ({
              path: name === path ? '' : name.slice(path.length + 1),
              size: content.length,
            }));
        },
      };
    },
    async pause(id) {
      boxes.get(id)!.paused = true;
    },
    async destroy(id) {
      boxes.delete(id);
    },
  };
  return { boxes, commands, backend };
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('云端机器（真实数据库）', () => {
  const schema = `machines_test_${randomUUID().replaceAll('-', '')}`;
  const pool = new pg.Pool({
    connectionString: process.env.TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
  });
  const runs = createRunsRepo(pool);
  const repo = createMachinesRepo(pool);
  /** 假 model-gateway：认临时 Key，记下算力冻结和结算 */
  const gateway = Fastify();
  const keys = new Map<string, string>();
  const holds: Record<string, unknown>[] = [];
  const settles: { callId: string; body: Record<string, unknown> }[] = [];
  gateway.post('/internal/run-keys/authenticate', async (request, reply) => {
    const runId = keys.get((request.body as { authorization: string }).authorization);
    return runId
      ? { runId }
      : reply
          .code(401)
          .send({ error: { code: 'invalid_run_key', message: '无效', requestId: 'r' } });
  });
  /** 钱包空了的付款人：冻结时 402 */
  const broke = new Set<string>();
  gateway.post('/internal/v1/compute', async (request, reply) => {
    if (broke.has((request.body as { payerId: string }).payerId))
      return reply
        .code(402)
        .send({ error: { code: 'insufficient_balance', message: '余额不足', requestId: 'r' } });
    holds.push(request.body as Record<string, unknown>);
    return reply.code(201).send({ callId: randomUUID(), heldMicro: 1 });
  });
  gateway.post('/internal/v1/compute/:callId/settle', async (request, reply) => {
    settles.push({
      callId: (request.params as { callId: string }).callId,
      body: request.body as Record<string, unknown>,
    });
    return reply.code(204).send();
  });
  let modelGateway: ReturnType<typeof createServiceClient>;
  let fake: ReturnType<typeof fakeBackend>;
  const build = (overrides: { idleMs?: number; keepMs?: number } = {}) =>
    createMachines({
      repo,
      runs,
      backend: fake.backend,
      modelGateway,
      logger: pino({ level: 'silent' }),
      idleMs: overrides.idleMs ?? 60_000,
      keepMs: overrides.keepMs ?? 3600_000,
      commandMaxMs: 60_000,
      holdMs: 3600_000,
    });
  /** 一轮：在做的、派到云端的（cloud: false 就不是） */
  async function turn(conversationId = randomUUID(), cloud = true) {
    const id = randomUUID();
    const payerId = randomUUID();
    await runs.insert({ id, payerId, conversationId, model: 'm', prompt: 'p', cloud });
    await runs.update(id, { status: 'running' });
    const key = `Bearer ${randomUUID()}`;
    keys.set(key, id);
    return { key, id, conversationId, payerId };
  }
  const until = async <T>(check: () => T | undefined | Promise<T | undefined>) => {
    for (let i = 0; i < 100; i += 1) {
      const value = await check();
      if (value) return value;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error('等不到');
  };

  beforeAll(async () => {
    await pool.query(`create schema ${schema}`);
    const migrations = new URL('../migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = await readFile(new URL(file, migrations), 'utf8');
      await pool.query(sql.split('-- migrate:up')[1]!.split('-- migrate:down')[0]!);
    }
    modelGateway = createServiceClient(
      'model-gateway',
      await gateway.listen({ port: 0, host: '127.0.0.1' }),
    );
  });
  afterAll(async () => {
    await gateway.close();
    await pool.query(`drop schema ${schema} cascade`);
    await pool.end();
  });
  beforeEach(() => {
    fake = fakeBackend();
    holds.length = 0;
    settles.length = 0;
  });

  it('只有「云端派送」的那一轮能租；凭证认不出、这一轮结束了都不行', async () => {
    const machines = build();
    const plain = await turn(undefined, false);
    await expect(machines.caller(plain.key)).rejects.toMatchObject({ code: 'not_cloud' });
    await expect(machines.caller('Bearer 没有这把')).rejects.toMatchObject({ statusCode: 401 });
    const ended = await turn();
    await runs.update(ended.id, { status: 'succeeded' });
    await expect(machines.caller(ended.key)).rejects.toMatchObject({ code: 'invalid_run_key' });
    const cloud = await turn();
    expect(await machines.caller(cloud.key)).toMatchObject({
      runId: cloud.id,
      conversationId: cloud.conversationId,
      payerId: cloud.payerId,
    });
  });

  it('冻结不了（钱不够）：机器不开着，下次有钱了接着用这一台', async () => {
    const machines = build();
    const t = await turn();
    const caller = await machines.caller(t.key);
    broke.add(t.payerId);
    await expect(machines.start(caller, 'standard')).rejects.toMatchObject({ statusCode: 402 });
    const row = (await repo.get(t.conversationId))!;
    expect(row.runningSince).toBeNull();
    expect(fake.boxes.get(row.machineId)?.paused).toBe(true);
    broke.delete(t.payerId);
    expect(await machines.start(caller, 'standard')).toMatchObject({ fresh: false });
    expect(fake.boxes.get(row.machineId)?.paused).toBe(false);
    await machines.purge(t.conversationId);
  });

  it('一段对话一台：同样大小接着用，换大小先退；开着为这一轮冻结（核数和内存），空着歇下按时长结算', async () => {
    const machines = build({ idleMs: 50 });
    const t = await turn();
    const caller = await machines.caller(t.key);
    expect(await machines.start(caller, 'large')).toEqual({
      size: 'large',
      cores: 8,
      memoryMb: 8192,
      fresh: true,
    });
    expect(holds).toEqual([
      expect.objectContaining({
        runId: t.id,
        payerId: t.payerId,
        cores: 8,
        memoryMb: 8192,
        purpose: 'machine',
      }),
    ]);
    expect(await machines.start(caller, 'large')).toMatchObject({ fresh: false });
    expect(holds).toHaveLength(1);
    await expect(machines.start(caller, 'standard')).rejects.toMatchObject({
      code: 'machine_size',
    });
    // 空了 idleMs：歇下、结算
    const row = await until(async () => {
      const found = await repo.get(t.conversationId);
      return found && !found.runningSince ? found : undefined;
    });
    expect(fake.boxes.get(row.machineId)?.paused).toBe(true);
    expect(settles).toEqual([
      expect.objectContaining({ body: expect.objectContaining({ cores: 8, memoryMb: 8192 }) }),
    ]);
  });

  it('传文件、取回、列目录；跑命令：没跑完先给已有的输出，接着等从上次那里往下给', async () => {
    const machines = build();
    const t = await turn();
    const caller = await machines.caller(t.key);
    await machines.start(caller, 'standard');
    await machines.write(caller, 'work/scene.blend', 3, Readable.from([Buffer.from('abc')]));
    await machines.write(caller, 'work/tex/a.png', 2, Readable.from([Buffer.from('xy')]));
    expect(await machines.list(caller, 'work')).toEqual([
      { path: 'work/scene.blend', size: 3 },
      { path: 'work/tex/a.png', size: 2 },
    ]);
    expect(await machines.list(caller, 'work/scene.blend')).toEqual([
      { path: 'work/scene.blend', size: 3 },
    ]);
    const file = await machines.read(caller, 'work/scene.blend');
    expect(Buffer.concat(await file.content.toArray()).toString()).toBe('abc');
    await expect(machines.read(caller, 'nope')).rejects.toMatchObject({ statusCode: 404 });

    const first = await machines.run(caller, 'blender -b work/scene.blend', 0);
    expect(first).toMatchObject({ done: false, output: '', next: 0 });
    const [command] = fake.commands;
    expect(command!.line).toBe('blender -b work/scene.blend');
    command!.say('第 1 帧\n');
    const second = await machines.poll(caller, first.id, first.next, 0);
    expect(second).toMatchObject({ done: false, output: '第 1 帧\n', next: 6 });
    command!.say('第 2 帧\n');
    command!.end(0);
    expect(await machines.poll(caller, first.id, second.next, 1)).toEqual({
      id: first.id,
      done: true,
      exitCode: 0,
      output: '第 2 帧\n',
      next: 12,
      dropped: 0,
    });
    // 别的对话拿不到这条命令
    const other = await machines.caller((await turn()).key);
    await expect(machines.poll(other, first.id, 0, 0)).rejects.toMatchObject({
      code: 'command_missing',
    });
  });

  it('这一轮结束：没跑完的命令停下，机器歇下、结算；下一轮再派到云端接着用（为新的一轮冻结）', async () => {
    const machines = build();
    const t = await turn();
    const caller = await machines.caller(t.key);
    await machines.start(caller, 'medium');
    const running = await machines.run(caller, 'sleep 999', 0);
    await machines.release(t.conversationId, t.id);
    expect(await machines.poll(caller, running.id, 0, 0)).toMatchObject({
      done: true,
      exitCode: null,
    });
    expect((await repo.get(t.conversationId))?.runningSince).toBeNull();
    expect(settles).toHaveLength(1);
    const next = await turn(t.conversationId);
    expect(await machines.start(await machines.caller(next.key), 'medium')).toMatchObject({
      fresh: false,
    });
    expect(holds.at(-1)).toMatchObject({ runId: next.id });
  });

  it('删对话：在跑的命令停下、结算、机器删掉', async () => {
    const machines = build();
    const t = await turn();
    const caller = await machines.caller(t.key);
    await machines.start(caller, 'standard');
    const machineId = (await repo.get(t.conversationId))!.machineId;
    await machines.run(caller, 'sleep 999', 0);
    await machines.purge(t.conversationId);
    expect(fake.boxes.has(machineId)).toBe(false);
    expect(await repo.get(t.conversationId)).toBeUndefined();
    expect(settles).toHaveLength(1);
    // 没有机器的对话：什么都不做
    await machines.purge(randomUUID());
  });

  it('服务重启前在跑的：歇下、结算到最后一次用过之后 idleMs；留够了时间没用的删掉', async () => {
    await pool.query('delete from machines');
    const t = await turn();
    const before = build();
    await before.start(await before.caller(t.key), 'standard');
    const machineId = (await repo.get(t.conversationId))!.machineId;
    await pool.query("update machines set last_used_at = now() - interval '10 minutes'");
    // 新起的服务：这边没有它的命令
    const after = build({ idleMs: 30_000, keepMs: 3600_000 });
    await after.sweep();
    expect(fake.boxes.get(machineId)?.paused).toBe(true);
    expect(settles).toHaveLength(1);
    expect(Number(settles[0]!.body.elapsedMs)).toBeLessThan(60_000);
    await pool.query("update machines set last_used_at = now() - interval '2 hours'");
    await after.sweep();
    expect(fake.boxes.has(machineId)).toBe(false);
    expect(await repo.get(t.conversationId)).toBeUndefined();
  });
});
