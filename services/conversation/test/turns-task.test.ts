// 是不是任务由用户定（用户 2026-12-04）：派送出去的才是任务，一开始就有任务卡（任务箱）；没派送的话动了手、
// 交了文件也不出卡，交的文件写在 AI 的话上。一轮接到已有的任务上：用户在箱子里接着说的（做完的也回到进行中）、
// AI 收尾时写明是哪个已有任务的（做完的算修改，没做完的算接着做）；AI 写新名字只给派送新开的那张卡改名。
// 用户电脑上项目里改了的文件列在卡上，能直接看的进画布；开一轮时告诉 AI 已有哪些任务。
import { describe, expect, it } from 'vitest';
import { taskPhase, type Dispatch, type TaskCard } from '@oasis/contracts/conversation';
import { createTaskRemove } from '../src/service/task-remove.ts';
import {
  client,
  event,
  fake,
  finished,
  othersUrl,
  OWNER,
  registered,
  repo,
  run,
  send,
  until,
} from './support/turn-fixture.ts';

const cards = () => repo.messages.filter((m) => m.kind === 'task').map((m) => m.data as TaskCard);
/** 任务卡那条消息的 ID（任务箱） */
const boxOf = (title: string) =>
  repo.messages.find((m) => m.kind === 'task' && m.data.title === title)!.id;
const local = { dispatch: 'local' as const };
/** 一轮：给它这些事件，按 status 结束；said 是 AI 最后那段话 */
async function turn(
  text: string,
  steps: Parameters<typeof event>[2][],
  end: {
    status?: 'succeeded' | 'failed';
    said?: string;
    changes?: { path: string; size: number }[];
    dispatch?: Dispatch;
    box?: string;
  } = {},
) {
  const { dispatch, box } = end;
  const runId = (await send(text, { ...(dispatch ? { dispatch } : {}), ...(box ? { box } : {}) }))
    .turn!.runId;
  fake.events.set(runId, [
    event(0, 'user_message', { text }),
    ...steps.map((data, i) => event(i + 1, data.kind as never, data)),
    ...(end.said ? [event(steps.length + 1, 'assistant_text', { text: end.said })] : []),
  ]);
  fake.runs.set(
    runId,
    run(runId, {
      status: end.status ?? 'succeeded',
      finishedAt: new Date().toISOString(),
      changes: end.changes ?? [],
      ...(end.status === 'failed' ? { error: '上游出错' } : {}),
    }),
  );
  await finished();
  return runId;
}
// harness 只给写文件的那几种步骤带上 path
const look = { kind: 'tool_call', callId: 'r', name: 'read', label: '读文件 a.md' };
const looked = { kind: 'tool_result', callId: 'r', ok: true };
const write = (path: string) => [
  { kind: 'tool_call', callId: path, name: 'write', label: '写文件', path },
  { kind: 'tool_result', callId: path, ok: true },
];
const deliver = (block: Record<string, string>) =>
  `好了。\n\n\`\`\`oasis-deliver\n${JSON.stringify(block)}\n\`\`\``;

describe('是不是任务由用户定、一轮算在哪个任务上', () => {
  it('没派送的话动了手也不是任务；派送的哪怕只是聊天也是，一开始就有卡；开下一轮时告诉 AI 已有哪些任务', async () => {
    await turn('这个文件讲了什么', [look, looked]);
    await turn('写一份周报', write('work/周报.md'));
    expect(cards()).toEqual([]);
    const sent = await send('聊聊这份周报还缺什么', local);
    // 任务箱排在这句话后面、AI 的话前面；AI 的话带着 box，只在箱子里显示
    expect(sent.messages.map((m) => m.kind)).toEqual(['text', 'text']);
    const box = boxOf('聊聊这份周报还缺什么');
    expect(cards()).toMatchObject([
      { status: 'running', via: 'local', from: sent.messages[0]!.id },
    ]);
    expect(sent.messages[1]).toMatchObject({ role: 'assistant', data: { box } });
    const kinds = repo.messages.slice(-3).map((m) => [m.authorKind, m.kind]);
    expect(kinds).toEqual([
      ['user', 'text'],
      ['ai', 'task'],
      ['ai', 'text'],
    ]);
    const runId = sent.turn!.runId;
    fake.events.set(runId, [event(0, 'user_message', { text: '聊' })]);
    fake.runs.set(runId, run(runId, { status: 'succeeded', finishedAt: new Date().toISOString() }));
    await finished();
    expect(cards()).toMatchObject([
      { title: '聊聊这份周报还缺什么', status: 'done', via: 'local' },
    ]);
    await send('你好');
    expect(String(fake.starts.at(-1)!.prompt)).toContain(
      '（这份会话里已有的任务，最近的在前：「聊聊这份周报还缺什么」已完成。）',
    );
  });

  it('在箱子里接着说：做完的任务回到进行中、不算修改，做完还是同一张卡；没做完的也一样接着做', async () => {
    const first = await turn('做一份报价单', write('work/草稿.md'), { ...local, status: 'failed' });
    expect(cards()).toMatchObject([{ title: '做一份报价单', status: 'failed' }]);
    // 出错的、停下的还没完：在进行中
    expect(taskPhase(cards()[0]!)).toBe('doing');
    // 箱子外面只说话：不算在任务上
    await turn('刚才怎么了', []);
    expect(cards()).toHaveLength(1);
    expect(cards()[0]!.runs).toBeUndefined();
    const box = boxOf('做一份报价单');
    const second = await turn('继续', write('work/报价单.md'), { box });
    expect(cards()).toMatchObject([{ status: 'done', runs: [first, second] }]);
    expect(taskPhase(cards()[0]!)).toBe('done');
    // 做完了，再在箱子里说一句：回到进行中（这个任务还没结束），不是修改中
    const sent = await send('再加一列折扣', { box });
    expect(sent.messages[0]).toMatchObject({ role: 'user', data: { box } });
    expect(sent.messages[1]).toMatchObject({ role: 'assistant', data: { box } });
    expect(cards()[0]).toMatchObject({
      status: 'running',
      runs: [first, second, sent.turn!.runId],
    });
    expect(cards()[0]!.fixing).toBeUndefined();
    expect(cards()[0]!.revision).toBeUndefined();
    expect(taskPhase(cards()[0]!)).toBe('doing');
  });

  it('任务箱在做着时，箱子里、箱子外说的话都直接送进这一轮；另派的任务、另一个箱子里说的排着', async () => {
    await turn('整理发票', [], local);
    const other = boxOf('整理发票');
    const sent = await send('做个视频', { dispatch: 'cloud' });
    const box = boxOf('做个视频');
    expect(fake.starts.at(-1)).toMatchObject({ cloud: true });
    const outside = await send('别用第三张图');
    expect(outside.messages[0]).toMatchObject({
      data: { runId: sent.turn!.runId, interjection: true },
    });
    expect(outside.messages[0]!.data).not.toHaveProperty('pending');
    const inside = await send('配音用女声', { box });
    expect(inside.messages[0]).toMatchObject({ data: { box, interjection: true } });
    expect(fake.interjections.map((item) => item.text)).toEqual(['别用第三张图', '配音用女声']);
    expect((await send('再做一张海报', local)).messages[0]).toMatchObject({
      data: { dispatch: 'local', pending: true },
    });
    expect((await send('发票按月分', { box: other })).messages[0]).toMatchObject({
      data: { box: other, pending: true },
    });
    await expect(
      send('在不存在的箱子里说', { box: outside.messages[0]!.id }),
    ).rejects.toMatchObject({ code: 'task_not_found' });
  });

  it('箱子外面说到已有的任务，AI 写明是它：做完的算修改（修改中的那一栏），不多出一个任务；写新名字不出卡', async () => {
    const first = await turn('写一份活动通知', write('work/通知.md'), {
      ...local,
      said: deliver({ task: '活动通知' }),
    });
    // 派送新开的卡：AI 写的名字就是任务名
    expect(cards()).toMatchObject([{ title: '活动通知', status: 'done' }]);
    const second = await turn('通知的标题改成秋日市集', write('work/通知.md'), {
      said: deliver({ task: '活动通知' }),
    });
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toMatchObject({ status: 'done', revision: 1, runs: [first, second] });
    await turn('先帮我写个邮件', write('work/邮件.md'), {
      said: deliver({ task: '给房东的邮件' }),
    });
    expect(cards()).toHaveLength(1);
  });

  it('做完时 AI 在等用户回答（问卷、任务单）：任务还没完，留在进行中', async () => {
    await turn('做个海报', [], {
      ...local,
      said: '先问一下：\n\n```oasis-questions\n{"questions":[]}\n```',
    });
    expect(cards()).toMatchObject([{ status: 'done', open: true }]);
    expect(taskPhase(cards()[0]!)).toBe('doing');
  });

  it('用户电脑上项目里改了的文件：全部列在卡上，能直接看的（表格）登记进画布，代码只列着', async () => {
    const runId = await turn('修一下登录的 bug，顺便出一份报表', [], {
      ...local,
      changes: [
        { path: 'src/login.ts', size: 10 },
        { path: 'out/报表.xlsx', size: 20 },
      ],
    });
    expect(cards()[0]).toMatchObject({ changed: ['src/login.ts', 'out/报表.xlsx'] });
    await until(() => registered.find((body) => body.runId === runId));
    expect(registered.find((body) => body.runId === runId)).toMatchObject({
      outputs: [{ path: 'out/报表.xlsx', size: 20, root: 'project' }],
    });
  });
  it('删任务：私聊里的自己删，卡和它每一轮交的成果都删、聊天留着；卡不在了（群解散后留下的成果）也能删；别人的删不了', async () => {
    const remove = createTaskRemove({
      store: repo,
      groupFiles: { forgetTask: () => Promise.resolve() },
      canvas: client('canvas', othersUrl),
    });
    const first = await turn('做个海报', write('work/草稿.png'), { ...local, status: 'failed' });
    const second = await turn('继续', write('work/海报.png'), { box: boxOf('做个海报') });
    const texts = repo.messages.filter((m) => m.kind === 'text').length;
    await expect(remove('00000000-0000-4000-8000-00000000000a', first, 'r')).rejects.toMatchObject({
      code: 'task_delete_not_allowed',
    });
    // 拿它做过的哪一轮来删都行
    await remove(OWNER, first, 'r');
    expect(cards()).toEqual([]);
    expect(fake.purged).toEqual(
      expect.arrayContaining([`canvas-run:${first}`, `canvas-run:${second}`]),
    );
    expect(repo.messages.filter((m) => m.kind === 'text')).toHaveLength(texts);
    const orphan = '00000000-0000-4000-8000-0000000000b1';
    await remove(OWNER, orphan, 'r');
    expect(fake.purged).toContain(`canvas-run:${orphan}`);
  });
});
