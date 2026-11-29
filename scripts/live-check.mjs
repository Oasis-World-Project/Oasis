#!/usr/bin/env node
// 线上实测：部署的最后一步，在服务器上用线上的配置跑（node scripts/live-check.mjs）。
// 1. 让 model-gateway 把型号清单试调一遍（对话型号真调一次、工具型号看还有没有供应商在跑；几美分）：
//    被拒的记下来，之后开一轮、工具挑型号都以它为准。
// 2. 用线上的执行器（E2B）真备一个干活的地方：起沙箱、放文件、起 dsh、握手，报出各段耗时，再删掉。
//    新会话第一句话要等的就是这些。
// 不要登录、不碰用户的对话；试调记在平台名下。默认型号调不通、沙箱起不来时退出码是 1。
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { CHAT_AIS } from '../packages/contracts/src/lineup.ts';

const PLATFORM = '00000000-0000-0000-0000-000000000000';
const MODEL = CHAT_AIS.find((ai) => ai.key === 'deepseek')?.options[0]?.model;
const say = (line = '') => console.log(line);
const problems = [];

/** 在服务的容器里向它自己发一个请求（内部接口不对外） */
function inside(container, port, method, path, body) {
  const script = `fetch('http://127.0.0.1:${port}${path}',{method:'${method}',headers:{'content-type':'application/json'},body:process.argv[1]||undefined}).then(async r=>{process.stdout.write(JSON.stringify({status:r.status,body:await r.text()}))}).catch(e=>{process.stdout.write(JSON.stringify({status:0,body:String(e)}))})`;
  const out = execFileSync(
    'docker',
    ['exec', container, 'node', '-e', script, body ? JSON.stringify(body) : ''],
    { encoding: 'utf8', timeout: 15 * 60_000 },
  );
  const { status, body: text } = JSON.parse(out);
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status, text, json };
}

// ---- 1. 型号 ----
say('【型号试调】（对话型号真调一次，工具型号看还有没有供应商在跑）');
const started = Date.now();
const probed = inside('oasis-model-gateway-1', 4108, 'POST', '/internal/v1/models/probe', {});
if (probed.status !== 200) {
  problems.push(`型号试调没跑成（${probed.status}）：${probed.text.slice(0, 200)}`);
} else {
  const results = probed.json.results;
  const chats = results.filter((r) => r.kind === 'chat');
  const fine = chats.filter((r) => r.ok);
  say(
    `  对话型号 ${chats.length} 个：调通 ${fine.length} 个（其中 ${fine.filter((r) => !r.usedTool).length} 个没按格式调工具），` +
      `用时 ${Math.round((Date.now() - started) / 1000)} 秒，花了 $${results.reduce((s, r) => s + (r.costUsd ?? 0), 0).toFixed(4)}`,
  );
  for (const r of chats.filter((r) => !r.ok))
    say(
      `  ✗ ${r.model}：${r.refused ? '被模型服务拒绝' : '没调通'}（${(r.detail ?? '').slice(0, 120)}）`,
    );
  for (const r of fine.filter((r) => !r.usedTool)) say(`  ! ${r.model}：调通了，但没按格式调工具`);
  const slow = [...fine].sort((a, b) => b.ms - a.ms).slice(0, 3);
  say(`  最慢的：${slow.map((r) => `${r.model} ${(r.ms / 1000).toFixed(1)} 秒`).join('、')}`);
  for (const r of results.filter((r) => r.kind === 'tool' && !r.ok))
    say(`  ✗ 工具型号 ${r.model}：${r.detail}`);
  if (!fine.some((r) => r.model === MODEL)) problems.push(`默认型号 ${MODEL} 调不通`);
}

// ---- 2. 沙箱 ----
say('\n【备一个干活的地方】（线上的执行器，新会话第一句话要等的）');
const conversationId = randomUUID();
const runId = randomUUID();
const before = Date.now();
const prepared = inside('oasis-harness-1', 4107, 'POST', '/internal/sessions/prepare', {
  runId,
  payerId: PLATFORM,
  conversationId,
  model: MODEL,
  workplace: { kind: 'cloud' },
});
const total = Date.now() - before;
if (prepared.status !== 200) {
  problems.push(`沙箱没备成（${prepared.status}）：${prepared.text.slice(0, 300)}`);
} else {
  const t = prepared.json.timings ?? {};
  const s = (ms) => (ms === undefined ? '—' : `${(ms / 1000).toFixed(1)} 秒`);
  say(
    `  一共 ${s(total)}：起沙箱放文件 ${s(t.sandboxMs)}，开工脚本 ${s(t.setupMs)}，起 dsh 握手 ${s(t.handshakeMs)}`,
  );
}
const purged = inside(
  'oasis-harness-1',
  4107,
  'POST',
  `/internal/conversations/${conversationId}/purge`,
  {},
);
if (purged.status !== 204) say(`  ! 试用的沙箱没删掉（${purged.status}），它空着一会儿会自己收掉`);

say(problems.length ? `\n没过：\n${problems.map((p) => `  - ${p}`).join('\n')}` : '\n都过了。');
process.exitCode = problems.length ? 1 : 0;
