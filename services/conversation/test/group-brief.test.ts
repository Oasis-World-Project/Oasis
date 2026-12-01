// 群里给 AI 的「群里各 AI 是什么」：平台资料里的厂商和型号、档位、标的长处、量过的结果；资料里没有的只写型号。
import { describe, expect, it } from 'vitest';
import { profileOf } from '../src/service/group-brief.ts';

describe('群里各 AI 的资料', () => {
  it('写平台资料里的事实，不替它判断谁强谁弱', () => {
    expect(profileOf('claude', 'anthropic/claude-sonnet-5.5')).toBe(
      'Anthropic 的 Claude Sonnet 5.5（anthropic/claude-sonnet-5.5，均衡档）；标的长处：长文写作、写代码',
    );
    expect(profileOf('qwen', 'qwen/qwen3.8-max-prime')).toContain('；实测：小网页 52 秒');
    expect(profileOf('nobody', 'x/y')).toBe('x/y');
  });
});
