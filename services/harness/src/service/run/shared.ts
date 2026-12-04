// 运行服务（run-service.ts）分成几块：执行一次运行（execute）、一轮的产出清单和素材（storage）、
// 停止 / 取消 / 重启接管（control）、读产出和过程（outputs）。各块通过同一个 RunContext 互相调用，
// 这里只放它们共用的类型、状态和小工具，免得文件之间循环 import。
import type { Readable } from 'node:stream';
import {
  asksBefore,
  defaultPermissions,
  type ExecutionEnvironment,
  type Permissions,
  type RunBody,
  type RunEventBody,
  type StartRunBody,
  type Workplace,
} from '@oasis/contracts/harness';
import type { ModelCapabilities } from '@oasis/contracts/model-gateway';
import type { Logger, ServiceClient, StreamFile } from '@oasis/service-kit';
import type { AgentConnection, AgentGuide, SandboxPackages } from '../../adapter/dsh.ts';
import type { DeviceHub } from '../../executor/device.ts';
import type { ChangedFile, Executor, Sandbox, WorkspaceFile } from '../../executor/executor.ts';
import type { Run, RunOutcome, RunsRepo } from '../../repo/runs-repo.ts';
import type { Machines } from '../machines.ts';
import type { SandboxFiles } from '../guide.ts';

export interface RunDeps {
  repo: RunsRepo;
  /** 云端沙箱（Docker） */
  executor: Executor;
  /** 连着 Oasis 的用户电脑（桌面版）；没有就只能在云端跑 */
  devices?: DeviceHub;
  modelGateway: ServiceClient;
  /** 取用户上传的素材 */
  canvas: ServiceClient;
  /** 一次运行的素材加起来最多多大 */
  materialsMaxBytes?: number;
  transferTimeoutMs?: number;
  modelBaseUrl: string;
  packages: SandboxPackages;
  /** 读给沙箱里 AI 的平台说明和技能（每轮现读，放进 dsh 的用户目录） */
  guide: () => Promise<AgentGuide>;
  /** 读沙箱里 Oasis 自己的命令和 dsh 组合（每轮现读，按镜像里的位置放）；没给就用镜像里的 */
  sandboxFiles?: () => Promise<SandboxFiles[]>;
  batchEnv?: Record<string, string>;
  maxConcurrent: number;
  /** 显式验收超时；生产调用不设置。 */
  timeoutMs?: number;
  leaseMs?: number;
  keyTtlSeconds?: number;
  /** 沙箱的 CPU 核数（算力按 时长 × 核数 计费） */
  cores: number;
  /** 开工前的 oasis-setup.sh 最多跑多少秒 */
  setupSeconds?: number;
  /** AI 单次回复最多多少 token（握手时交给 dsh）；不给按 dsh 的默认 */
  maxOutputTokens?: number;
  outputMaxBytes?: number;
  /** 一轮做完后，干活的地方空着留多久等下一轮（毫秒）；0 是做完就收 */
  idleMs: { cloud: number; device: number };
  /** 「云端派送」租的云端机器：一轮结束时歇下，删对话、开新话题时删掉 */
  machines?: Pick<Machines, 'release' | 'purge'>;
  serviceName: string;
  logger: Logger;
}

type Status = RunBody['status'];

/** 放进 out/ 的占位文件：保证目录存在且属于沙箱用户，不算产出 */
export const KEEP_FILE = '.oasis-keep';
/** 批次恢复状态、工具的中间文件在 out/ 里，但不是成果。 */
export const isPrivateOutput = (path: string) =>
  path === KEEP_FILE ||
  ['.oasis-batches', '.oasis-tools'].some((dir) => path === dir || path.startsWith(`${dir}/`));

/**
 * 一轮在哪：会话（dsh 的记忆）和工作目录。私聊两个是同一个；群里每个 AI 一份会话，共用群的那一个工作目录
 * （用户 2026-12-05 定），几份会话可以同时各做一轮
 */
export interface Where {
  sessionId: string;
  workspaceId: string;
}
export const whereOf = (row: Pick<Run, 'id' | 'sessionId' | 'placeId'>): Where => {
  const sessionId = row.sessionId ?? row.id;
  return { sessionId, workspaceId: row.placeId ?? sessionId };
};

/** 这个进程里正在执行的一次运行 */
export interface LiveRun {
  readonly abort: AbortController;
  agent?: AgentConnection;
  /** 已交给 dsh 的用户消息条数（含这一轮开头用户说的话） */
  prompts: number;
  /** AI 还没开始（排队、起沙箱、装 dsh）时先到的插话：开头那句交出去后按顺序送 */
  queued: string[];
  /**
   * 开头那句：unsent 还没交（接着原会话时恢复出来的历史不算插话）、sent 交了还没进会话、
   * heard 进了会话。之后根会话里来的用户消息都是插话，事件上标 interjection。
   */
  opening: 'unsent' | 'sent' | 'heard';
  /** 已经开始收尾，不再接受插话 */
  closing: boolean;
  nextSeq: number;
  /** AI 最近说的一句话，结束时作为 summary */
  lastText?: string;
  /** 事件按顺序写库 */
  writes: Promise<void>;
  /** 等着新事件的读取方（events 带 wait 时挂在这里）：写进一条事件、这一轮结束时叫醒 */
  waiters: Set<() => void>;
  /** 被停止时从沙箱里取出的产出 */
  saved?: Promise<Saved>;
  done: Promise<void>;
  sessionId?: string;
  /** 工作目录（群里几份会话共用一个） */
  workspaceId?: string;
  /**
   * 这一轮的步骤里写过、存下的文件（相对工作目录，如 out/图.png）：同一个工作目录里同时有别的轮在做时，
   * 收尾只认这些是这一轮的成果（storage.ts）
   */
  touched: Set<string>;
  suspended?: boolean;
  /** 沙箱起来以后：往工作目录里再放一包文件（没有就是这个执行环境不支持，或沙箱还没起来） */
  put?: (tar: Readable) => Promise<void>;
}

/** 叫醒等着这一轮新事件的读取方 */
export function wake(run: LiveRun): void {
  for (const waiter of [...run.waiters]) waiter();
}

/** 新登记的一次运行（在这个进程里执行） */
export const newLiveRun = (nextSeq: number, where: Where): LiveRun => ({
  abort: new AbortController(),
  prompts: 0,
  queued: [],
  opening: 'unsent',
  closing: false,
  nextSeq,
  writes: Promise.resolve(),
  waiters: new Set(),
  done: Promise.resolve(),
  sessionId: where.sessionId,
  workspaceId: where.workspaceId,
  touched: new Set(),
});

/** 同一个工作目录里还有没有别的轮正在做（群里几个 AI 同时在做） */
export const othersIn = (live: Map<string, LiveRun>, workspaceId: string, runId: string) =>
  [...live.entries()].some(([id, run]) => id !== runId && run.workspaceId === workspaceId);

/** 一轮结束时 out/ 里有什么（清单；文件留在工作目录里），用户电脑上还有项目里改了的文件 */
export interface Saved {
  outputs?: WorkspaceFile[];
  changes?: ChangedFile[];
}

/** 取消、停止、超时、服务关闭时中止运行的原因 */
export class StopRun extends Error {
  readonly status: Status;
  constructor(status: Status, message: string) {
    super(message);
    this.status = status;
  }
}

/** 存下来的产出 → 运行结局里的字段 */
export const savedOutcome = (saved: Saved) => ({
  outputs: saved.outputs?.filter((f) => !isPrivateOutput(f.path)) ?? [],
  ...(saved.changes ? { changes: saved.changes } : {}),
});

/** 这一轮替谁做的：他的电脑、他名下的文件 */
export const personOf = (run: Pick<Run, 'payerId' | 'actorId'>): string =>
  run.actorId ?? run.payerId;

/** resumable：这次运行的持久工作目录还在，可以接着它的会话做 */
export function toRunBody(run: Run, resumable: boolean): RunBody {
  return {
    id: run.id,
    payerId: run.payerId,
    conversationId: run.conversationId,
    sessionId: run.sessionId ?? run.id,
    workspaceId: whereOf(run).workspaceId,
    model: run.model,
    status: run.status,
    resumable,
    error: run.error,
    outputs: run.outputs,
    changes: run.changes,
    summary: run.summary,
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

/**
 * 云端同时开着的沙箱数有上限：按工作目录占名额。一个工作目录里第一轮开始时占一个（满了排队），里面的轮都做完
 * 才让出来；群里别的 AI 在同一个沙箱里同时做，不再占名额、不用排队
 */
export function createPlaces(gate: ReturnType<typeof createGate>) {
  const held = new Map<string, { users: number; slot: Promise<() => void> }>();
  return {
    async enter(workspaceId: string): Promise<() => void> {
      let place = held.get(workspaceId);
      if (!place) {
        place = { users: 0, slot: gate.acquire() };
        held.set(workspaceId, place);
      }
      place.users += 1;
      const entered = place;
      await entered.slot;
      let left = false;
      return () => {
        if (left) return;
        left = true;
        entered.users -= 1;
        if (entered.users > 0) return;
        held.delete(workspaceId);
        void entered.slot.then((release) => release());
      };
    },
  };
}

/** 简单的并发闸门：同时最多 limit 个运行在用沙箱，其余排队。 */
export function createGate(limit: number) {
  let active = 0;
  const waiting: (() => void)[] = [];
  return {
    async acquire(): Promise<() => void> {
      if (active >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
      active += 1;
      return () => {
        active -= 1;
        waiting.shift()?.();
      };
    },
  };
}

type Material = Required<StartRunBody>['materials'][number];

/** 开一轮时定下、接管时照原样用的设置：用户发的文件、这个 AI 的人设、场合、「只用国内模型」、在哪干活和权限 */
interface RunRequest {
  materials: Material[];
  persona: string;
  scene: 'dm' | 'group';
  domesticOnly: boolean;
  /** 用户给这个 AI 定的思考档位；没定就没有 */
  thinking?: NonNullable<StartRunBody['thinking']>;
  workplace: Workplace;
  permissions: Permissions;
}

/** 开一轮的请求 → 这一轮的设置（没给的按默认） */
export function requestOf(body: Omit<StartRunBody, 'prompt'>): RunRequest {
  const workplace = body.workplace ?? { kind: 'cloud' };
  return {
    materials: body.materials ?? [],
    persona: body.persona ?? '',
    scene: body.scene ?? 'dm',
    domesticOnly: body.domesticOnly ?? false,
    ...(body.thinking ? { thinking: body.thinking } : {}),
    workplace,
    permissions: body.permissions ?? defaultPermissions(workplace),
  };
}

/** 给这一轮的临时 Key 带的设置（新签发和改归这一轮都用） */
export const keySettings = (
  runId: string,
  actorId: string | null,
  request: RunRequest,
  ttlSeconds: number,
) => ({
  runId,
  ...(actorId ? { actorId } : {}),
  domesticOnly: request.domesticOnly,
  askPaid: asksBefore('tool', request.workplace, request.permissions),
  noWeb: request.permissions.web === false,
  ttlSeconds,
});

/** 开跑前查到的：模型能力目录和执行环境 */
interface Catalog {
  models: ModelCapabilities[];
  environment?: ExecutionEnvironment;
}

/** 运行服务在这个进程里的状态 */
interface RunState {
  live: Map<string, LiveRun>;
  /** 正在登记新运行的会话（同一会话不能同时开两次运行） */
  sessions: Set<string>;
  /** 用户的停止 / 取消意图（接管期间也要生效） */
  controlRequests: Map<string, 'stop' | 'cancel'>;
  controlWrites: Map<string, Promise<void>>;
  /** 服务正在关闭 */
  closing: boolean;
  /** 云端沙箱的名额（按工作目录占） */
  places: ReturnType<typeof createPlaces>;
}

export interface RunContext {
  deps: RunDeps;
  state: RunState;
  /** 取运行记录；没有就 404 */
  owned(id: string): Promise<Run>;
  /** 对外的运行信息：能不能接着做看持久工作目录还在不在 */
  bodyOf(row: Run): Promise<RunBody>;
  /** 在哪跑：云端沙箱，或这个人的哪台电脑（那台电脑的桌面版没连上时 409 device_offline） */
  executorOf(place: Pick<Run, 'payerId' | 'actorId'> & { workplace?: Workplace | null }): Executor;

  // ---- 执行（execute.ts）
  /** 准入：执行环境就绪、模型在执行目录里（打开了「只用国内模型」的只认国内厂商的模型） */
  admit(executor: Executor, model: string, domesticOnly: boolean): Promise<Catalog>;
  /** 按顺序记一条运行事件 */
  record(
    runId: string,
    run: LiveRun,
    kind: RunEventBody['kind'],
    data: Record<string, unknown>,
  ): void;
  /**
   * 跑完一次运行的整个生命周期；request 是开这一轮时定下的设置；
   * recovering：接管重启前已经开始的运行（工作目录里已有素材）
   */
  execute(
    row: Run,
    request: RunRequest,
    run: LiveRun,
    catalog: Catalog,
    recovering?: boolean,
  ): Promise<void>;
  /** 写下结局 */
  finish(row: Run, outcome: Omit<RunOutcome, 'finishedAt'>): Promise<void>;

  // ---- 搬文件（storage.ts）
  /**
   * 列出这一轮 out/ 的清单。sandbox：正常做完时给，先在里面给 Word、PPT 配一份同名 PDF（画布按它
   * 预览，和下载的样子一致；沙箱要在运行才能转）。
   */
  save(row: Run, sandbox?: Pick<Sandbox, 'exec'>): Promise<Saved>;
  /**
   * 撤回过这份会话后面的一轮：新起的 dsh 握手之前，把它接着的那一轮结束时存的会话记录放回去
   *（那边的记录还停在被撤回的那一轮之后）
   */
  restoreSession(row: Run, sandbox: Pick<Sandbox, 'put'>): Promise<void>;
  /** 用户给的素材：向 canvas 取出来，放到 materials/ 下 */
  materialFiles(materials: Material[], runId: string, ownerId: string): Promise<StreamFile[]>;

  // ---- 控制（control.ts）
  /** 单实例启动接管 */
  recover(): Promise<void>;
}
