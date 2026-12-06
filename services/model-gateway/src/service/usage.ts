// 一个人这段时间叫 AI 们花了多少（首页「AI 用量」小组件用）：调用记录按种类和型号汇总好之后，在这里分账——
// 聊天按 AI 分开（上游型号对回型号清单 lineup.ts 里的 AI），工具、算力各一笔，剩下的（Jev 做判断、清单里已经
// 没有的型号）算「其他」。
import { CHAT_AIS } from '@oasis/contracts/lineup';
import type { AiUsage } from '@oasis/contracts/model-gateway';
import type { UsageRow } from '../repo/calls-repo.ts';

/** 上游型号 → 是哪个 AI 的（一个 AI 有好几档，每档一个型号） */
const AI_OF_MODEL = new Map(
  CHAT_AIS.flatMap((ai) => ai.options.map((option) => [option.model, ai.key] as const)),
);

export function summarizeUsage(rows: readonly UsageRow[], since: string): AiUsage {
  const ais = new Map<string, { spentMicro: number; calls: number }>();
  let toolsMicro = 0;
  let computeMicro = 0;
  let otherMicro = 0;
  for (const row of rows) {
    const ai = row.kind === 'chat' ? AI_OF_MODEL.get(row.model) : undefined;
    if (ai) {
      const sum = ais.get(ai) ?? { spentMicro: 0, calls: 0 };
      sum.spentMicro += row.spentMicro;
      sum.calls += row.calls;
      ais.set(ai, sum);
    } else if (row.kind === 'tool' || row.kind === 'avatar') toolsMicro += row.spentMicro;
    else if (row.kind === 'compute') computeMicro += row.spentMicro;
    else otherMicro += row.spentMicro;
  }
  const list = [...ais].map(([key, sum]) => ({ key, ...sum }));
  list.sort((a, b) => b.spentMicro - a.spentMicro);
  return {
    since,
    totalMicro:
      list.reduce((total, ai) => total + ai.spentMicro, 0) + toolsMicro + computeMicro + otherMicro,
    ais: list,
    toolsMicro,
    computeMicro,
    otherMicro,
  };
}
