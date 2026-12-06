// 每一次上游调用（聊天、决策、工具、算力）共用的计量步骤：冻结额度并登记 → 按实际花费结算，或失败退回。
// 对话里一轮的花费按调用记录里的 run_id 汇总（runSpend）。
import { randomUUID } from 'node:crypto';
import { HoldResult, SettleResult } from '@oasis/contracts/billing';
import { HttpError, type Logger, type ServiceClient } from '@oasis/service-kit';
import type { CallKind, CallsRepo } from '../repo/calls-repo.ts';
import type { CostSource, Usage } from './pricing.ts';
import { summarizeUsage } from './usage.ts';

/**
 * 谁在调用、钱算在哪：付费人，以及（沙箱里的 agent 调用时）所属的对话和这一轮；
 * domesticOnly：这一轮开始时用户打开了「只用国内模型」；askPaid：花钱的工具要先问用户；
 * noWeb：用户关了这段对话的联网搜索；
 * autoAllow：用户这一轮点过「以后都允许」的确认种类；
 * issuedAt：这把运行 Key 是什么时候发的（ISO 时间）——删对话、清空对话的围栏按它分先后（tool-jobs-repo 的 fenced）。
 */
export interface Caller {
  /** 花哪个账户的钱：个人的账户号是用户 ID，群的金库是群的 ID */
  payerId: string;
  /** 花金库的钱时：是谁叫 AI 花的 */
  actorId?: string;
  runId?: string;
  conversationId?: string;
  issuedAt?: string;
  domesticOnly?: boolean;
  askPaid?: boolean;
  noWeb?: boolean;
  autoAllow?: ('command' | 'tool')[];
}

export interface MeteredCall {
  id: string;
  holdId: string;
  requestId: string;
  model: string;
  kind: CallKind;
  caller: Caller;
}

/** 模型服务拒绝了这个型号（见 refusedModel） */
export const MODEL_REFUSED = 'model_refused';

/**
 * 平台在供应商那边的额度不够：账户余额不够时 OpenRouter 回 402，API Key 的花费上限用完时回 403
 * （`limit_source: openrouter_key_limit`，2026-11-06 实测）。不是用户的余额，稍后再试也不会好。
 */
function outOfCredits(status: number, detail: string): boolean {
  const text = detail.toLowerCase();
  return status === 402 || (status === 403 && /key_limit|key limit/.test(text));
}

/**
 * 模型服务拒绝了这个型号，不是这一次碰巧失败：403（地区、账号受限；花费上限用完的另算）、404（没有能跑
 * 它的供应商，下架了）。按状态码认，不按报错原文：原文 OpenRouter 说换就换（2026-10 是「not available in
 * your region」，2026-11-28 线上是「violation of provider Terms Of Service」）
 */
export const refusedModel = (status: number, detail: string) =>
  (status === 403 && !outOfCredits(status, detail)) || status === 404;

/** 把上游拒绝的原因归成几类，让用户看到能照着做的提示；细节只进日志和调用记录。 */
export function upstreamError(status: number, detail: string): HttpError {
  if (refusedModel(status, detail)) {
    return new HttpError(
      502,
      MODEL_REFUSED,
      '这个型号现在调不通：模型服务拒绝了它（地区、账号受限或型号下架）',
    );
  }
  if (status === 429) {
    return new HttpError(503, 'provider_busy', '模型服务现在太忙，请稍后再试');
  }
  // 由管理员充值或调高 Key 的上限；按 402 交出去，调用方不必重试
  if (outOfCredits(status, detail)) {
    return new HttpError(
      402,
      'provider_credits',
      '平台在模型服务商那边的额度不够了（不是你的余额），请管理员充值或调高 API Key 的额度上限',
    );
  }
  return new HttpError(502, 'provider_error', '模型服务返回了错误，请稍后再试');
}

/** 连接还没建立就失败的错误码：请求根本没发出去，等网络恢复后原样重发不会重复扣费或重复执行 */
const NOT_CONNECTED = new Set([
  'UND_ERR_CONNECT_TIMEOUT',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ENETDOWN',
]);

/** 这个错误是不是「连不上」（沿 cause 和多地址尝试的 errors 往下找） */
export function notConnected(err: unknown, depth = 0): boolean {
  if (!err || typeof err !== 'object' || depth > 6) return false;
  const { code, name, cause, errors } = err as {
    code?: unknown;
    name?: unknown;
    cause?: unknown;
    errors?: unknown;
  };
  if (name === 'AbortError') return false;
  if ((typeof code === 'string' && NOT_CONNECTED.has(code)) || name === 'ConnectTimeoutError')
    return true;
  if (Array.isArray(errors) && errors.some((e) => notConnected(e, depth + 1))) return true;
  return notConnected(cause, depth + 1);
}

/** 没收尾的调用的收尾原因 */
const STALE_ERROR = '调用没有收尾（网关中途重启或连接中断），冻结已退回，没有扣费';

export function createMeter(deps: {
  billing: ServiceClient;
  repo: CallsRepo;
  logger: Logger;
  /**
   * 网络短暂断开时最多等多久（2026-11-05 用户决定：活只因用户停止或网络长时间连不上而停）。
   * 只对请求没发出去的「连不上」生效；超过这么久仍连不上才报错，这一轮停下，用户再说一句接着做。
   */
  reconnectMs?: number;
  sleep?: (ms: number) => Promise<void>;
}) {
  const { billing, repo, logger } = deps;
  const reconnectMs = deps.reconnectMs ?? 10 * 60_000;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  async function release(call: MeteredCall, error: string, refused = false): Promise<void> {
    await billing
      .json('POST', `/internal/holds/${call.holdId}/release`, {
        body: {},
        requestId: call.requestId,
      })
      .catch((err: unknown) =>
        logger.error({ err, holdId: call.holdId }, '退回冻结失败，等待过期自动回收'),
      );
    await repo.finish(call.id, { status: 'failed', error, chargedMicro: 0, refused });
  }

  return {
    async renew(call: MeteredCall) {
      await billing.json('POST', `/internal/holds/${call.holdId}/renew`, {
        body: { ttlMs: 6 * 3600000 },
        requestId: call.requestId,
      });
    },
    /** 在当前网络用不了的模型：最近一次聊天调用因为地区限制被上游拒绝、之后没再成功过 */
    refusedModels: () => repo.refusedModels(),
    /** 从调用记录算出的工具典型用量，工具目录估价和预计用时用 */
    typicalUsage: () => repo.typicalUsage(),
    /** 这个人现在同时在做的这些工具（从 since 起开始、还没做完的），按工具数 */
    runningTools: (payerId: string, tools: string[], since: Date) =>
      repo.runningTools(payerId, tools, since),
    /** 对话里一轮已经结算的花费和用过的工具 */
    runSpend: (runId: string, payerId: string) => repo.runSpend(runId, payerId),
    /** 一个人从 since 起叫 AI 们花了多少，按 AI 分开（首页的「AI 用量」） */
    usage: async (payerId: string, since: string) =>
      summarizeUsage(await repo.usage(payerId, new Date(since)), since),
    /** 各型号最近 30 天的实测（每秒输出、含缓存的实际单价、上游出错的比例） */
    measured: () => repo.measured(new Date(Date.now() - 30 * 24 * 3600_000)),

    /** 没产生费用就失败了（如长任务在供应商那边失败）：退回冻结，记下原因 */
    fail: release,

    /**
     * 收尾没收尾的调用：网关中途重启时，在途的聊天、决策请求既没结算也没退回，调用记录一直停在「运行中」，
     * 冻结要等过期才回收（2026-11-08 两条）。开始超过 olderThanMs 的，退回冻结、记为失败、不扣费。
     * 冻结早就过期了，这时已经结算不了，只能按没扣费收尾。
     */
    async sweepStale(olderThanMs: number): Promise<number> {
      const stale = await repo.staleRunning(new Date(Date.now() - olderThanMs));
      for (const row of stale) {
        if (!row.holdId) {
          await repo.finish(row.id, { status: 'failed', error: STALE_ERROR, chargedMicro: 0 });
          continue;
        }
        await release(
          {
            id: row.id,
            holdId: row.holdId,
            requestId: row.requestId ?? row.id,
            model: row.model,
            kind: row.kind,
            caller: { payerId: row.payerId },
          },
          STALE_ERROR,
        );
      }
      if (stale.length)
        logger.warn({ count: stale.length }, '收尾了没收尾的模型调用（冻结已退回，不扣费）');
      return stale.length;
    },

    /** 冻结额度并登记调用。额度不够时 billing 返回 402，调用方应直接把错误交出去、不调上游。 */
    async hold(input: {
      caller: Caller;
      kind: CallKind;
      model: string;
      /** 工具调用：哪个工具 */
      tool?: string;
      amountMicro: number;
      maxCostMicro?: number;
      requestId: string;
      /** 冻结多久没结算就自动退回（长任务要更久）；不给用 billing 的默认 */
      ttlMs?: number;
    }): Promise<MeteredCall> {
      if (input.maxCostMicro !== undefined && input.amountMicro > input.maxCostMicro) {
        throw new HttpError(
          400,
          'call_budget_exceeded',
          '本次预计冻结金额超过单次预算，未调用供应商',
        );
      }
      const id = randomUUID();
      const { holdId } = await billing.json('POST', '/internal/holds', {
        body: {
          userId: input.caller.payerId,
          ...(input.caller.actorId ? { actorId: input.caller.actorId } : {}),
          amountMicro: input.amountMicro,
          reason: 'model_call',
          ref: `call:${id}`,
          ...(input.ttlMs ? { ttlMs: input.ttlMs } : {}),
        },
        requestId: input.requestId,
        schema: HoldResult,
      });
      await repo.start({
        id,
        kind: input.kind,
        payerId: input.caller.payerId,
        runId: input.caller.runId ?? null,
        conversationId: input.caller.conversationId ?? null,
        model: input.model,
        tool: input.tool ?? null,
        requestId: input.requestId,
        holdId,
      });
      return {
        id,
        holdId,
        requestId: input.requestId,
        model: input.model,
        kind: input.kind,
        caller: input.caller,
      };
    },

    /**
     * 调上游。网络短暂断开（请求没发出去）时等网络恢复后原样重发同一请求，调用方只是多等一会儿；
     * 长时间连不上、或还没产生费用就被拒绝时退回冻结，并抛出给调用方看的错误。
     */
    async callUpstream(call: MeteredCall, request: () => Promise<Response>): Promise<Response> {
      let response: Response;
      const started = Date.now();
      for (let attempt = 1; ; attempt += 1) {
        try {
          response = await request();
          break;
        } catch (err) {
          const waitedMs = Date.now() - started;
          if (notConnected(err) && waitedMs < reconnectMs) {
            const delayMs = Math.min(30_000, 2_000 * 2 ** Math.min(attempt - 1, 4));
            logger.warn(
              { err, model: call.model, attempt, waitedMs, delayMs },
              '连不上模型服务商：请求没发出去，等网络恢复后重发同一请求',
            );
            await sleep(delayMs);
            continue;
          }
          await release(call, `上游连接失败：${String(err)}`);
          throw new HttpError(503, 'provider_unavailable', '模型服务暂时连不上', { cause: err });
        }
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => '')).slice(0, 500);
        await release(
          call,
          `上游返回 ${response.status}：${detail}`,
          refusedModel(response.status, detail),
        );
        logger.warn({ status: response.status, detail, model: call.model }, '上游拒绝了请求');
        throw upstreamError(response.status, detail);
      }
      return response;
    },

    /** 按实际花费结算（多冻结的部分退回），并记下用量和花费来源；模型调用还记下是哪家答的、发出去多少字符。 */
    async settle(
      call: MeteredCall,
      cost: { costMicro: number; source: CostSource },
      usage: Usage | undefined,
      error?: string,
      sent?: { provider?: string; inputChars?: number },
    ): Promise<boolean> {
      const previous = await repo.get(call.id);
      if (previous?.chargedMicro !== null && previous?.chargedMicro !== undefined)
        return previous.upstreamCostMicro === cost.costMicro;
      let chargedMicro: number | null = null;
      try {
        ({ chargedMicro } = await billing.json('POST', `/internal/holds/${call.holdId}/settle`, {
          body: {
            costMicro: cost.costMicro,
            detail: { model: call.model, callId: call.id, costSource: cost.source },
          },
          requestId: call.requestId,
          schema: SettleResult,
        }));
      } catch (err) {
        logger.error(
          { err, holdId: call.holdId, costMicro: cost.costMicro },
          '结算失败，冻结将过期退回',
        );
      }
      await repo.finish(call.id, {
        status: error ? 'failed' : 'succeeded',
        error: error ?? null,
        promptTokens: usage?.prompt_tokens ?? null,
        completionTokens: usage?.completion_tokens ?? null,
        cachedTokens: usage?.prompt_tokens_details?.cached_tokens ?? null,
        cacheWriteTokens: usage?.prompt_tokens_details?.cache_write_tokens ?? null,
        provider: sent?.provider ?? null,
        inputChars: sent?.inputChars ?? null,
        upstreamCostMicro: cost.costMicro,
        chargedMicro,
        costSource: cost.source,
      });
      return chargedMicro !== null;
    },
  };
}

export type Meter = ReturnType<typeof createMeter>;
