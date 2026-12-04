// 私聊里的一轮：插话（AI 在做时说的话马上送进去，它先回）、停止、出错、开不了、接不上原会话、服务重启后接着跟进。
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  OWNER,
  SESSION,
  event,
  fake,
  run,
  activity,
  PAGE,
  repo,
  turns,
  dms,
  conversation,
  restartTurns,
  send,
  remove,
  userMessageId,
  until,
  finished,
  aiMessages,
} from './support/turn-fixture.ts';

describe('插话、停止、出错', () => {
  it('一轮进行中再说的话马上送进这一轮（不排队、不等它做完）；AI 看到它时才分段，新的一段记着回的是哪句', async () => {
    const runId = (await send('做个视频')).turn!.runId;
    const events = [
      event(0, 'user_message', { text: '做个视频' }),
      event(1, 'assistant_text', { text: '先写分镜' }),
    ];
    fake.events.set(runId, events);
    await until(() => (aiMessages()[0]?.content ? aiMessages()[0] : undefined));
    const added = await send('改成竖屏');
    expect(fake.interjections).toEqual([{ runId, text: '改成竖屏' }]);
    expect(added.messages.map((m) => [m.role, m.content])).toEqual([['user', '改成竖屏']]);
    expect(added.messages[0]?.data).toEqual({ runId, interjection: true });
    // AI 做完手上这一步才看到插话：在那之前说的还写在插话前面那条
    events.push(event(2, 'assistant_text', { text: '分镜写好了' }));
    await until(() => aiMessages()[0]?.content.includes('分镜写好了'));
    expect(aiMessages()).toHaveLength(1);
    events.push(
      event(3, 'user_message', { text: '改成竖屏', interjection: true }),
      event(4, 'assistant_text', { text: '好，改成竖屏' }),
    );
    await until(() => (aiMessages()[1]?.content ? aiMessages()[1] : undefined));
    expect(aiMessages()[0]).toMatchObject({ status: 'complete' });
    expect(aiMessages()[1]?.data).toMatchObject({ replyTo: userMessageId('改成竖屏') });
    expect(repo.messages.map((m) => m.content)).toEqual([
      '做个视频',
      '先写分镜\n\n分镜写好了',
      '改成竖屏',
      '好，改成竖屏',
    ]);
    // 连着插两句、AI 一起看到：中间什么都没写的那条去掉，不留空白气泡；最后那段回的是后一句
    for (const text of ['再快一点', '配上字幕']) await send(text);
    events.push(
      event(5, 'user_message', { text: '再快一点', interjection: true }),
      event(6, 'user_message', { text: '配上字幕', interjection: true }),
      event(7, 'assistant_text', { text: '都改好了' }),
    );
    await until(() => aiMessages().at(-1)?.content === '都改好了');
    expect(aiMessages().filter((m) => m.status === 'streaming')).toHaveLength(1);
    expect(aiMessages().at(-1)?.data).toMatchObject({ replyTo: userMessageId('配上字幕') });
    expect(repo.messages.map((m) => m.content)).toEqual([
      '做个视频',
      '先写分镜\n\n分镜写好了',
      '改成竖屏',
      '好，改成竖屏',
      '再快一点',
      '配上字幕',
      '都改好了',
    ]);
  });

  it('带文件的话：文件马上放进这一轮的工作目录，说明里写明在哪；放不进去就先送进去让它回，排着、做完单开一轮交给它', async () => {
    const runId = (await send('做个视频')).turn!.runId;
    fake.events.set(runId, [event(0, 'user_message', { text: '做个视频' })]);
    const file = randomUUID();
    const added = await send('加这张图', { attachments: [file] });
    const id = userMessageId('加这张图');
    expect(fake.pushed).toEqual([{ runId, paths: [`materials/${id.slice(0, 8)}/照片.jpg`] }]);
    expect(fake.interjections[0]?.text).toContain(
      `加这张图\n\n（随这句发来的文件已经放进工作目录：materials/${id.slice(0, 8)}/照片.jpg（2.0 MB））`,
    );
    expect(added.messages[0]?.data).toMatchObject({ runId, interjection: true });
    fake.materialsStatus = 409;
    const later = await send('再加一张', { attachments: [randomUUID()] });
    expect(fake.interjections[1]?.text).toContain('现在放不进你正在做的这一轮');
    expect(later.messages[0]?.data).toMatchObject({ interjection: true, pending: true });
    fake.runs.set(runId, run(runId, { status: 'succeeded', finishedAt: new Date().toISOString() }));
    const second = await until(() => (fake.starts.length === 2 ? fake.starts[1] : undefined));
    expect(String(second.prompt)).toContain('当时已经交给过你');
    expect((second.materials as { path: string }[]).map((m) => m.path)).toEqual([
      'materials/照片.jpg',
    ]);
  });

  it('要单开一轮的话（派送的新任务、另一个任务箱里的事、让它改成果）：先送进去让它回，写明会排着；这一轮做完接着开，按交给 AI 的先后排', async () => {
    const first = (await send('写首诗')).turn!.runId;
    fake.events.set(first, [event(0, 'user_message', { text: '写首诗' })]);
    const sent = await send('做个海报', { dispatch: 'local' });
    expect(sent.messages[0]?.data).toEqual({
      dispatch: 'local',
      interjection: true,
      pending: true,
    });
    expect(fake.interjections).toEqual([
      {
        runId: first,
        text: '做个海报\n\n（用户把这句派成了一个新任务：要单开一轮来做，等你手上这件做完接着做。）',
      },
    ]);
    await send('改一下这个页面', { artifacts: [PAGE] });
    expect(fake.interjections[1]?.text).toContain('用户要你改画布里的成果：要单开一轮来改');
    // 还排着的能删：删了就不再单开一轮做它
    await remove('改一下这个页面');
    fake.runs.set(first, run(first, { status: 'succeeded', finishedAt: new Date().toISOString() }));
    const second = await until(() => (fake.starts.length === 2 ? fake.starts[1] : undefined));
    expect(String(second.prompt)).toMatch(
      /^（下面这句是你上一轮做的时候用户说的，当时已经交给过你；现在单开这一轮来做它。）\n做个海报\n/,
    );
    expect(repo.messages.find((m) => m.kind === 'task')?.data).toMatchObject({ title: '做个海报' });
    expect(repo.messages.find((m) => m.content === '做个海报')?.data).toEqual({
      dispatch: 'local',
      interjection: true,
      runId: second.runId,
    });
    expect(repo.messages.some((m) => m.content === '改一下这个页面')).toBe(false);
  });

  it('AI 看到插话时还没做完的一步挪进插话后面的那条，它的结果写在那边', async () => {
    const runId = (await send('做个视频')).turn!.runId;
    fake.events.set(runId, [
      event(1, 'assistant_text', { text: '先写分镜' }),
      event(2, 'tool_call', { callId: 'c1', name: 'bash', label: '生成分镜' }),
    ]);
    await until(() => (aiMessages()[0]?.data.parts as unknown[] | undefined)?.length === 2);
    await send('改成竖屏');
    fake.events
      .get(runId)!
      .push(
        event(3, 'user_message', { text: '改成竖屏', interjection: true }),
        event(4, 'tool_result', { callId: 'c1', ok: true, text: 'ok' }),
      );
    const [before, after] = await until(() => {
      const parts = aiMessages()[1]?.data.parts as { status?: string }[] | undefined;
      return parts?.[0]?.status === 'done' ? aiMessages() : undefined;
    });
    expect(before?.data.parts).toEqual([{ type: 'text', text: '先写分镜' }]);
    expect(after?.data.parts).toEqual([
      {
        type: 'step',
        id: 'c1',
        tool: 'bash',
        label: '生成分镜',
        status: 'done',
        startedAt: expect.any(String),
        finishedAt: expect.any(String),
      },
    ]);
  });

  it('写进度和用户发话错开：发话占着锁时先不写，放开后写进那时正在写的那条；发话等一会儿就能拿到锁、马上送进去', async () => {
    const runId = (await send('做个视频')).turn!.runId;
    await repo.withLock('message', conversation.id, async () => {
      fake.events.set(runId, [event(1, 'assistant_text', { text: '先写分镜' })]);
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(aiMessages()[0]?.content).toBe('');
    });
    await until(() => aiMessages()[0]?.content === '先写分镜');
    // 锁被占着时发话：等它放开再做，不报「正在处理」
    const held = repo.withLock(
      'message',
      conversation.id,
      () => new Promise((resolve) => setTimeout(resolve, 300)),
    );
    const added = await send('改成竖屏');
    await held;
    expect(added.messages[0]).toMatchObject({
      content: '改成竖屏',
      data: { runId, interjection: true },
    });
  });

  it('送进去的话交给 AI 了：这一轮还在做时删不了', async () => {
    const first = (await send('写首诗')).turn!.runId;
    fake.events.set(first, [event(0, 'user_message', { text: '写首诗' })]);
    await send('要七言的');
    for (const said of ['要七言的', '写首诗'])
      await expect(remove(said)).rejects.toMatchObject({ statusCode: 409, code: 'turn_active' });
  });

  it('这一轮在交接或收尾、送不进去：这句排着，做完马上用它开下一轮（排着的挪到最后）', async () => {
    const first = (await send('写首诗')).turn!.runId;
    fake.interjectStatus = 409;
    const queued = await send('要七言的');
    expect(queued.messages[0]?.data).toEqual({ pending: true });
    fake.interjectStatus = 202;
    fake.runs.set(first, run(first, { status: 'succeeded', finishedAt: new Date().toISOString() }));
    const second = await until(() => (fake.starts.length === 2 ? fake.starts[1] : undefined));
    expect(second).toMatchObject({ prompt: '要七言的', continueFrom: first });
    expect(fake.interjections).toEqual([]);
    expect(repo.messages.find((m) => m.content === '要七言的')?.data).toEqual({
      runId: second.runId,
    });
  });

  it('停止：这一轮停下，AI 消息标成已停下、步骤算没做完；任务卡写「已停下」', async () => {
    const runId = (await send('生成三张图', { dispatch: 'local' })).turn!.runId;
    Object.assign(activity, { spentMicro: 5_000, tools: ['image.generate'] });
    fake.events.set(runId, [
      event(1, 'tool_call', { callId: 'c', name: 'bash', label: '生成图片：猫' }),
    ]);
    await until(() => repo.messages.find((m) => m.kind === 'task'));
    await dms.stop(OWNER, conversation.id);
    expect(fake.stops).toEqual([runId]);
    fake.runs.set(runId, run(runId, { status: 'stopped', error: '已停止' }));
    await finished();
    expect(aiMessages()[0]).toMatchObject({ status: 'complete', data: { stopped: true } });
    expect((aiMessages()[0]?.data.parts as { status: string }[])[0]).toMatchObject({
      status: 'failed',
      detail: '没做完',
    });
    expect(repo.messages.find((m) => m.kind === 'task')?.data).toMatchObject({ status: 'stopped' });
  });

  it('出错：AI 消息写清原因、说「继续」接着做（下一轮接着原会话）', async () => {
    const runId = (await send('做个表格')).turn!.runId;
    fake.runs.set(runId, run(runId, { status: 'failed', error: '上游 500' }));
    await finished();
    expect(aiMessages()[0]).toMatchObject({
      status: 'failed',
      error: '这一轮出错了：上游 500。说「继续」可以接着做',
    });
    await send('继续');
    expect(fake.starts[1]).toMatchObject({ prompt: '继续', continueFrom: runId });
  });

  it('开不了这一轮（如打开了「只用国内模型」、国外的 AI 暂停）：AI 消息写上原因，不留进行中的一轮', async () => {
    fake.startError = {
      status: 409,
      code: 'model_out_of_scope',
      message: '已打开「只用国内模型」',
    };
    const result = await send('你好');
    expect(result.turn).toBeNull();
    expect(result.messages[1]).toMatchObject({
      role: 'assistant',
      status: 'failed',
      error: '已打开「只用国内模型」',
    });
    expect((await repo.find(conversation.id))?.turn).toBeNull();
  });

  it('接不上原会话（工作目录不在了）：这一轮开新会话，并提示 AI 不记得之前的事', async () => {
    repo.conversations.get(conversation.id)!.lastRunId = SESSION;
    fake.sessionGone = true;
    const result = await send('接着改');
    expect(fake.starts).toHaveLength(2);
    expect(fake.starts[1]).not.toHaveProperty('continueFrom');
    expect(result.messages[1]?.data).toMatchObject({
      parts: [{ type: 'notice', text: expect.stringContaining('从头开始') }],
    });
  });

  it('开一轮交接的这一会儿 harness 里还没有它（这时刷新了私聊页）：接着等，不算没开成', async () => {
    const runId = (await send('你好')).turn!.runId;
    const handed = fake.runs.get(runId)!;
    fake.runs.delete(runId);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(aiMessages()[0]).toMatchObject({ status: 'streaming' });
    fake.runs.set(runId, { ...handed, status: 'succeeded', finishedAt: new Date().toISOString() });
    await finished();
    expect(aiMessages()[0]).toMatchObject({ status: 'complete' });
  });

  it('harness 里没有这一轮（没开成就重启了）：过了交接的时间算出错收尾', async () => {
    const runId = (await send('你好')).turn!.runId;
    fake.runs.delete(runId);
    const stored = repo.conversations.get(conversation.id)!;
    stored.turn = { ...stored.turn!, startedAt: new Date(Date.now() - 2 * 60_000).toISOString() };
    await finished();
    expect(aiMessages()[0]).toMatchObject({ status: 'failed' });
  });

  it('服务重启后接着跟进没结束的轮', async () => {
    const runId = (await send('做个网页')).turn!.runId;
    await turns.close();
    fake.runs.set(runId, run(runId, { status: 'succeeded', finishedAt: new Date().toISOString() }));
    await restartTurns().resumeAll();
    await finished();
    expect(aiMessages()[0]).toMatchObject({ status: 'complete' });
  });
});
