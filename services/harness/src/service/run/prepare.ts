// 打开对话时把这份会话干活的地方提前备好：起沙箱、放好文件、起 dsh、握手、接上原会话，然后空着留用。
// 第一句话来了直接用（execute.ts 里 hosts.take），不用等它起；起不来在这里就报出来，不等到发话那一刻。
import { randomUUID } from 'node:crypto';
import type { PrepareSessionBody } from '@oasis/contracts/harness';
import { RunKeyCreated } from '@oasis/contracts/model-gateway';
import { HttpError } from '@oasis/service-kit';
import type { Run } from '../../repo/runs-repo.ts';
import type { Hosts, Timings } from './hosts.ts';
import { keySettings, requestOf, type RunContext } from './shared.ts';

/** 接不上原会话时返回 undefined 的那几种：这份会话正有一轮在做，不用备 */
const BUSY = new Set(['continue_unavailable', 'session_advanced']);

export function createPrepare(
  ctx: RunContext,
  hosts: Hosts,
  /** 要接着的那一轮（run-service 里的 continuable：查过同一对话、已结束、同一个地方、工作目录还在） */
  continuable: (body: PrepareSessionBody, runId: string) => Promise<Run>,
) {
  const { deps, state } = ctx;
  /** 备好了返回各段用了多久；不用备（正有一轮在做、已经备好了）返回 undefined */
  return async function prepare(body: PrepareSessionBody): Promise<Timings | undefined> {
    if (state.closing) throw new HttpError(503, 'harness_closing', '执行服务正在重启，请稍后再试');
    const request = requestOf(body);
    const device = request.workplace.kind === 'device';
    const actorId = body.actorId ?? null;
    const executor = ctx.executorOf({
      payerId: body.payerId,
      actorId,
      workplace: request.workplace,
    });
    const catalog = await ctx.admit(executor, body.model, request.domesticOnly);
    const previous = body.continueFrom
      ? await continuable(body, body.continueFrom).catch((err: unknown) => {
          if (err instanceof HttpError && BUSY.has(err.code)) return undefined;
          throw err;
        })
      : undefined;
    if (body.continueFrom && !previous) return undefined;
    const sessionId = previous ? (previous.sessionId ?? previous.id) : body.runId!;
    // 这份会话正有一轮在做、已经备好了：不用备；正在备的等那一个
    const busy =
      state.sessions.has(sessionId) ||
      [...state.live.values()].some((r) => r.sessionId === sessionId);
    if (busy) return undefined;
    if (hosts.has(sessionId)) {
      await hosts.settled(sessionId);
      return undefined;
    }
    const row = {
      id: body.runId ?? randomUUID(),
      sessionId,
      placeId: body.place ?? null,
      payerId: body.payerId,
      actorId,
      conversationId: body.conversationId,
      model: body.model,
      workplace: device ? request.workplace : null,
      continueFrom: previous?.id ?? null,
    } as Run;
    let timings: Timings | undefined;
    await hosts.prepare(sessionId, async () => {
      const fixed = await hosts.fixture(
        row,
        request,
        { ...catalog, environment: await executor.environment?.() },
        false,
      );
      // 这把 Key 先记在这份会话名下，第一轮开始时改归那一轮
      const key = await deps.modelGateway.json('POST', '/internal/run-keys', {
        body: {
          ...keySettings(row.id, actorId, request, deps.keyTtlSeconds ?? 6 * 3600),
          payerId: row.payerId,
          conversationId: row.conversationId,
        },
        requestId: row.id,
        schema: RunKeyCreated,
      });
      const opened = await hosts
        .open({ row, executor, fixed, key, restore: Boolean(row.continueFrom), relay: {} })
        .catch(async (err: unknown) => {
          await deps.modelGateway
            .json('POST', `/internal/run-keys/${key.keyId}/revoke`, { body: {}, requestId: row.id })
            .catch(() => undefined);
          throw err;
        });
      try {
        await ctx.restoreSession(row, opened.host.sandbox);
        const { setup } = await hosts.greet({
          row,
          host: opened.host,
          effort: fixed.effort,
          recovering: false,
          stopped: () => undefined,
          stderr: opened.stderr,
        });
        opened.host.setup = setup;
      } catch (err) {
        await hosts.close(opened.host);
        throw err;
      }
      timings = opened.host.timings;
      hosts.park(opened.host, device ? deps.idleMs.device : deps.idleMs.cloud);
    });
    return timings;
  };
}
