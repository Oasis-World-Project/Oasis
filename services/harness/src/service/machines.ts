// 云端机器：用户打开「云端派送」发的事，做它的那一轮里 AI 用 `oasis-tool cloud` 租一台（几档大小见
// contracts/machine.ts），把文件传上去、在上面跑命令、把结果取回来。每一步都是 AI 在会话里跑的命令，
// 人和别的 AI 都看得到。一段对话最多一台：歇着不收钱，接着用；开着时按时长照核数和内存计费（model-gateway）。
// 没有命令在跑、空了 idleMs 就歇下；这一轮结束时没跑完的命令停下、机器歇下；keepMs 没用过、删对话、
// 开新话题时删掉。机器上的命令和输出记在内存里：服务重启后旧命令的结果拿不回来（机器上的文件还在）。
import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { ComputeHold, RunKeyOwner } from '@oasis/contracts/model-gateway';
import {
  MACHINE_SIZES,
  type MachineCommand,
  type MachineSize,
  type MachineState,
} from '@oasis/contracts/machine';
import { HttpError, type Logger, type ServiceClient } from '@oasis/service-kit';
import type { MachineBackend, MachineBox, MachineRun } from '../executor/machine.ts';
import type { Machine, MachinesRepo } from '../repo/machines-repo.ts';
import type { RunsRepo } from '../repo/runs-repo.ts';

/** 一条命令只留最近这么多字的输出 */
const OUTPUT_KEPT = 64 * 1024;
/** 跑完的命令记多久（之后 wait 它就找不到了） */
const FINISHED_KEPT_MS = 3600_000;
/** 歇着：不为哪一轮开着、不计费 */
const RESTING = { runningSince: null, holdCallId: null, runId: null, payerId: null, actorId: null };

/** 用机器的那一轮 */
export interface MachineCaller {
  runId: string;
  conversationId: string;
  payerId: string;
  actorId: string | null;
}

interface Command {
  conversationId: string;
  run: MachineRun;
  output: string;
  /** 已经丢掉的最早那段有多少字 */
  dropped: number;
  exitCode: number | null;
  done: boolean;
  finished: Promise<void>;
}

export function createMachines(deps: {
  repo: MachinesRepo;
  runs: Pick<RunsRepo, 'get'>;
  backend: MachineBackend;
  modelGateway: ServiceClient;
  logger: Logger;
  /** 没有命令在跑多久就歇下 */
  idleMs: number;
  /** 多久没用就删掉 */
  keepMs: number;
  /** 一条命令最多跑多久 */
  commandMaxMs: number;
  /** 一次冻结多长时间的钱；开着超过它就结算这一段、再冻结下一段 */
  holdMs: number;
}) {
  const { repo, backend, logger } = deps;
  const boxes = new Map<string, MachineBox>();
  const commands = new Map<string, Command>();
  const idle = new Map<string, NodeJS.Timeout>();
  /** 同一段对话的机器一次只做一件开关的事（起、叫醒、歇下、删） */
  const locks = new Map<string, Promise<unknown>>();
  const locked = <T>(conversationId: string, work: () => Promise<T>): Promise<T> => {
    const next = (locks.get(conversationId) ?? Promise.resolve()).then(work, work);
    locks.set(
      conversationId,
      next.catch(() => undefined),
    );
    return next;
  };
  const busy = (conversationId: string) =>
    [...commands.values()].some((c) => c.conversationId === conversationId && !c.done);
  const stateOf = (row: Machine, fresh: boolean): MachineState => ({
    size: row.size,
    cores: MACHINE_SIZES[row.size].cores,
    memoryMb: MACHINE_SIZES[row.size].memoryMb,
    fresh,
  });

  /** 结算正在跑的这一段（歇下、删掉、换一轮、续冻结时）；不计费的没有冻结 */
  async function settle(row: Machine, until = new Date()) {
    if (!row.holdCallId || !row.runningSince) return;
    const { cores, memoryMb } = MACHINE_SIZES[row.size];
    await deps.modelGateway.json('POST', `/internal/v1/compute/${row.holdCallId}/settle`, {
      body: {
        cores,
        memoryMb,
        elapsedMs: Math.max(0, until.getTime() - row.runningSince.getTime()),
      },
    });
  }
  /** 为这一轮开始计费：冻结 holdMs 的钱 */
  async function hold(row: Pick<Machine, 'size'>, caller: MachineCaller) {
    const { cores, memoryMb } = MACHINE_SIZES[row.size];
    const { callId } = await deps.modelGateway.json('POST', '/internal/v1/compute', {
      body: {
        runId: caller.runId,
        payerId: caller.payerId,
        ...(caller.actorId ? { actorId: caller.actorId } : {}),
        cores,
        memoryMb,
        purpose: 'machine',
        maxMs: deps.holdMs,
      },
      schema: ComputeHold,
      requestId: caller.runId,
    });
    return {
      runningSince: new Date(),
      holdCallId: callId,
      runId: caller.runId,
      payerId: caller.payerId,
      actorId: caller.actorId,
    };
  }

  function scheduleIdle(conversationId: string) {
    clearTimeout(idle.get(conversationId));
    if (busy(conversationId)) return;
    idle.set(
      conversationId,
      setTimeout(() => {
        idle.delete(conversationId);
        void pause(conversationId).catch((err: unknown) =>
          logger.warn({ err, conversationId }, '云端机器没能歇下'),
        );
      }, deps.idleMs),
    );
  }

  /** 连上这一轮的机器（歇着的叫起来，开始为这一轮计费）；没有就 404 */
  async function wake(caller: MachineCaller): Promise<MachineBox> {
    const box = await locked(caller.conversationId, async () => {
      const row = await repo.get(caller.conversationId);
      if (!row)
        throw new HttpError(404, 'machine_missing', '还没租云端机器：先 oasis-tool cloud start');
      if (row.runningSince && row.runId === caller.runId && boxes.has(row.conversationId))
        return boxes.get(row.conversationId)!;
      // 开着在为别的一轮（或服务重启前的）计费：先结清那一段
      if (row.runningSince) {
        await settle(row);
        await repo.setRunning(row.conversationId, RESTING);
      }
      const opened = await backend.open(row.machineId);
      const held = await hold(row, caller).catch(async (err: unknown) => {
        // 冻结不了（钱不够）就不让它开着
        boxes.delete(row.conversationId);
        await backend.pause(row.machineId).catch(() => undefined);
        throw err;
      });
      boxes.set(row.conversationId, opened);
      await repo.setRunning(row.conversationId, held);
      return opened;
    });
    scheduleIdle(caller.conversationId);
    return box;
  }

  /** 歇下：结算这一段，机器暂停。有命令在跑就不动 */
  async function pause(conversationId: string) {
    await locked(conversationId, async () => {
      const row = await repo.get(conversationId);
      if (!row?.runningSince || busy(conversationId)) return;
      await settle(row);
      boxes.delete(conversationId);
      await backend.pause(row.machineId);
      await repo.setRunning(conversationId, RESTING);
    });
  }

  /** 停下这段对话里在跑的命令 */
  async function killAll(conversationId: string) {
    for (const command of commands.values())
      if (command.conversationId === conversationId && !command.done) {
        await command.run.kill();
        await command.finished;
      }
  }

  async function destroy(conversationId: string) {
    clearTimeout(idle.get(conversationId));
    idle.delete(conversationId);
    await killAll(conversationId);
    await locked(conversationId, async () => {
      const row = await repo.get(conversationId);
      if (!row) return;
      await settle(row).catch((err: unknown) =>
        logger.warn({ err, conversationId }, '云端机器删掉前没能结算'),
      );
      boxes.delete(conversationId);
      await backend.destroy(row.machineId);
      await repo.remove(conversationId);
      for (const [id, command] of commands)
        if (command.conversationId === conversationId) commands.delete(id);
    });
  }

  /** 等这条命令跑完或者到点，给出 from 之后的输出 */
  async function report(id: string, from: number, waitMs: number): Promise<MachineCommand> {
    const command = commands.get(id)!;
    if (!command.done && waitMs > 0)
      await Promise.race([command.finished, new Promise((r) => setTimeout(r, waitMs))]);
    const total = command.dropped + command.output.length;
    const start = Math.max(from, command.dropped);
    return {
      id,
      done: command.done,
      exitCode: command.exitCode,
      output: command.output.slice(start - command.dropped),
      next: total,
      dropped: Math.max(0, command.dropped - from),
    };
  }

  return {
    /** 凭临时 Key 认出是哪一轮：要在做、要是派到云端的 */
    async caller(authorization: string | undefined): Promise<MachineCaller> {
      const { runId } = await deps.modelGateway.json('POST', '/internal/run-keys/authenticate', {
        body: { authorization: authorization ?? '' },
        schema: RunKeyOwner,
      });
      const run = await deps.runs.get(runId);
      if (!run || !['starting', 'running'].includes(run.status))
        throw new HttpError(401, 'invalid_run_key', '运行凭证无效或已过期');
      if (!run.cloud)
        throw new HttpError(
          403,
          'not_cloud',
          '这件事没有派到云端：用户打开「云端派送」发的事，做它的那一轮才能租云端机器',
        );
      return {
        runId,
        conversationId: run.conversationId,
        payerId: run.payerId,
        actorId: run.actorId,
      };
    },

    /** 租一台（这段对话已经有同样大小的就接着用） */
    async start(caller: MachineCaller, size: MachineSize): Promise<MachineState> {
      const created = await locked(caller.conversationId, async () => {
        const row = await repo.get(caller.conversationId);
        if (row && row.size !== size)
          throw new HttpError(
            409,
            'machine_size',
            `这段对话租着一台${MACHINE_SIZES[row.size].label}的机器；要换大小先 oasis-tool cloud stop（上面的文件会删掉）`,
          );
        if (row) return false;
        const machineId = await backend.create(size, caller.conversationId);
        await repo.insert({ conversationId: caller.conversationId, size, machineId });
        logger.info({ conversationId: caller.conversationId, size }, '租了一台云端机器');
        return true;
      });
      await wake(caller);
      return stateOf((await repo.get(caller.conversationId))!, created);
    },

    async write(caller: MachineCaller, path: string, size: number, body: Readable) {
      await (await wake(caller)).write(path, size, body);
    },
    async read(caller: MachineCaller, path: string) {
      const found = await (await wake(caller)).read(path);
      if (!found) throw new HttpError(404, 'machine_file_missing', `机器上没有这个文件：${path}`);
      return found;
    },
    async list(caller: MachineCaller, path: string) {
      const files = await (await wake(caller)).list(path);
      return files.map((file) => ({
        path: path === '.' ? file.path : file.path ? `${path}/${file.path}` : path,
        size: file.size,
      }));
    },

    /** 在机器上起一条命令，等它最多 waitMs */
    async run(caller: MachineCaller, line: string, waitMs: number): Promise<MachineCommand> {
      const box = await wake(caller);
      const id = randomUUID();
      clearTimeout(idle.get(caller.conversationId));
      let finish = () => {};
      const command: Command = {
        conversationId: caller.conversationId,
        run: undefined as unknown as MachineRun,
        output: '',
        dropped: 0,
        exitCode: null,
        done: false,
        finished: new Promise<void>((resolve) => (finish = resolve)),
      };
      commands.set(id, command);
      try {
        command.run = await box.start(line, (text) => {
          command.output += text;
          if (command.output.length > OUTPUT_KEPT) {
            const cut = command.output.length - OUTPUT_KEPT;
            command.output = command.output.slice(cut);
            command.dropped += cut;
          }
        });
      } catch (err) {
        // 没起来就不算在跑（不然机器一直歇不下）
        commands.delete(id);
        scheduleIdle(caller.conversationId);
        throw err;
      }
      const limit = setTimeout(() => {
        command.output += `\n（跑了 ${Math.round(deps.commandMaxMs / 60_000)} 分钟还没完，停下了）\n`;
        void command.run.kill();
      }, deps.commandMaxMs);
      void command.run.done.then((code) => {
        clearTimeout(limit);
        Object.assign(command, { done: true, exitCode: code });
        finish();
        setTimeout(() => commands.delete(id), FINISHED_KEPT_MS).unref();
        void repo.touch(caller.conversationId);
        scheduleIdle(caller.conversationId);
      });
      return report(id, 0, waitMs);
    },
    async poll(caller: MachineCaller, id: string, from: number, waitMs: number) {
      if (commands.get(id)?.conversationId !== caller.conversationId)
        throw new HttpError(
          404,
          'command_missing',
          '找不到这条命令（服务重启过就拿不回它的结果了）：看机器上它写的文件，或者重跑',
        );
      return report(id, from, waitMs);
    },

    stop: (caller: MachineCaller) => destroy(caller.conversationId),

    /** 这一轮结束：没跑完的命令停下，机器歇下 */
    async release(conversationId: string, runId: string) {
      const row = await repo.get(conversationId);
      if (!row || row.runId !== runId) return;
      await killAll(conversationId);
      clearTimeout(idle.get(conversationId));
      idle.delete(conversationId);
      await pause(conversationId);
    },

    /** 删对话、开新话题：机器一起删 */
    purge: destroy,

    /**
     * 定时一遍：服务重启前在跑的（这边已经没有它的命令）结算到最后一次用过之后 idleMs、歇下；开着超过
     * 一次冻结的结算这一段、再冻结；留够了时间没用的删掉。
     */
    async sweep() {
      const now = Date.now();
      for (const listed of await repo.listRunning())
        await locked(listed.conversationId, async () => {
          const row = await repo.get(listed.conversationId);
          if (!row?.runningSince) return;
          if (!boxes.has(row.conversationId)) {
            // 服务重启前在跑的：算到最后一次用过之后 idleMs
            await settle(row, new Date(Math.min(now, row.lastUsedAt.getTime() + deps.idleMs)));
            await backend.pause(row.machineId);
            await repo.setRunning(row.conversationId, RESTING);
          } else if (now - row.runningSince.getTime() > deps.holdMs * 0.8 && row.runId) {
            // 开得久：结算这一段、再冻结下一段；钱不够续了就停下命令、歇下
            await settle(row);
            const held = await hold(row, {
              runId: row.runId,
              conversationId: row.conversationId,
              payerId: row.payerId!,
              actorId: row.actorId,
            }).catch((err: unknown) => {
              logger.warn({ err, conversationId: row.conversationId }, '云端机器续不上冻结，歇下');
              return null;
            });
            if (held) await repo.setRunning(row.conversationId, held);
            else {
              await killAll(row.conversationId);
              boxes.delete(row.conversationId);
              await backend.pause(row.machineId);
              await repo.setRunning(row.conversationId, RESTING);
            }
          }
        }).catch((err: unknown) =>
          logger.warn({ err, conversationId: listed.conversationId }, '云端机器没能结算'),
        );
      for (const row of await repo.listStale(new Date(now - deps.keepMs)))
        await destroy(row.conversationId).catch((err: unknown) =>
          logger.warn({ err, conversationId: row.conversationId }, '云端机器没能删掉'),
        );
    },
  };
}

export type Machines = ReturnType<typeof createMachines>;
