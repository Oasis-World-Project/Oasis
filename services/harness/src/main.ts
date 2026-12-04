// harness：Agent 运行时。唯一接触 DeepSeek Harness 的服务（只在 src/adapter/ 里），
// 每份会话起一个沙箱跑 dsh（本机 Docker、租的 E2B，或交给用户电脑上的桌面版跑），模型调用经 model-gateway 计费。
import { fileURLToPath } from 'node:url';
import {
  createDockerApi,
  createPostgres,
  createServiceClient,
  defaultDockerSocket,
  startService,
  type ServiceResource,
} from '@oasis/service-kit';
import { DEVICE_PATHS, SANDBOX_PATHS } from './adapter/dsh.ts';
import { registerMachineRoutes } from './api/machine-routes.ts';
import { registerDevices, registerRoutes } from './api/routes.ts';
import { harnessEnv } from './config.ts';
import { createDeviceHub, type DeviceHub } from './executor/device.ts';
import { createE2bExecutor } from './executor/e2b.ts';
import { createDockerExecutor, type Executor } from './executor/executor.ts';
import { createDockerMachines, type MachineBackend } from './executor/machine.ts';
import { createE2bMachines } from './executor/machine-e2b.ts';
import { createMachinesRepo } from './repo/machines-repo.ts';
import { createRunsRepo } from './repo/runs-repo.ts';
import { loadGuide, loadSandboxFiles } from './service/guide.ts';
import { holdInstanceLock } from './service/instance-lock.ts';
import { createMachines, type Machines } from './service/machines.ts';
import { createRunService, type RunService } from './service/run-service.ts';

/** 给主 AI 的平台说明和技能（每轮现读） */
const GUIDE_DIR = fileURLToPath(new URL('../guide', import.meta.url));
/** 仓库根目录：沙箱里的 oasis-tool 这些命令和 dsh 组合每轮从这里现读 */
const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

let executor: Executor;
/** 「云端派送」租的云端机器开在哪：和沙箱同一处 */
let machineBackend: MachineBackend;
let machines: Machines | undefined;
let devices: DeviceHub | undefined;
let runs: RunService | undefined;
let recoveryTimer: NodeJS.Timeout | undefined;

await startService({
  name: 'harness',
  env: harnessEnv,
  migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
  resources: async (ctx) => {
    const { config } = ctx;
    const postgres = createPostgres(config.DATABASE_URL, ctx.logger);
    // 一台机器只跑一个 harness：占到锁才往下走（接管遗留的运行、开始接活）
    const instanceLock = await holdInstanceLock({
      databaseUrl: config.DATABASE_URL,
      logger: ctx.logger,
    });

    if (config.CLOUD_EXECUTOR === 'e2b') {
      if (!config.E2B_API_KEY || !config.E2B_RUN_API_URL)
        throw new Error('CLOUD_EXECUTOR=e2b 要填 E2B_API_KEY 和 E2B_RUN_API_URL');
      const packageHosts = config.E2B_ALLOW_OUT.split(',')
        .map((host) => host.trim())
        .filter(Boolean);
      executor = createE2bExecutor({
        apiKey: config.E2B_API_KEY,
        template: config.E2B_TEMPLATE,
        timeoutMs: config.E2B_TIMEOUT_SECONDS * 1000,
        allowOut: [new URL(config.E2B_RUN_API_URL).hostname, ...packageHosts],
        workdir: SANDBOX_PATHS.workdir,
        home: SANDBOX_PATHS.dshHome,
        logger: ctx.logger,
      });
      const prefix = config.E2B_MACHINE_TEMPLATE_PREFIX;
      machineBackend = createE2bMachines({
        apiKey: config.E2B_API_KEY,
        templates: {
          standard: `${prefix}-standard`,
          medium: `${prefix}-medium`,
          large: `${prefix}-large`,
        },
        timeoutMs: config.E2B_TIMEOUT_SECONDS * 1000,
        // 机器上不调 Oasis 的接口，只装软件包
        allowOut: packageHosts,
      });
    } else {
      const docker = createDockerApi(config.DOCKER_SOCKET ?? defaultDockerSocket());
      const proxy = config.SANDBOX_EGRESS_PROXY;
      machineBackend = createDockerMachines({
        docker,
        image: config.SANDBOX_IMAGE,
        network: config.SANDBOX_NETWORK,
        pidsLimit: config.SANDBOX_PIDS_LIMIT,
        // 装软件包经出口代理（只放行软件包仓库）
        env: proxy
          ? {
              HTTP_PROXY: proxy,
              HTTPS_PROXY: proxy,
              http_proxy: proxy,
              https_proxy: proxy,
              npm_config_registry: config.SANDBOX_NPM_REGISTRY,
              PIP_INDEX_URL: config.SANDBOX_PIP_INDEX_URL,
              UV_DEFAULT_INDEX: config.SANDBOX_PIP_INDEX_URL,
            }
          : {},
      });
      executor = createDockerExecutor({
        docker,
        image: config.SANDBOX_IMAGE,
        network: config.SANDBOX_NETWORK,
        cpus: config.SANDBOX_CPUS,
        memoryMb: config.SANDBOX_MEMORY_MB,
        pidsLimit: config.SANDBOX_PIDS_LIMIT,
        workdir: SANDBOX_PATHS.workdir,
        sessionsDir: SANDBOX_PATHS.sessions,
        cache: { dir: SANDBOX_PATHS.cache, maxMb: config.SANDBOX_CACHE_MAX_MB },
      });
    }
    // 就绪 = 云端沙箱可用（Docker：镜像和网络都在；E2B：Key 能用）；关闭时先让进行中的运行收尾
    const sandboxes: ServiceResource = {
      name: 'sandboxes',
      ready: () => executor.check(),
      close: async () => {
        clearInterval(recoveryTimer);
        await runs?.stopAll();
        // 进行中的运行（包括用户电脑上的）收好尾再断开电脑，它们会自己重连
        devices?.close();
      },
    };
    return { postgres, instanceLock, sandboxes };
  },
  routes: async (app, { config, resources, logger, name }) => {
    devices = createDeviceHub({ logger, paths: DEVICE_PATHS });
    registerDevices(app, devices);
    const runsRepo = createRunsRepo(resources.postgres.pool);
    const modelGateway = createServiceClient('model-gateway', config.MODEL_GATEWAY_URL, {
      timeoutMs: 10_000,
    });
    machines = createMachines({
      repo: createMachinesRepo(resources.postgres.pool),
      runs: runsRepo,
      backend: machineBackend,
      modelGateway,
      logger,
      idleMs: config.MACHINE_IDLE_SECONDS * 1000,
      keepMs: config.MACHINE_KEEP_HOURS * 3600_000,
      commandMaxMs: config.MACHINE_COMMAND_MAX_SECONDS * 1000,
      holdMs: config.MACHINE_HOLD_MINUTES * 60_000,
    });
    runs = createRunService({
      repo: runsRepo,
      executor,
      devices,
      machines,
      modelGateway,
      canvas: createServiceClient('canvas', config.CANVAS_URL, { timeoutMs: 60_000 }),
      materialsMaxBytes: config.MATERIALS_MAX_BYTES,
      transferTimeoutMs: config.FILE_TRANSFER_TIMEOUT_MS,
      // E2B 的沙箱在公网上：直接调公网的 gateway、直接访问放行的软件包仓库，不经本机的入口和出口代理
      modelBaseUrl: config.E2B_RUN_API_URL ?? config.SANDBOX_MODEL_BASE_URL,
      packages: {
        egressProxy: config.CLOUD_EXECUTOR === 'e2b' ? undefined : config.SANDBOX_EGRESS_PROXY,
        npmRegistry: config.SANDBOX_NPM_REGISTRY,
        pipIndexUrl: config.SANDBOX_PIP_INDEX_URL,
      },
      guide: () => loadGuide(GUIDE_DIR),
      sandboxFiles: () => loadSandboxFiles(REPO_ROOT),
      maxConcurrent: config.MAX_CONCURRENT_RUNS,
      batchEnv: Object.fromEntries(
        Object.entries(config)
          .filter(([key]) => key.startsWith('OASIS_BATCH_'))
          .map(([key, value]) => [key, String(value)]),
      ),
      leaseMs: config.RUN_LEASE_MS,
      keyTtlSeconds: config.RUN_KEY_TTL_SECONDS,
      cores: config.SANDBOX_CPUS,
      setupSeconds: config.SANDBOX_SETUP_SECONDS,
      maxOutputTokens: config.AGENT_MAX_OUTPUT_TOKENS,
      outputMaxBytes: config.OUTPUT_MAX_BYTES,
      idleMs: {
        cloud: config.SANDBOX_IDLE_SECONDS * 1000,
        device: config.DEVICE_IDLE_SECONDS * 1000,
      },
      serviceName: name,
      logger,
    });
    registerRoutes(app, runs);
    registerMachineRoutes(app, machines);
    // 接管上次进程遗留的运行；Docker 暂时不可用也不阻止启动（/ready 会显示 sandboxes 失败）
    await runs.recover().catch((err: unknown) => logger.warn({ err }, '清理遗留运行失败'));
    // 沙箱里装了什么：服务起来就探测好（E2B 要开一个沙箱看），不留到第一轮的时候
    void executor.environment?.().catch((err: unknown) => logger.warn({ err }, '探测执行环境失败'));
    recoveryTimer = setInterval(() => {
      void runs
        ?.recover()
        .catch((err: unknown) => logger.warn({ err }, '运行接管暂未完成，稍后重试'));
      void machines
        ?.sweep()
        .catch((err: unknown) => logger.warn({ err }, '云端机器的定时一遍没做完，稍后再来'));
    }, config.RECOVERY_INTERVAL_MS);
  },
});
