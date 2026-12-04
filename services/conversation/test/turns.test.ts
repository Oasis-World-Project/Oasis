// 私聊里的一轮：事件写进 AI 的消息；发消息开一轮，跟进到结束（登记成品、任务卡、花费）。
import { randomUUID } from 'node:crypto';
import { applyEvents, settleSteps } from '../src/service/turn-parts.ts';
import { describe, expect, it } from 'vitest';
import {
  OWNER,
  SESSION,
  ARTIFACT,
  event,
  fake,
  run,
  activity,
  registered,
  scope,
  repo,
  conversation,
  dms,
  send,
  until,
  finished,
  aiMessages,
} from './support/turn-fixture.ts';

/** 第几秒（事件按这个时间发生） */
const at = (second: number) => new Date(Date.UTC(2026, 10, 14, 3, 0, second)).toISOString();
const timed = (...args: Parameters<typeof event>) => ({
  ...event(...args),
  createdAt: at(args[0]),
});

describe('AI 消息怎么写', () => {
  it('说的话、做的步骤（结果和起止时间）、待办、服务恢复的提示；空白的话和子任务的事件不写', () => {
    const segment = applyEvents({ parts: [] }, [
      timed(0, 'user_message', { text: '做个网页' }),
      timed(1, 'assistant_text', { text: '好，先写页面' }),
      timed(2, 'assistant_text', { text: '  \n' }),
      timed(3, 'tool_call', { callId: 'c1', name: 'write', label: '写文件 out/index.html' }),
      timed(4, 'tool_call', { callId: 'c2', name: 'bash', label: '运行命令：npm test' }),
      timed(5, 'tool_result', { callId: 'c1', ok: true, text: 'ok' }),
      timed(6, 'tool_result', { callId: 'c2', ok: false, error: '测试没过' }),
      timed(7, 'todos', { items: [{ text: '写页面', status: 'doing' }] }),
      timed(8, 'tool_call', { callId: 's1', name: 'bash', label: 'x', parentSessionId: 'p' }),
      timed(9, 'status', { status: 'recovering' }),
      timed(10, 'status', { status: 'idle' }),
    ]);
    expect(segment).toEqual({
      parts: [
        { type: 'text', text: '好，先写页面' },
        {
          type: 'step',
          id: 'c1',
          tool: 'write',
          label: '写文件 out/index.html',
          status: 'done',
          startedAt: at(3),
          finishedAt: at(5),
        },
        {
          type: 'step',
          id: 'c2',
          tool: 'bash',
          label: '运行命令：npm test',
          status: 'failed',
          detail: '测试没过',
          startedAt: at(4),
          finishedAt: at(6),
        },
        { type: 'notice', text: '服务恢复了，接着做' },
      ],
      todos: [{ text: '写页面', status: 'doing' }],
    });
    // 结束时还没做完的步骤：正常做完算完成，停下、出错算没做完；都在一轮结束时结束
    const running = applyEvents({ parts: [] }, [
      timed(0, 'tool_call', { callId: 'c', name: 'bash', label: '运行命令：sleep' }),
    ]);
    expect(settleSteps(running, true, at(9)).parts[0]).toMatchObject({
      status: 'done',
      finishedAt: at(9),
    });
    expect(settleSteps(running, false, at(9)).parts[0]).toMatchObject({
      status: 'failed',
      detail: '没做完',
      finishedAt: at(9),
    });
  });

  it('进度页用的：跑的 oasis-tool 工具和它通常要多久，存下的文件（写文件做成了才算，说已保存的都算）', () => {
    const durations = (tool: string, model: string | undefined) =>
      tool === 'video.generate' ? (model === 'x/fast' ? 60 : 180) : undefined;
    const segment = applyEvents(
      { parts: [] },
      [
        timed(0, 'tool_call', { callId: 'w', name: 'write', label: '写分镜', path: 'out/分镜.md' }),
        timed(1, 'tool_result', { callId: 'w', ok: true }),
        timed(2, 'tool_call', {
          callId: 'v',
          name: 'bash',
          label: '视频',
          oasisTool: 'video.generate',
        }),
        timed(3, 'tool_call', {
          callId: 'f',
          name: 'bash',
          label: '快视频',
          oasisTool: 'video.generate',
          oasisModel: 'x/fast',
        }),
        timed(4, 'tool_call', { callId: 'e', name: 'write', label: '写坏', path: 'out/坏.md' }),
        timed(5, 'tool_result', { callId: 'e', ok: false, error: '磁盘满了' }),
        timed(6, 'tool_result', {
          callId: 'v',
          ok: false,
          error: '有一段没做出来',
          files: ['out/镜头一.mp4'],
          jobs: [
            { id: 'j1', state: 'done', files: ['out/镜头一.mp4'] },
            { id: 'j2', state: 'failed' },
          ],
        }),
        timed(7, 'tool_call', {
          callId: 's',
          name: 'bash',
          label: '搜索',
          oasisTool: 'web.search',
        }),
      ],
      durations,
    );
    const step = { type: 'step', tool: 'bash' };
    expect(segment.parts).toEqual([
      {
        ...step,
        id: 'w',
        tool: 'write',
        label: '写分镜',
        status: 'done',
        startedAt: at(0),
        finishedAt: at(1),
        files: ['out/分镜.md'],
      },
      {
        ...step,
        id: 'v',
        label: '视频',
        status: 'failed',
        detail: '有一段没做出来',
        startedAt: at(2),
        finishedAt: at(6),
        oasisTool: 'video.generate',
        expectSeconds: 180,
        files: ['out/镜头一.mp4'],
        jobs: [
          { id: 'j1', state: 'done', files: ['out/镜头一.mp4'] },
          { id: 'j2', state: 'failed' },
        ],
      },
      {
        ...step,
        id: 'f',
        label: '快视频',
        status: 'running',
        startedAt: at(3),
        oasisTool: 'video.generate',
        expectSeconds: 60,
      },
      {
        ...step,
        id: 'e',
        tool: 'write',
        label: '写坏',
        status: 'failed',
        detail: '磁盘满了',
        startedAt: at(4),
        finishedAt: at(5),
      },
      {
        ...step,
        id: 's',
        label: '搜索',
        status: 'running',
        startedAt: at(7),
        oasisTool: 'web.search',
      },
    ]);
    // 看不懂的进展不记
    const odd = applyEvents({ parts: [] }, [
      timed(0, 'tool_call', { callId: 'o', name: 'bash', label: '等', oasisTool: 'wait' }),
      timed(1, 'tool_result', { callId: 'o', ok: true, jobs: [{ id: 'x', state: '在路上' }] }),
    ]);
    expect(odd.parts[0]).not.toHaveProperty('jobs');
  });
});

describe('这一轮的文件', () => {
  it('进度页读这一轮工作目录里的文件：只给这个私聊的主人、只认这个私聊的轮', async () => {
    const runId = (await send('画两张海报', { dispatch: 'local' })).turn!.runId;
    const file = await dms.runFile(OWNER, conversation.id, runId, 'out/海报-1.png');
    expect(file.contentType).toBe('image/png');
    expect(Buffer.from(await new Response(file.body).arrayBuffer()).toString()).toBe(
      'png:out/海报-1.png',
    );
    await expect(
      dms.runFile(randomUUID(), conversation.id, runId, 'out/a.png'),
    ).rejects.toMatchObject({
      code: 'conversation_not_found',
    });
    const other = randomUUID();
    fake.runs.set(other, run(other, { conversationId: randomUUID() }));
    await expect(dms.runFile(OWNER, conversation.id, other, 'out/a.png')).rejects.toMatchObject({
      code: 'run_not_found',
    });
    await expect(
      dms.runFile(OWNER, conversation.id, randomUUID(), 'out/a.png'),
    ).rejects.toMatchObject({ code: 'run_not_found' });
    await expect(dms.runFile(OWNER, conversation.id, runId, 'notes.md')).rejects.toMatchObject({
      code: 'file_not_found',
    });
  });
});

describe('开一轮、跟进到结束', () => {
  it('发消息开一轮：型号、人设、「只用国内模型」、附件放进 materials/（同名加序号）、接着上一轮的会话', async () => {
    scope.domesticOnly = true;
    repo.conversations.get(conversation.id)!.lastRunId = SESSION;
    const files = [
      { id: randomUUID(), name: '照片.jpg', size: 2 * 1024 * 1024, contentType: 'image/jpeg' },
      { id: randomUUID(), name: '照片.jpg', size: 2 * 1024 * 1024, contentType: 'image/jpeg' },
    ];
    const result = await send('照着这两张图做海报', { attachments: files.map((f) => f.id) });
    expect(fake.starts[0]).toMatchObject({
      payerId: OWNER,
      conversationId: conversation.id,
      model: 'deepseek/deepseek-v4.1-flash',
      persona: '你是 DeepSeek',
      domesticOnly: true,
      continueFrom: SESSION,
      materials: [
        { uploadId: files[0]!.id, path: 'materials/照片.jpg' },
        { uploadId: files[1]!.id, path: 'materials/2-照片.jpg' },
      ],
    });
    expect(fake.starts[0]?.prompt).toBe(
      '照着这两张图做海报\n\n（随消息发来的文件，在工作目录里：materials/照片.jpg（2.0 MB）、materials/2-照片.jpg（2.0 MB））',
    );
    const runId = String(fake.starts[0]?.runId);
    expect(result.turn).toMatchObject({ runId });
    expect(result.messages.map((m) => [m.role, m.status, m.data])).toEqual([
      ['user', 'complete', { attachments: files, runId }],
      ['assistant', 'streaming', { runId, parts: [], title: '照着这两张图做海报' }],
    ]);
    expect((await repo.find(conversation.id))?.turn?.title).toBe('照着这两张图做海报');
  });

  it('打开私聊就备好干活的地方：和开一轮是同一份设置、同一个运行 ID；用掉以后再备是新的 ID', async () => {
    repo.conversations.get(conversation.id)!.lastRunId = SESSION;
    await dms.prepare(OWNER, conversation.id, 'r');
    await dms.prepare(OWNER, conversation.id, 'r');
    const prepared = fake.prepares[0]!;
    expect(prepared).toMatchObject({
      payerId: OWNER,
      conversationId: conversation.id,
      model: 'deepseek/deepseek-v4.1-flash',
      persona: '你是 DeepSeek',
      continueFrom: SESSION,
    });
    expect(fake.prepares[1]).toEqual(prepared);
    await send('你好');
    // 说的话、带的文件、派没派到云端是这一轮自己的，别的和备的一样
    const { prompt: _prompt, materials: _materials, cloud, ...settings } = fake.starts[0]!;
    expect(cloud).toBe(false);
    expect(settings).toEqual(prepared);
    // 这一轮在做：不用备；做完以后备的是下一轮的
    await dms.prepare(OWNER, conversation.id, 'r');
    expect(fake.prepares).toHaveLength(2);
  });

  it('开一轮的请求没收到答复、harness 其实收下了：不算没开成，按运行 ID 接着跟到结束', async () => {
    fake.startLost = true;
    const { turn, messages } = await send('你好');
    const runId = String(fake.starts[0]?.runId);
    expect(turn).toMatchObject({ runId });
    expect(messages.at(-1)?.status).toBe('streaming');
    fake.events.set(runId, [
      event(0, 'user_message', { text: '你好' }),
      event(1, 'assistant_text', { text: '你好呀' }),
    ]);
    fake.runs.set(runId, run(runId, { status: 'succeeded' }));
    await finished();
    expect(aiMessages()[0]).toMatchObject({ status: 'complete', content: '你好呀' });
  });

  it('跟进：AI 说的话和步骤写进消息；做完把成品登记进画布、出任务卡，写上花费；下一轮接着这一轮的会话', async () => {
    const { turn } = await send('做一个小网页', { dispatch: 'local' });
    const runId = turn!.runId;
    fake.events.set(runId, [
      event(0, 'user_message', { text: '做一个小网页' }),
      event(1, 'assistant_text', { text: '好的，我来写' }),
      event(2, 'tool_call', { callId: 'c1', name: 'write', label: '写文件 out/site/index.html' }),
      // 生图通常要多久：按工具目录里点名的型号
      event(3, 'tool_call', {
        callId: 'c2',
        name: 'bash',
        label: '生成图片：首屏',
        oasisTool: 'image.generate',
        oasisModel: 'x/slow',
      }),
    ]);
    await until(() => (aiMessages()[0]?.content === '好的，我来写' ? aiMessages()[0] : undefined));
    expect(aiMessages()[0]?.data.parts).toEqual([
      { type: 'text', text: '好的，我来写' },
      {
        type: 'step',
        id: 'c1',
        tool: 'write',
        label: '写文件 out/site/index.html',
        status: 'running',
        startedAt: expect.any(String),
      },
      {
        type: 'step',
        id: 'c2',
        tool: 'bash',
        label: '生成图片：首屏',
        status: 'running',
        startedAt: expect.any(String),
        oasisTool: 'image.generate',
        expectSeconds: 90,
      },
    ]);
    fake.events
      .get(runId)!
      .push(
        event(4, 'tool_result', { callId: 'c1', ok: true }),
        event(5, 'tool_result', { callId: 'c2', ok: true }),
        event(6, 'assistant_text', { text: '做好了' }),
        event(7, 'turn_end', { reason: 'completed' }),
      );
    Object.assign(activity, { spentMicro: 12_345, tools: ['web.search'] });
    fake.runs.set(
      runId,
      run(runId, {
        status: 'succeeded',
        outputs: [{ path: 'site/index.html', size: 120, sha256: 'a'.repeat(64) }],
        finishedAt: new Date().toISOString(),
      }),
    );
    await finished();
    expect(registered).toEqual([
      {
        ownerId: OWNER,
        conversationId: conversation.id,
        sessionId: SESSION,
        runId,
        task: '做一个小网页',
        models: ['deepseek/deepseek-v4.1-flash'],
        outputs: [{ path: 'site/index.html', size: 120, sha256: 'a'.repeat(64) }],
      },
    ]);
    expect(aiMessages()[0]).toMatchObject({
      status: 'complete',
      content: '好的，我来写\n\n做好了',
      data: { runId, spentMicro: 12_345 },
    });
    const card = repo.messages.find((m) => m.kind === 'task');
    expect(card?.data).toMatchObject({
      runId,
      title: '做一个小网页',
      status: 'done',
      spentMicro: 12_345,
      files: [
        {
          artifactId: ARTIFACT,
          name: 'index.html',
          path: 'site/index.html',
          size: 120,
          category: 'app',
        },
      ],
    });
    expect(await repo.find(conversation.id)).toMatchObject({ turn: null, lastRunId: runId });
    // 下一轮接着这一轮的会话做
    await send('标题改大一点');
    expect(fake.starts[1]).toMatchObject({ continueFrom: runId });
  });

  it('没派送的一轮交了文件：照样进画布，没有任务卡，成果写在 AI 这段话上', async () => {
    const runId = (await send('做一个小网页')).turn!.runId;
    fake.events.set(runId, [event(1, 'assistant_text', { text: '做好了' })]);
    fake.runs.set(
      runId,
      run(runId, {
        status: 'succeeded',
        finishedAt: new Date().toISOString(),
        outputs: [{ path: 'site/index.html', size: 120, sha256: 'a'.repeat(64) }],
      }),
    );
    await finished();
    expect(repo.messages.some((m) => m.kind === 'task')).toBe(false);
    expect(registered).toMatchObject([{ runId, outputs: [{ path: 'site/index.html' }] }]);
    expect(aiMessages()[0]?.data.files).toMatchObject([
      { artifactId: ARTIFACT, path: 'site/index.html', size: 120 },
    ]);
  });

  it('没派送的不是任务，没有任务卡；派送的一开始就有「进行中」的任务卡，花费跟着更新', async () => {
    const chat = (await send('你好')).turn!.runId;
    fake.runs.set(chat, run(chat, { status: 'succeeded', finishedAt: new Date().toISOString() }));
    await finished();
    expect(repo.messages.some((m) => m.kind === 'task')).toBe(false);
    expect(registered).toEqual([]);

    const task = (await send('画一只猫', { dispatch: 'local' })).turn!.runId;
    Object.assign(activity, { spentMicro: 40_000, tools: ['image.generate'] });
    const card = await until(() =>
      repo.messages.find((m) => m.kind === 'task' && m.data.spentMicro === 40_000),
    );
    expect(card.data).toMatchObject({
      runId: task,
      status: 'running',
      spentMicro: 40_000,
      files: [],
    });
    fake.runs.set(task, run(task, { status: 'succeeded', finishedAt: new Date().toISOString() }));
    await finished();
    expect(repo.messages.filter((m) => m.kind === 'task')).toHaveLength(1);
    expect(repo.messages.find((m) => m.kind === 'task')?.data).toMatchObject({ status: 'done' });
  });
});
