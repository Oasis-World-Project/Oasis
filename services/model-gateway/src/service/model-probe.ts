// 型号能不能用以实测为准：给型号清单里每个对话 AI 的每一档发一次带工具的小请求（每轮全部加起来几美分），
// 工具用的型号（OpenRouter 上的）看还有没有供应商在跑（不花钱；真调一次生图、视频太贵，它们在用的时候被拒
// 会自己记下来、换下一个型号）。结果和平时的调用记在同一张表里（付费人是平台），「最近一次被拒」以此为准：
// harness 开一轮前、工具挑型号时都看它。线上每隔一段时间（MODEL_PROBE_HOURS）和部署后（scripts/live-check.mjs）各跑一次。
import { randomUUID } from 'node:crypto';
import { CHAT_AIS, TOOL_LINEUP } from '@oasis/contracts/lineup';
import type { Logger } from '@oasis/service-kit';
import type { ProviderClient } from '../adapters/openrouter.ts';
import type { CallsRepo } from '../repo/calls-repo.ts';
import { refusedModel } from './metering.ts';

/** 试调记在平台名下（没有用户在付钱） */
export const PLATFORM_PAYER = '00000000-0000-0000-0000-000000000000';

export interface ProbeResult {
  model: string;
  /** 对话 AI 的型号还是工具用的型号 */
  kind: 'chat' | 'tool';
  ok: boolean;
  /** 模型服务拒绝了它（地区、账号、下架） */
  refused: boolean;
  /** 对话型号：按格式调了工具没有 */
  usedTool?: boolean;
  ms: number;
  costUsd?: number;
  detail?: string;
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Write a file',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
    },
  },
];

export function createModelProbe(deps: {
  provider: ProviderClient;
  repo: Pick<CallsRepo, 'start' | 'finish'>;
  logger: Logger;
}) {
  const { provider, repo } = deps;

  async function record(
    kind: 'chat' | 'tool',
    model: string,
    outcome: Parameters<CallsRepo['finish']>[1],
  ) {
    const id = randomUUID();
    await repo.start({ id, kind, payerId: PLATFORM_PAYER, model, requestId: 'probe' });
    await repo.finish(id, { chargedMicro: 0, ...outcome });
  }

  async function chat(model: string): Promise<ProbeResult> {
    const started = Date.now();
    const response = await provider
      .chatCompletions(
        {
          model,
          max_tokens: 400,
          usage: { include: true },
          tools: TOOLS,
          messages: [{ role: 'user', content: '在 out/hello.txt 里写一行「你好」。用工具完成。' }],
        },
        AbortSignal.timeout(60_000),
      )
      .catch((err: unknown) => err as Error);
    const ms = Date.now() - started;
    if (response instanceof Error) {
      // 连不上不是这个型号的问题，不记
      return { model, kind: 'chat', ok: false, refused: false, ms, detail: response.message };
    }
    const text = await response.text().catch(() => '');
    if (!response.ok) {
      const refused = refusedModel(response.status, text);
      const detail = `上游返回 ${response.status}：${text.slice(0, 300)}`;
      await record('chat', model, { status: 'failed', error: detail, refused });
      return { model, kind: 'chat', ok: false, refused, ms, detail };
    }
    const body = JSON.parse(text || '{}') as {
      usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number };
      provider?: string;
      choices?: { message?: { tool_calls?: unknown[] } }[];
    };
    const costUsd = body.usage?.cost;
    await record('chat', model, {
      status: 'succeeded',
      provider: body.provider ?? null,
      promptTokens: body.usage?.prompt_tokens ?? null,
      completionTokens: body.usage?.completion_tokens ?? null,
      upstreamCostMicro: costUsd === undefined ? null : Math.round(costUsd * 1e6),
      costSource: 'provider',
    });
    return {
      model,
      kind: 'chat',
      ok: true,
      refused: false,
      usedTool: Boolean(body.choices?.[0]?.message?.tool_calls?.length),
      ms,
      ...(costUsd === undefined ? {} : { costUsd }),
    };
  }

  async function tool(model: string): Promise<ProbeResult> {
    const started = Date.now();
    const endpoints = await provider.modelEndpoints(model);
    const ms = Date.now() - started;
    if (endpoints === 0) {
      const detail = '目录里已经没有能跑它的供应商';
      await record('tool', model, { status: 'failed', error: detail, refused: true });
      return { model, kind: 'tool', ok: false, refused: true, ms, detail };
    }
    // 还有供应商在跑：能不能用以真调为准，这里不记
    return {
      model,
      kind: 'tool',
      ok: endpoints !== undefined,
      refused: false,
      ms,
      ...(endpoints === undefined ? { detail: '读不到它的供应商列表' } : {}),
    };
  }

  /** 把清单里的型号都试一遍，返回各自的结果 */
  return async function probe(): Promise<ProbeResult[]> {
    const chats = [...new Set(CHAT_AIS.flatMap((ai) => ai.options.map((option) => option.model)))];
    const tools = [
      ...new Set(
        Object.values(TOOL_LINEUP)
          .filter((spec) => spec.provider === 'openrouter')
          .flatMap((spec) => spec.models.map((m) => m.id)),
      ),
    ];
    const results: ProbeResult[] = [];
    // 一个一个来：同时发几十个请求容易被限流，限流不是型号的问题
    for (const model of chats) results.push(await chat(model));
    for (const model of tools) results.push(await tool(model));
    const refused = results.filter((r) => r.refused).map((r) => r.model);
    deps.logger.info(
      {
        tried: results.length,
        refused,
        costUsd: results.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
      },
      '型号试调完了',
    );
    return results;
  };
}
