// 首页「AI 用量」：调用记录按种类和型号汇总好之后的分账——聊天按 AI 分开，工具、算力、其他各一笔。
import { CHAT_AIS } from '@oasis/contracts/lineup';
import { describe, expect, it } from 'vitest';
import { summarizeUsage } from '../src/service/usage.ts';

const SINCE = '2026-12-01T00:00:00+08:00';
const [first, second] = CHAT_AIS;
const modelOf = (index: number, ai = first!) => ai.options[index]?.model ?? ai.options[0]!.model;

describe('AI 用量', () => {
  it('同一个 AI 的几档合在一起，花得多的排前面；工具、算力、其他另算，总数是全部加起来', () => {
    const usage = summarizeUsage(
      [
        { kind: 'chat', model: modelOf(0), calls: 3, spentMicro: 1_000 },
        { kind: 'chat', model: modelOf(1), calls: 2, spentMicro: 500 },
        { kind: 'chat', model: modelOf(0, second), calls: 10, spentMicro: 9_000 },
        { kind: 'tool', model: 'bytedance-seed/seedream-5-0-pro', calls: 1, spentMicro: 40_000 },
        { kind: 'avatar', model: 'liveavatar', calls: 1, spentMicro: 2_000 },
        { kind: 'compute', model: 'e2b', calls: 4, spentMicro: 300 },
        { kind: 'decision', model: 'jev', calls: 9, spentMicro: 20 },
        { kind: 'chat', model: 'someone/retired-model', calls: 1, spentMicro: 7 },
      ],
      SINCE,
    );
    expect(usage.ais).toEqual([
      { key: second!.key, spentMicro: 9_000, calls: 10 },
      { key: first!.key, spentMicro: 1_500, calls: 5 },
    ]);
    expect(usage.toolsMicro).toBe(42_000);
    expect(usage.computeMicro).toBe(300);
    expect(usage.otherMicro).toBe(27);
    expect(usage.totalMicro).toBe(9_000 + 1_500 + 42_000 + 300 + 27);
    expect(usage.since).toBe(SINCE);
  });

  it('还没花过钱：都是 0，没有 AI', () => {
    expect(summarizeUsage([], SINCE)).toEqual({
      since: SINCE,
      totalMicro: 0,
      ais: [],
      toolsMicro: 0,
      computeMicro: 0,
      otherMicro: 0,
    });
  });
});
