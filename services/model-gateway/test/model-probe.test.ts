// 型号能不能用以实测为准：对话型号真调一次（被拒的记下来），工具型号只看还有没有供应商在跑。
import { CHAT_AIS, TOOL_LINEUP } from '@oasis/contracts/lineup';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import type { ProviderClient } from '../src/adapters/openrouter.ts';
import type { CallOutcome } from '../src/repo/calls-repo.ts';
import { createModelProbe, PLATFORM_PAYER } from '../src/service/model-probe.ts';

const REFUSED = CHAT_AIS[0]!.options[0]!.model;
const GONE = Object.values(TOOL_LINEUP).find((spec) => spec.provider === 'openrouter')!.models[0]!
  .id;

describe('型号试调', () => {
  it('被拒的对话型号、没有供应商的工具型号记成被拒；调通的记成功（平台付费）；工具型号有供应商的不记', async () => {
    const started: { id: string; kind: string; model: string; payerId: string }[] = [];
    const finished = new Map<string, CallOutcome>();
    const provider = {
      chatCompletions: async (body: Record<string, unknown>) =>
        body.model === REFUSED
          ? new Response('{"error":{"message":"The request is prohibited"}}', { status: 403 })
          : Response.json({
              provider: 'Fake',
              usage: { cost: 0.0001, prompt_tokens: 50, completion_tokens: 20 },
              choices: [{ message: { tool_calls: [{ id: 'c' }] } }],
            }),
      modelEndpoints: async (model: string) => (model === GONE ? 0 : 3),
    } as unknown as ProviderClient;
    const probe = createModelProbe({
      provider,
      repo: {
        start: async (call) => void started.push(call as (typeof started)[number]),
        finish: async (id, outcome) => void finished.set(id, outcome),
      },
      logger: pino({ level: 'silent' }),
    });
    const results = await probe();
    const of = (model: string) => results.find((r) => r.model === model)!;
    expect(of(REFUSED)).toMatchObject({ kind: 'chat', ok: false, refused: true });
    expect(of(GONE)).toMatchObject({ kind: 'tool', ok: false, refused: true });
    const fine = results.find((r) => r.kind === 'chat' && r.ok)!;
    expect(fine).toMatchObject({ usedTool: true, costUsd: 0.0001 });

    expect(started.every((call) => call.payerId === PLATFORM_PAYER)).toBe(true);
    const outcomeOf = (model: string) =>
      finished.get(started.find((call) => call.model === model)!.id);
    expect(outcomeOf(REFUSED)).toMatchObject({ status: 'failed', refused: true });
    expect(outcomeOf(GONE)).toMatchObject({ status: 'failed', refused: true });
    expect(outcomeOf(fine.model)).toMatchObject({ status: 'succeeded', upstreamCostMicro: 100 });
    // 工具型号还有供应商在跑的不记：能不能用以真调为准
    expect(started.filter((call) => call.kind === 'tool').map((call) => call.model)).toEqual([
      GONE,
    ]);
  });
});
