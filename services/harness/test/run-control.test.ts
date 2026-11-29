// 运行服务：一轮进行中的插话、停止、取消和重复提交。
import { SANDBOX_PATHS } from '../src/adapter/dsh.ts';
import { HttpError } from '@oasis/service-kit';
import { describe, expect, it } from 'vitest';
import {
  fake,
  methods,
  started,
  destroyed,
  lifecycle,
  rows,
  events,
  finishes,
  issued,
  revoked,
  PHOTO,
  puts,
  service,
  until,
  finished,
  base,
} from './support/run-fixture.ts';

describe('对话里的一轮：插话、停止和取消', () => {
  it('进行中插话：排在用户的话之后处理，处理完才收尾；结束后再插话是 409', async () => {
    const run = await service.start({ ...base, prompt: '先做这个' });
    await until(() => events.find((e) => e.kind === 'user_message'));
    await service.message(run.id, '再补一句');
    const row = await finished(run.id);
    expect(row.status).toBe('succeeded');
    const said = events
      .filter((e) => e.kind === 'user_message')
      .map((e) => [e.data.text, e.data.interjection]);
    expect(said).toEqual([
      ['先做这个', undefined],
      ['再补一句', true],
    ]);
    const err = await service.message(run.id, '还在吗').catch((e: unknown) => e);
    expect((err as HttpError).statusCode).toBe(409);
  });

  it('进行中还能往它的工作目录里放文件（群里别的 AI 刚交的群文件）；结束后放不进去', async () => {
    const run = await service.start({ ...base, prompt: '写报告' });
    await until(() => events.find((e) => e.kind === 'user_message'));
    await service.addMaterials(run.id, [{ uploadId: PHOTO, path: 'materials/group/图表.png' }]);
    expect(puts.at(-1)?.dir).toBe(SANDBOX_PATHS.workdir);
    expect(puts.at(-1)?.files.map((f) => [f.path, f.content.toString()])).toEqual([
      ['materials/group/图表.png', 'photo-bytes'],
    ]);
    await finished(run.id);
    await expect(
      service.addMaterials(run.id, [{ uploadId: PHOTO, path: 'materials/group/图表.png' }]),
    ).rejects.toMatchObject({ code: 'run_not_active' });
  });

  it('AI 还没开始（排队、起沙箱、装 dsh）时插话：先存着，开头那句交出去后按顺序送到', async () => {
    const run = await service.start({ ...base, prompt: '先做这个' });
    expect(events.some((e) => e.kind === 'user_message')).toBe(false);
    await service.message(run.id, '顺便加个标题');
    await service.message(run.id, '标题用红色');
    expect((await finished(run.id)).status).toBe('succeeded');
    const said = events
      .filter((e) => e.kind === 'user_message')
      .map((e) => [e.data.text, e.data.interjection]);
    expect(said).toEqual([
      ['先做这个', undefined],
      ['顺便加个标题', true],
      ['标题用红色', true],
    ]);
  });

  it('最后一轮模型出错：运行失败，带上原因', async () => {
    const run = await service.start({ ...base, prompt: 'FAIL 一下' });
    const row = await finished(run.id);
    expect(row.status).toBe('failed');
    expect(row.error).toBe('上游 500');
    expect(events.find((e) => e.kind === 'error')?.data).toEqual({
      message: '上游 500',
      sessionId: run.id,
    });
  });

  it('前面的话 completed 不遮住插话缺少结束通知', async () => {
    const run = await service.start({ ...base, prompt: '先做这个' });
    await until(() => events.find((e) => e.kind === 'user_message'));
    await service.message(run.id, 'NO_END');
    expect((await finished(run.id)).status).toBe('failed');
  });

  it('取消：立即销毁沙箱、作废 Key，记为已取消', async () => {
    const run = await service.start({ ...base, prompt: 'SLOW 慢慢做' });
    await until(() => events.find((e) => e.kind === 'user_message'));
    await service.cancel(run.id);
    const row = await finished(run.id);
    expect(row.status).toBe('cancelled');
    expect(destroyed).toContain(run.id);
    expect(revoked).toHaveLength(1);
    expect(finishes[0]?.outcome).toMatchObject({ status: 'cancelled' });
  });

  it('读事件带 wait：暂时没有新的就等着，来了新事件马上回；这一轮结束也马上回，结束了的不等', async () => {
    const run = await service.start({ ...base, prompt: 'SLOW 慢慢做' });
    // 刚登记只有第 0 条：等着，沙箱起来、话交出去的事件一写进来就回
    let began = Date.now();
    expect((await service.events(run.id, 0, 200, 5_000)).length).toBeGreaterThan(0);
    expect(Date.now() - began).toBeLessThan(2_000);
    await until(() => events.find((e) => e.kind === 'user_message'));

    began = Date.now();
    const ending = service.events(run.id, 10_000, 200, 5_000);
    await service.stop(run.id);
    await finished(run.id);
    expect(await ending).toEqual([]);
    expect(await service.events(run.id, 10_000, 200, 5_000)).toEqual([]);
    expect(Date.now() - began).toBeLessThan(2_000);
  });

  it('停止：先记下已经做出来的产出，再销毁沙箱；会话留在持久工作目录里，下一轮接着做', async () => {
    const run = await service.start({ ...base, prompt: 'SLOW 慢慢做' });
    await until(() => events.find((e) => e.kind === 'user_message'));
    await service.stop(run.id);
    const row = await finished(run.id);
    expect(row).toMatchObject({
      status: 'stopped',
      error: '已停止',
      outputs: [{ path: 'result.md' }],
    });
    // 先停住，存下会话记录、列出产出，再销毁
    expect(lifecycle.slice(0, 4)).toEqual(['pause', 'archive', 'archive', 'destroy']);
    expect(await service.get(run.id)).toMatchObject({ resumable: true });
    expect(destroyed).toContain(run.id);
    expect(revoked).toHaveLength(1);
    expect(finishes[0]?.outcome).toMatchObject({ status: 'stopped' });

    const next = await service.start({ ...base, prompt: '接着做', continueFrom: run.id });
    expect((await finished(next.id)).status).toBe('succeeded');
    expect(methods).toContain('session/resume');
    expect(started[1]).toMatchObject({ workspaceId: run.id, restore: true });
  });

  it('停止后马上发下一句：等那一轮停好再接着，不当成「还没结束」拒掉', async () => {
    // 2026-11-08 回归测试发现：存会话时下一轮就到了，被 409 拒掉
    fake.archiveDelayMs = 200;
    const run = await service.start({ ...base, prompt: 'SLOW 慢慢做' });
    await until(() => events.find((e) => e.kind === 'user_message'));
    await service.stop(run.id);
    const next = await service.start({ ...base, prompt: '接着做', continueFrom: run.id });
    expect((await finished(run.id)).status).toBe('stopped');
    expect((await finished(next.id)).status).toBe('succeeded');
    expect(methods).toContain('session/resume');
  });

  it('冻结失败不去列仍在变动的产出，并明确告知', async () => {
    fake.pauseFails = true;
    const run = await service.start({ ...base, prompt: 'SLOW 等待' });
    await until(() => events.find((e) => e.kind === 'user_message'));
    await service.stop(run.id);
    const row = await finished(run.id);
    expect(row.error).toContain('没能列出');
    expect(lifecycle).not.toContain('archive');
  });

  it('沙箱还在启动时被取消：起好后立刻销毁，不再交用户的话', async () => {
    fake.startDelayMs = 200;
    const run = await service.start({ ...base, prompt: '做一次' });
    await until(() => started.find((s) => s.runId === run.id));
    await service.cancel(run.id);
    const row = await finished(run.id);
    expect(row.status).toBe('cancelled');
    expect(destroyed).toContain(run.id);
    expect(events.some((e) => e.kind === 'user_message')).toBe(false);
  });

  it('还在排队就被停止：不起沙箱，记为已停止', async () => {
    const busy = [
      await service.start({ ...base, prompt: 'SLOW 1' }),
      await service.start({ ...base, prompt: 'SLOW 2' }),
    ];
    const queued = await service.start({ ...base, prompt: '排队的' });
    await service.stop(queued.id);
    for (const r of busy) await service.cancel(r.id);
    const row = await until(() =>
      rows.get(queued.id)?.status === 'stopped' ? rows.get(queued.id) : undefined,
    );
    expect(row.outputs).toEqual([]);
    expect(started.map((s) => s.runId)).not.toContain(queued.id);
  });

  it('同一个运行 ID 重复提交：幂等返回，不会起第二个沙箱', async () => {
    const runId = '5a5a5a5a-5a5a-4a5a-8a5a-5a5a5a5a5a5a';
    await service.start({ ...base, runId, prompt: '做一次' });
    const again = await service.start({ ...base, runId, prompt: '做一次' });
    expect(again.id).toBe(runId);
    await finished(runId);
    expect(started).toHaveLength(1);
    const conflict = await service
      .start({ ...base, runId, model: 'other/model', prompt: '做一次' })
      .catch((e: unknown) => e);
    expect((conflict as HttpError).statusCode).toBe(409);
  });

  it('打开了「只用国内模型」：国外厂商的模型开不了这一轮（不登记运行）；国内的照常开，临时 Key 带着这个设置', async () => {
    const paused = await service
      .start({ ...base, model: 'anthropic/claude-haiku-5.5', domesticOnly: true, prompt: '你好' })
      .catch((e: unknown) => e);
    expect(paused).toMatchObject({ statusCode: 409, code: 'model_out_of_scope' });
    expect(rows.size).toBe(0);
    const run = await service.start({ ...base, domesticOnly: true, prompt: '你好' });
    await finished(run.id);
    expect(issued.at(-1)).toMatchObject({ runId: run.id, domesticOnly: true });
    // 关着时国外厂商的模型照常能开
    const open = await service.start({
      ...base,
      model: 'anthropic/claude-haiku-5.5',
      prompt: '嗨',
    });
    await finished(open.id);
    expect(issued.at(-1)).toMatchObject({ runId: open.id, domesticOnly: false });
    // 这个型号最近一次调用被模型服务拒绝了：开一轮、备干活的地方都当场说清楚，不登记运行
    fake.refused = ['anthropic/claude-haiku-5.5'];
    const refusedRun = await service
      .start({ ...base, model: 'anthropic/claude-haiku-5.5', prompt: '再来' })
      .catch((e: unknown) => e);
    expect(refusedRun).toMatchObject({ statusCode: 409, code: 'model_refused' });
    fake.refused = [];
  });

  it('用户关了这段对话的联网搜索：临时 Key 带着它；没关（没写）就不带。云端不分档，花钱的工具不问', async () => {
    const off = await service.start({
      ...base,
      prompt: '你好',
      permissions: { mode: 'manual', web: false },
    });
    await finished(off.id);
    expect(issued.at(-1)).toMatchObject({ runId: off.id, noWeb: true, askPaid: false });
    const on = await service.start({ ...base, prompt: '嗨' });
    await finished(on.id);
    expect(issued.at(-1)).toMatchObject({ runId: on.id, noWeb: false });
  });
});
