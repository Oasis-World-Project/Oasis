#!/usr/bin/env node
// 拿型号清单（packages/contracts/src/lineup.ts）对着 OpenRouter 目录核对：
// 下架了 / 找不到的、对话 AI 里不会调工具的、标价和目录差得多的，以及清单里的这些厂商在核对日之后新出的型号。
// 用法：pnpm models:check [--since 2026-09-01]
//   --since  新出的型号从哪天算起（默认是清单里写的核对日 LINEUP_CHECKED）
// 调不调得通不在这里试：线上的 model-gateway 定时试调，部署后 scripts/live-check.mjs 也会让它试一遍。
// 有下架或找不到的型号时退出码是 1。
import { CHAT_AIS, LINEUP_CHECKED, TOOL_LINEUP } from '../packages/contracts/src/lineup.ts';

const args = process.argv.slice(2);
const since = args.includes('--since') ? args[args.indexOf('--since') + 1] : LINEUP_CHECKED;
const BASE = 'https://openrouter.ai/api/v1';

async function catalog() {
  const all = new Map();
  for (const query of [
    '',
    '?output_modalities=image',
    '?output_modalities=video',
    '?output_modalities=audio',
    '?output_modalities=all',
  ]) {
    const response = await fetch(`${BASE}/models${query}`);
    if (!response.ok) throw new Error(`读不到 OpenRouter 目录（${response.status}）`);
    for (const model of (await response.json()).data ?? []) all.set(model.id, model);
  }
  return all;
}

const perMillion = (price) => Math.round(Number(price ?? 0) * 1e6 * 1000) / 1000;
const day = (model) => new Date(model.created * 1000).toISOString().slice(0, 10);
const problems = [];
const notes = [];
const say = (line) => console.log(line);

const models = await catalog();
say(`OpenRouter 目录：${models.size} 个型号。清单核对日 ${LINEUP_CHECKED}。\n`);

// ---- 对话 AI 们 ----
say('【对话 AI 们】');
for (const ai of CHAT_AIS)
  for (const option of ai.options) {
    const found = models.get(option.model);
    const name = `${ai.name} · ${option.label}（${option.model}）`;
    if (!found) {
      problems.push(name);
      say(`  ✗ 目录里没有：${name}`);
      continue;
    }
    if (!(found.supported_parameters ?? []).includes('tools'))
      say(`  ! 不会调工具（做不了任务）：${name}`);
    const input = perMillion(found.pricing?.prompt);
    const output = perMillion(found.pricing?.completion);
    const off = (a, b) => Math.abs(a - b) > Math.max(0.01, b * 0.1);
    if (off(input, option.inputPrice) || off(output, option.outputPrice))
      say(
        `  ! 标价变了：${name} 清单 $${option.inputPrice}/$${option.outputPrice}，目录 $${input}/$${output}` +
          (option.model.startsWith('deepseek/') ? '（DeepSeek 走官方，按官方价，可以不管）' : ''),
      );
  }

// ---- 工具用的型号 ----
say('\n【工具用的型号】');
for (const [line, spec] of Object.entries(TOOL_LINEUP)) {
  if (spec.provider !== 'openrouter') {
    notes.push(`${spec.label}（${line}）的型号在 fal 上，不在 OpenRouter 目录里，这里不核对`);
    continue;
  }
  for (const model of spec.models)
    if (!models.has(model.id)) {
      problems.push(`${spec.label}：${model.name}（${model.id}）`);
      say(`  ✗ 目录里没有：${spec.label} · ${model.name}（${model.id}）`);
    }
}

// ---- 新出的 ----
const listed = new Set([
  ...CHAT_AIS.flatMap((ai) => ai.options.map((o) => o.model)),
  ...Object.values(TOOL_LINEUP).flatMap((spec) => spec.models.map((m) => m.id)),
]);
const vendors = new Set([...listed].map((id) => id.split('/')[0]));
const fresh = [...models.values()]
  .filter((m) => vendors.has(m.id.split('/')[0]) && !listed.has(m.id) && day(m) >= since)
  .sort((a, b) => a.id.localeCompare(b.id));
say(`\n【清单里这些厂商 ${since} 以后新出的】${fresh.length ? '' : '没有'}`);
for (const m of fresh) {
  const tools = (m.supported_parameters ?? []).includes('tools') ? '会调工具' : '不会调工具';
  const out = (m.architecture?.output_modalities ?? ['text']).join('+');
  say(
    `  · ${m.id}（${m.name}，${day(m)}，出 ${out}，${tools}，$${perMillion(m.pricing?.prompt)}/$${perMillion(m.pricing?.completion)}）`,
  );
}

for (const note of notes) say(`\n（${note}）`);
say(
  problems.length
    ? `\n有 ${problems.length} 个型号目录里没有，要换。`
    : '\n清单里的型号目录里都有。',
);
process.exitCode = problems.length ? 1 : 0;
