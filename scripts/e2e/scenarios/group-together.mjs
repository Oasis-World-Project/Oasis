// 群里两个 AI 同时干活在回归里的那几步（group.mjs 用；用户 2026-12-05 定：群里每个 AI 一份会话，可以同时做）：
// 第一个 AI 在跑慢命令时 @ 第二个，第二个马上开工（不等、不排队），听得到第一个这一段还在做、在做哪一步；
// 都做完后问第一个，它听得到第二个说了什么、交了哪个文件。
import { marker, writeFiles } from '../fake-provider.mjs';
import { runsIn } from './shared.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** 第二个 AI 听到的第一个 AI 正在做的那一步 */
const RUNNING = /运行命令：mkdir -p out && sleep 20[^\n]*（在做）/;

/** 这几句话的脚本（接进 group 场景的 says 里） */
export const togetherSays = {
  // 第一个慢慢写文案
  7: {
    steps: [
      {
        bash: `mkdir -p out && sleep 20 && ${writeFiles({ 'out/文案.md': '天台见，不见不散\n' })}`,
        description: '慢慢写文案',
      },
    ],
    reply: '文案写好了。',
  },
  // 第一个还在做时 @ 第二个：它马上开工，听得到第一个这一段还在做、在做哪一步（命令的那一步按命令起名）
  8: {
    steps: [
      ({ seg }) =>
        seg.text.includes('这一段还在做') && RUNNING.test(seg.text)
          ? { bash: writeFiles({ 'out/海报.md': '# 天台见\n' }), description: '写海报' }
          : { text: `没听到另一个 AI 在做什么：${seg.text.slice(0, 400)}` },
    ],
    reply: '海报写好了。',
  },
  // 都做完了再问第一个：它听得到第二个说了什么、交了哪个文件
  9: {
    steps: [
      ({ seg }) =>
        seg.text.includes('海报写好了') && seg.text.includes('out/海报.md')
          ? { bash: 'cat out/海报.md', description: '看对方交的海报' }
          : { text: `没听到另一个 AI 做了什么：${seg.text.slice(0, 400)}` },
    ],
    reply: '它交了海报，我看过了。',
  },
};

/** 跑这几步，返回群最后的样子 */
export async function together(t, { owner, member, groupId, first, second, say, idle }) {
  await say(owner, groupId, `写一句宣传文案 ${marker('group', 7)}`, [{ kind: 'ai', key: first }]);
  await t.provider.waitFor(
    (c) => c.scenario === 'group' && c.say === '7' && c.action === 'bash:0',
    '第一个 AI 开始写文案',
  );
  await sleep(2_000);
  const both = await say(member, groupId, `做一张海报 ${marker('group', 8)}`, [
    { kind: 'ai', key: second },
  ]);
  t.check(
    both.ais.every((ai) => ai.runId) && !both.queue.length,
    `一个 AI 在做时 @ 另一个，另一个应马上开工、不排队：${JSON.stringify(both.ais.map((ai) => [ai.key, Boolean(ai.runId)]))}`,
  );
  await t.provider.waitFor(
    (c) => c.scenario === 'group' && c.say === '8' && c.action === 'done',
    '第二个 AI 写完海报',
  );
  t.check(
    t.provider.of('group', 8).some((c) => c.action === 'bash:0'),
    '第二个 AI 应听得到第一个这一段还在做、在做哪一步',
  );
  await idle(owner, groupId, '两个 AI 都做完');
  await say(owner, groupId, `另一个 AI 做了什么 ${marker('group', 9)}`, [
    { kind: 'ai', key: first },
  ]);
  const now = await idle(owner, groupId, '问第一个 AI');
  t.check(
    t.provider.of('group', 9).some((c) => c.action === 'bash:0'),
    '第一个 AI 应听得到第二个说了什么、交了哪个文件',
  );
  const overlap = runsIn(groupId).slice(-3);
  t.check(
    overlap.length === 3 && overlap.every((run) => run.status === 'succeeded'),
    `两个 AI 同时做的那几轮都应做完：${JSON.stringify(overlap)}`,
  );
  return now;
}
