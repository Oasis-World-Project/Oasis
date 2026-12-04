// 执行一轮：排队 → 找这份会话干活的地方（hosts.ts）：空着的还能用就接着用（Key 改归这一轮、放进这一轮
// 带来的文件）；不然签发临时 Key、起沙箱（挂上这个会话的持久工作目录）、放入平台说明、技能和用户发的
// 文件、dsh 握手、接着原会话 → 交用户的话 → 记录事件 → 等这一轮做完（期间可插话）→ 给 Word/PPT 配 PDF、
// 记下 out/ 的清单 → 结算算力 → 写结局。做完的地方留着等下一轮；停下、出错的收掉（销毁沙箱、作废 Key）。
// 依赖暂时不可用时保存原会话，等接管（control.ts）。
import { ExecutionModels, RunKeyCreated } from '@oasis/contracts/model-gateway';
import { HttpError, packStreams } from '@oasis/service-kit';
import { SANDBOX_PATHS, type AgentConnection } from '../../adapter/dsh.ts';
import type { RunOutcome } from '../../repo/runs-repo.ts';
import { startRunLease } from '../run-lease.ts';
import type { Host, Hosts, Relay } from './hosts.ts';
import {
  keySettings,
  personOf,
  savedOutcome,
  StopRun,
  wake,
  whereOf,
  type LiveRun,
  type RunContext,
} from './shared.ts';

/** 服务重启接管时交给 AI 的话：原会话和工作目录已恢复，接着做 */
const RECOVERED = '服务连接中断后已恢复原工作目录和原会话。请从未完成处继续，不重做已有工作。';
/** 单次回复超过上限被截断后，连着让它接着做几次 */
const CUT_OFF_RETRIES = 3;
/** 截断后接着交给它的话：只说发生了什么 */
const cutOffNote = (limit: number | undefined) =>
  `（系统）你上一次回复超过了单次输出上限${limit ? `（${limit} token，思考也算在内）` : ''}，被截断了，截断的那部分没有生效（写了一半的文件、调了一半的工具都没有执行）。请从被截断的地方接着做。`;

/** 一条步骤事件里说到的工作目录里的文件（写、改的那个，命令存下的，长任务做好存下的） */
function touchedBy(data: Record<string, unknown>): string[] {
  const strings = (value: unknown) =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  const jobs = Array.isArray(data.jobs) ? (data.jobs as { files?: unknown }[]) : [];
  return [
    ...(typeof data.path === 'string' ? [data.path] : []),
    ...strings(data.files),
    ...jobs.flatMap((job) => strings(job.files)),
  ];
}

export function createExecution(
  ctx: RunContext,
  hosts: Hosts,
): Pick<RunContext, 'admit' | 'record' | 'execute' | 'finish'> {
  const { deps, state } = ctx;
  const { repo, logger } = deps;
  /** 这个工作目录里最早开始、还在做的那一轮 */
  const earliestIn = (workspaceId: string) =>
    [...state.live.values()].find((other) => other.workspaceId === workspaceId);

  /** 等 dsh 空闲；等待期间又收到追问就接着等，直到没有新消息。 */
  /**
   * 等这一轮做完。单次回复超过上限被截断不算做完：告诉它被截断了、接着做（连着截断太多次才算失败，
   * 免得一直重来）；做完前又送进来的话（插话、接着做）也要等它处理完
   */
  async function settle(run: LiveRun, agent: AgentConnection): Promise<string | undefined> {
    let failure: string | undefined;
    let seen: number;
    let cuts = 0;
    for (;;) {
      seen = run.prompts;
      failure = await agent.waitIdle();
      if (run.abort.signal.aborted) break;
      if (!failure && agent.cutOff()) {
        cuts += 1;
        if (cuts > CUT_OFF_RETRIES) {
          failure = `单次回复连着 ${cuts} 次超过上限被截断`;
          break;
        }
        run.prompts += 1;
        await agent.prompt(cutOffNote(deps.maxOutputTokens));
        continue;
      }
      cuts = 0;
      if (run.prompts === seen) break;
    }
    run.closing = true;
    return failure;
  }

  return {
    // 开一轮的请求里只做当场能定的事（型号在不在目录里、用户的电脑连着没有）；沙箱服务通不通、
    // 里面装了什么是这一轮自己执行时的事，出了问题是这一轮的失败事件，不让发话的请求干等
    async admit(executor, model, domesticOnly) {
      executor.admit?.();
      const listed = async (domestic: boolean) =>
        await deps.modelGateway.json(
          'GET',
          `/internal/v1/models/execution${domestic ? '?domesticOnly=true' : ''}`,
          { schema: ExecutionModels },
        );
      const { models, refused } = await listed(domesticOnly);
      // 这个型号最近一次调用被模型服务拒绝了：开了也是一出手就失败，现在就说清楚
      if (refused.includes(model))
        throw new HttpError(
          409,
          'model_refused',
          '这个 AI 现在用的型号调不通：模型服务拒绝了它（地区、账号受限或型号下架）。在「AI 们」里给它换一档，或换一个 AI',
        );
      const executable = (list: typeof models) => list.some((entry) => entry.id === model);
      if (!executable(models)) {
        // 打开了「只用国内模型」：国外厂商的 AI 暂停，聊天记录都在
        if (domesticOnly && executable((await listed(false)).models))
          throw new HttpError(
            409,
            'model_out_of_scope',
            '已打开「只用国内模型」，这个 AI 是国外厂商的，先暂停（聊天记录都在，在「AI 们」里关掉就能接着聊）',
          );
        if (!models.length)
          throw new HttpError(503, 'model_catalog_unavailable', '模型能力目录尚未就绪，请稍后重交');
        throw new HttpError(422, 'model_unavailable', '模型执行能力缺失或当前不可用：' + model);
      }
      return { models };
    },

    record(runId, run, kind, data) {
      const seq = run.nextSeq++;
      if (kind === 'assistant_text' && !data.parentSessionId) run.lastText = String(data.text);
      // 根会话里的用户消息：开头那句之后来的是插话
      let interjection = false;
      if (kind === 'user_message' && !data.parentSessionId) {
        interjection = run.opening === 'heard';
        if (run.opening === 'sent') run.opening = 'heard';
      }
      const written = interjection ? { ...data, interjection } : data;
      // 步骤里写过、存下的文件：同一个工作目录里同时有别的轮时，收尾按它们认这一轮的成果
      if (kind === 'tool_call' || kind === 'tool_result')
        for (const path of touchedBy(data)) run.touched.add(path);
      run.writes = run.writes
        .then(() => repo.appendEvents(runId, [{ seq, kind, data: written }]))
        .catch((err: unknown) => logger.error({ err, runId, seq }, '写运行事件失败'))
        .then(() => wake(run));
    },

    async execute(row, request, run, catalog, recovering = false) {
      const { id } = row;
      const { sessionId, workspaceId } = whereOf(row);
      // 在用户电脑上跑的不占云端沙箱的名额、不收算力钱
      const device = request.workplace.kind === 'device';
      const idleMs = device ? deps.idleMs.device : deps.idleMs.cloud;
      const executor = ctx.executorOf({ ...row, workplace: request.workplace });
      let release: () => void = () => undefined;
      let host: Host | undefined;
      let keyId: string | undefined;
      let keyRevoked = false;
      let checkpointFailed = false;
      let sandboxEndedAt: number | undefined;
      // 算力计费：开沙箱前冻结，按这一轮用了多久结算（单价为 0 时没有 callId）
      let lease: Awaited<ReturnType<typeof startRunLease>> | undefined;
      const timer = deps.timeoutMs
        ? setTimeout(
            () =>
              run.abort.abort(
                new StopRun(
                  'failed',
                  `运行超时（${Math.round((deps.timeoutMs ?? 0) / 60_000)} 分钟）`,
                ),
              ),
            deps.timeoutMs,
          )
        : undefined;
      const outcome: Omit<RunOutcome, 'finishedAt'> = {
        status: 'failed',
        error: null,
        outputs: [],
        summary: null,
      };
      const unavailable = (error: unknown) => error instanceof HttpError && error.statusCode >= 500;
      const suspend = (error: unknown) => {
        if (run.abort.signal.aborted) return;
        run.suspended = true;
        ctx.record(id, run, 'status', {
          status: 'recovery_wait',
          reason: '执行依赖暂不可用，等待接管',
        });
        logger.warn({ err: error, runId: id }, '依赖中断，保存原会话等待接管');
        run.abort.abort(new StopRun('stopped', '执行依赖暂不可用，进度保留待接管'));
      };
      const revoke = (key: string) =>
        deps.modelGateway.json('POST', `/internal/run-keys/${key}/revoke`, {
          body: {},
          requestId: id,
        });
      try {
        const stopped = () => {
          const reason: unknown = run.abort.signal.reason;
          if (run.abort.signal.aborted)
            throw reason instanceof StopRun ? reason : new StopRun('cancelled', '已取消');
        };
        stopped();
        await repo.update(id, { status: 'starting', error: null });

        const settings = keySettings(id, row.actorId, request, deps.keyTtlSeconds ?? 6 * 3600);
        // 打开对话时提前备的还没备完：等它，备好了下面直接接着用
        await hosts.settled(sessionId);
        const fixed = await hosts.fixture(
          row,
          request,
          { ...catalog, environment: await executor.environment?.() },
          recovering,
        );
        // 接管的一轮不接着用：服务重启后原来的 dsh 已经不在了
        host = recovering ? undefined : await hosts.take(sessionId, fixed.signature);
        // 云端同时开着的沙箱有上限，满了就排队（按工作目录占名额：群里别的 AI 已经在这个沙箱里做，就不用排）。
        // 空着留用的（包括打开对话时备好的）先拿在手里再排：不然排队的时候它到点被收掉，这一轮又得从头起沙箱
        if (!device) release = await state.places.enter(workspaceId);
        stopped();
        if (host) {
          // 接着用：它手里的 Key 改归这一轮；Key 已经过期就收掉，重起一个
          const rebound = await deps.modelGateway
            .json('POST', `/internal/run-keys/${host.keyId}/rebind`, {
              body: settings,
              requestId: id,
            })
            .then(
              () => true,
              (err: unknown) => {
                if (err instanceof HttpError && err.statusCode === 409) return false;
                throw err;
              },
            );
          if (!rebound) {
            logger.info({ runId: id }, '空着留用的那个地方手里的 Key 已经停了，收掉重起');
            await hosts.close(host);
            host = undefined;
          }
        }
        const key = host
          ? undefined
          : await deps.modelGateway.json('POST', '/internal/run-keys', {
              body: { ...settings, payerId: row.payerId, conversationId: row.conversationId },
              requestId: id,
              schema: RunKeyCreated,
            });
        keyId = host?.keyId ?? key?.keyId;
        if (!keyId) throw new Error('没有拿到临时 Key');
        await repo.update(id, { runKeyId: keyId });
        lease = await startRunLease({
          client: deps.modelGateway,
          runId: id,
          payerId: row.payerId,
          ...(row.actorId ? { actorId: row.actorId } : {}),
          keyId,
          keyTtlSeconds: deps.keyTtlSeconds ?? 6 * 3600,
          // 群里几轮同时在一个沙箱里做：沙箱开着的时长只收一份，记在先开始的那一轮上
          cores: device || earliestIn(workspaceId) !== run ? 0 : deps.cores,
          windowMs: deps.leaseMs ?? 5 * 60_000,
          onFailure: (error) => {
            if (unavailable(error)) suspend(error);
            else
              run.abort.abort(new StopRun('stopped', '运行租约续期失败，已停止：' + String(error)));
          },
        });
        stopped();

        const materials = recovering
          ? undefined
          : await ctx.materialFiles(request.materials, id, personOf(row));
        const record: Relay['to'] = (kind, data) => ctx.record(id, run, kind, data);
        let greeting: { setup: string; unsaid: boolean } | undefined;
        let stderr = () => '';
        const reused = Boolean(host);
        if (host) {
          host.relay.to = record;
          if (materials?.length)
            await host.sandbox.put(SANDBOX_PATHS.workdir, packStreams(materials));
        } else if (key) {
          const opened = await hosts.open({
            row,
            executor,
            fixed,
            key,
            restore: recovering || Boolean(row.continueFrom),
            ...(materials ? { materials } : {}),
            relay: { to: record },
          });
          ({ host, stderr } = opened);
        }
        if (!host) throw new Error('没有干活的地方');
        const { sandbox: box, agent } = host;
        run.put = (tar) => box.put(SANDBOX_PATHS.workdir, tar);
        run.abort.signal.addEventListener(
          'abort',
          () => {
            agent.abort(new Error('运行已中止'));
            const reason: unknown = run.abort.signal.reason;
            if (reason instanceof StopRun && reason.status !== 'cancelled') {
              // 停止：先记下已经做出来的东西，再销毁沙箱
              run.saved = box
                .pause()
                .then(() => ctx.save(row))
                .finally(async () => {
                  await box.destroy();
                  sandboxEndedAt ??= Date.now();
                });
            } else {
              void box.destroy();
            }
          },
          { once: true },
        );
        // 沙箱启动期间就被取消或停止了：上面的监听来不及收到，这里补上（finally 会收掉这个地方）
        stopped();
        await repo.update(id, {
          containerId: box.id,
          status: 'running',
          startedAt: row.startedAt ?? new Date(),
        });

        if (!reused) {
          await ctx.restoreSession(row, box);
          greeting = await hosts.greet({
            row,
            host,
            effort: fixed.effort,
            recovering,
            stopped,
            stderr,
          });
        }
        run.prompts += 1;
        run.opening = 'sent';
        await agent.prompt(
          (recovering && !greeting?.unsaid ? RECOVERED : row.prompt) +
            (greeting?.setup ?? host.setup ?? ''),
        );
        host.setup = undefined;
        // 插话排在开头那句后面：AI 还没开始时先到的按顺序送完，之后来的直接送
        while (run.queued.length) {
          run.prompts += 1;
          await agent.prompt(run.queued.shift()!);
        }
        run.agent = agent;
        const failure = await settle(run, agent);
        stopped();

        const saved = await ctx.save(row, box);
        Object.assign(outcome, {
          status: failure ? 'failed' : 'succeeded',
          error: failure ?? null,
          ...savedOutcome(saved),
        });
      } catch (err) {
        if (unavailable(err)) suspend(err);
        const stop = err instanceof StopRun ? err : run.abort.signal.reason;
        if (stop instanceof StopRun) {
          Object.assign(outcome, { status: stop.status, error: stop.message });
          if (run.saved) {
            const saved = await run.saved.catch((saveErr: unknown) => {
              checkpointFailed = true;
              logger.warn({ err: saveErr, runId: id }, '停止时没能列出产出');
              outcome.error = '已停止，但没能列出已经做出的文件（文件还在工作目录里）';
              return {};
            });
            Object.assign(outcome, savedOutcome(saved));
          }
        } else {
          logger.error({ err, runId: id }, '运行失败');
          outcome.error = err instanceof Error ? err.message : String(err);
        }
      } finally {
        if (host && outcome.status === 'failed' && !run.abort.signal.aborted) {
          const box = host.sandbox;
          await box
            .pause()
            .then(() => ctx.save(row))
            .then((saved) => Object.assign(outcome, savedOutcome(saved)))
            .catch((err: unknown) => logger.warn({ err, runId: id }, '失败时保存进度失败'));
        }
        clearTimeout(timer);
        run.closing = true;
        outcome.summary = run.lastText ?? null;
        // 做完了、dsh 还好好的：留着等这份会话的下一轮；别的情况（停下、出错、等接管）收掉
        const parked = Boolean(
          host &&
          idleMs > 0 &&
          outcome.status === 'succeeded' &&
          !run.abort.signal.aborted &&
          host.agent.alive(),
        );
        if (host && parked) hosts.park(host, idleMs);
        else if (host && (await hosts.stop(host))) sandboxEndedAt ??= Date.now();
        const endedAt = sandboxEndedAt ?? Date.now();
        if (run.suspended && sandboxEndedAt !== undefined)
          ctx.record(id, run, 'status', {
            status: 'suspended',
            endedAt: new Date(endedAt).toISOString(),
            cores: deps.cores,
            keyId: keyId ?? null,
          });
        const settlement = lease
          ?.close(endedAt, !host || parked || sandboxEndedAt !== undefined)
          .catch((err: unknown) => logger.warn({ err, runId: id }, '算力租约结算失败'));
        if (outcome.status !== 'succeeded' && !run.suspended) {
          await deps.modelGateway
            .json('POST', `/internal/v1/tools/runs/${id}/cancel`, {
              body: {},
              requestId: id,
              headers: { 'x-oasis-payer-id': row.payerId },
            })
            .catch((err: unknown) =>
              logger.warn({ err, runId: id }, '长任务取消意图写入失败，费用仍需核对'),
            );
        }
        if (keyId && !parked) {
          await revoke(keyId)
            .then(() => {
              keyRevoked = true;
            })
            .catch((err: unknown) =>
              logger.warn({ err, runId: id }, '作废临时 Key 失败，等它过期'),
            );
        }
        await settlement;
        release();
      }
      await run.writes;
      const control = state.controlRequests.get(id);
      if (control) {
        run.suspended = false;
        outcome.status = control === 'cancel' ? 'cancelled' : 'stopped';
        if (!checkpointFailed) outcome.error = control === 'cancel' ? '已取消' : '已停止';
      }
      if (run.suspended) {
        await repo.update(id, {
          status: 'queued',
          containerId: null,
          // 撤销失败时保留旧 Key 标识，接管须先真正作废它再发新凭证。
          runKeyId: keyRevoked ? null : (keyId ?? row.runKeyId),
          outputs: outcome.outputs,
          summary: outcome.summary,
        });
      } else await ctx.finish(row, outcome);
      state.live.delete(id);
      wake(run);
    },

    async finish(row, outcome) {
      // 云端机器先停下这一轮没跑完的命令、歇下（歇着不收钱）、结清：这一轮算完时花费里已有它开着的时长
      if (row.cloud)
        await deps.machines
          ?.release(row.conversationId, row.id)
          .catch((err: unknown) => logger.warn({ err, runId: row.id }, '云端机器没能歇下'));
      await repo.finish(row.id, { ...outcome, finishedAt: new Date() });
      state.controlRequests.delete(row.id);
      logger.info(
        { runId: row.id, status: outcome.status, outputs: outcome.outputs.length },
        '运行结束',
      );
    },
  };
}
