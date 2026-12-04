// 群里每个 AI 一份会话、共用群的那一个工作目录（用户 2026-12-05 定）：几份会话同时各做一轮，沙箱名额按工作目录
// 占一个、算力只收一份；同时在做时各认各的成果；删一个 AI 只删它那份会话，删群连工作目录一起删。
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base,
  compute,
  fake,
  finished,
  purged,
  rows,
  service,
  started,
  until,
  useService,
  workspaces,
} from './support/run-fixture.ts';

const GROUP = randomUUID();
const SEAT_A = randomUUID();
const SEAT_B = randomUUID();
const inGroup = (conversationId: string, prompt: string) => ({
  ...base,
  conversationId,
  place: GROUP,
  prompt,
});

describe('群里几份会话共用一个工作目录', () => {
  it('两个 AI 同时各做一轮：同一个工作目录、各自的会话；名额只占一个；算力只收先开始的那一轮；各认各的成果', async () => {
    // 云端只有一个沙箱名额：第二个 AI 在同一个沙箱里做，不用排队
    useService({ maxConcurrent: 1 });
    fake.outFiles = ['a.md', 'b.md', '没人认的.md'];
    const a = await service.start(inGroup(SEAT_A, 'SLOW WRITE:out/a.md'));
    await until(() => started.find((spec) => spec.runId === a.id));
    const b = await service.start(inGroup(SEAT_B, 'WRITE:out/b.md'));
    const doneB = await finished(b.id);
    expect(rows.get(a.id)?.status).toBe('running');
    expect(started.map(({ workspaceId, sessionId }) => ({ workspaceId, sessionId }))).toEqual([
      { workspaceId: GROUP, sessionId: a.id },
      { workspaceId: GROUP, sessionId: b.id },
    ]);
    // 先做完的那一轮（另一轮还在做）：只认自己步骤里写过的
    expect(doneB.outputs.map((file) => file.path)).toEqual(['b.md']);
    expect(await service.get(b.id)).toMatchObject({ workspaceId: GROUP, sessionId: b.id });
    // SLOW 那一轮要 5 秒
    const doneA = await until(
      () =>
        ['succeeded', 'failed'].includes(rows.get(a.id)?.status ?? '') ? rows.get(a.id) : undefined,
      10_000,
    );
    // 最后做完的那一轮收走剩下的（没人认的）
    expect(doneA.outputs.map((file) => file.path).sort()).toEqual(['a.md', 'b.md', '没人认的.md']);
    // 沙箱开着的时长只收一份：后开始的那一轮不冻结算力
    const holds = compute.filter((call) => call.path === 'hold');
    expect(holds).toHaveLength(1);
  }, 20_000);

  it('接着做：同一份会话接着、工作目录还是群的；换了工作目录接不上', async () => {
    const first = await service.start(inGroup(SEAT_A, '先写'));
    await finished(first.id);
    const next = await service.start({ ...inGroup(SEAT_A, '接着写'), continueFrom: first.id });
    await finished(next.id);
    expect(started.at(-1)).toMatchObject({
      workspaceId: GROUP,
      sessionId: first.id,
      restore: true,
    });
    await expect(
      service.start({ ...base, conversationId: SEAT_A, prompt: '换个地方', continueFrom: next.id }),
    ).rejects.toMatchObject({ code: 'workspace_unavailable' });
  });

  it('删一个 AI 只删它那份会话；删群连共用的工作目录一起删', async () => {
    const a = await service.start(inGroup(SEAT_A, '写'));
    const b = await service.start(inGroup(SEAT_B, '写'));
    await finished(a.id);
    await finished(b.id);
    expect(await service.purgeConversation(SEAT_A)).toBe(true);
    expect(purged).toEqual([`${GROUP}/${a.id}`, SEAT_A]);
    expect(workspaces.has(GROUP)).toBe(true);
    expect(workspaces.has(b.id)).toBe(true);
    expect(await service.purgeConversation(SEAT_B)).toBe(true);
    expect(await service.purgeConversation(GROUP)).toBe(true);
    expect(purged.at(-1)).toBe(GROUP);
    expect(workspaces.has(GROUP)).toBe(false);
  });
});
