// 什么算一个任务、一轮算在哪个任务上（用户 2026-12-02 定）：只聊天、只看了看的不是任务；动手做了的是；
// 上一个任务没做完、这一轮又动手了，接着算在它上面；AI 收尾时写明是哪个任务的按它的（已有的做完了算修改，
// 新名字就是新任务）；用户电脑上项目里改了的文件列在卡上，能直接看的进画布；开一轮时告诉 AI 已有哪些任务。
import { describe, expect, it } from 'vitest';
import type { TaskCard } from '@oasis/contracts/conversation';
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
/** 一轮：给它这些事件，按 status 结束；said 是 AI 最后那段话 */
async function turn(
  text: string,
  steps: Parameters<typeof event>[2][],
  end: {
    status?: 'succeeded' | 'failed';
    said?: string;
    changes?: { path: string; size: number }[];
  } = {},
) {
  const runId = (await send(text)).turn!.runId;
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

describe('什么算一个任务、一轮算在哪个任务上', () => {
  it('只聊天、只看了看的不是任务；写了文件的是；开下一轮时告诉 AI 已有哪些任务', async () => {
    await turn('这个文件讲了什么', [look, looked]);
    expect(cards()).toEqual([]);
    await turn('写一份周报', write('work/周报.md'));
    expect(cards()).toMatchObject([{ title: '写一份周报', status: 'done' }]);
    await send('你好');
    expect(String(fake.starts.at(-1)!.prompt)).toContain(
      '（这份会话里已有的任务，最近的在前：「写一份周报」已完成。）',
    );
  });

  it('没做完（出错了）后说「继续」又动手了：接着算在原来的任务上，不单开一个「继续」', async () => {
    const first = await turn('做一份报价单', write('work/草稿.md'), { status: 'failed' });
    expect(cards()).toMatchObject([{ title: '做一份报价单', status: 'failed' }]);
    // 只说话、没动手：不算
    await turn('刚才怎么了', []);
    expect(cards()).toHaveLength(1);
    const second = await turn('继续', write('work/报价单.md'));
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toMatchObject({
      title: '做一份报价单',
      status: 'done',
      runs: [first, second],
    });
    expect(cards()[0]!.revision).toBeUndefined();
  });

  it('做完了，聊天里让它改：AI 写明是原来那个任务，就算修改（修改一次），不多出一个任务', async () => {
    const first = await turn('写一份活动通知', write('work/通知.md'), {
      said: deliver({ task: '写一份活动通知' }),
    });
    const second = await turn('标题改成秋日市集', write('work/通知.md'), {
      said: deliver({ task: '写一份活动通知' }),
    });
    expect(cards()).toHaveLength(1);
    expect(cards()[0]).toMatchObject({ status: 'done', revision: 1, runs: [first, second] });
  });

  it('上一个出错了，但 AI 说这一轮是件新的事：原来那个放回去，新的用 AI 起的名字', async () => {
    const first = await turn('做个海报', write('work/草稿.png'), { status: 'failed' });
    const second = await turn('先帮我写个邮件', write('work/邮件.md'), {
      said: deliver({ task: '给房东的邮件' }),
    });
    expect(cards()).toHaveLength(2);
    expect(cards().find((card) => card.runId === first)).toMatchObject({
      title: '做个海报',
      status: 'failed',
    });
    expect(cards().find((card) => card.runId === first)!.runs).toBeUndefined();
    expect(cards().find((card) => card.runId === second)).toMatchObject({
      title: '给房东的邮件',
      status: 'done',
    });
  });

  it('用户电脑上项目里改了的文件：全部列在卡上，能直接看的（表格）登记进画布，代码只列着', async () => {
    const runId = await turn('修一下登录的 bug，顺便出一份报表', [], {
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
    const first = await turn('做个海报', write('work/草稿.png'), { status: 'failed' });
    const second = await turn('继续', write('work/海报.png'));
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
