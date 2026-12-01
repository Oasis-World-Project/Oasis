// E2B 上的云端机器（线上）：每档大小一个模板（pnpm sandbox:e2b 照沙箱镜像的配方建，大小建模板时定）。
// 歇着就是 E2B 的暂停（不收运行费，进程和文件都留着，下次连上接着用）。接口见 machine.ts。
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { MachineSize } from '@oasis/contracts/machine';
import { CommandExitError, Sandbox as Box } from 'e2b';
import {
  killCommand,
  MACHINE_FILE_MAX_BYTES,
  MACHINE_LIST_SCRIPT,
  MACHINE_WORKDIR,
  quote,
  wrapCommand,
  type MachineBackend,
} from './machine.ts';

/** 镜像配方里的环境变量：模板里的 ENV 对 E2B 起的命令不生效（和 e2b.ts 一样先读它） */
const IMAGE_ENV = '/opt/oasis/image-env.sh';
const inside = (path: string) => `${MACHINE_WORKDIR}/${path}`;

export function createE2bMachines(deps: {
  apiKey: string;
  /** 每档大小用哪个模板 */
  templates: Record<MachineSize, string>;
  /** 连续运行多久到点自动暂停（E2B 档位的上限：Hobby 1 小时） */
  timeoutMs: number;
  /** 能访问的域名（软件包仓库）；别的出站一律不通 */
  allowOut: string[];
}): MachineBackend {
  const api = { apiKey: deps.apiKey };
  return {
    async create(size, conversationId) {
      const box = await Box.create(deps.templates[size], {
        ...api,
        timeoutMs: deps.timeoutMs,
        metadata: { oasisComponent: 'harness-machine', oasisConversation: conversationId },
        lifecycle: { onTimeout: 'pause' },
        network: { allowOut: deps.allowOut, denyOut: ['0.0.0.0/0'] },
      });
      return box.sandboxId;
    },
    async open(id) {
      const box = await Box.connect(id, { ...api, timeoutMs: deps.timeoutMs });
      const run = (command: string) =>
        box.commands.run(`. ${IMAGE_ENV}; ${command}`, { user: 'node', timeoutMs: 120_000 });
      const list = async (path: string) =>
        JSON.parse(
          (await run(`node -e ${quote(MACHINE_LIST_SCRIPT)} ${quote(inside(path))}`)).stdout,
        ) as { path: string; size: number }[];
      return {
        async start(command, onOutput) {
          const pidFile = `/tmp/oasis-command-${randomUUID()}`;
          const handle = await box.commands.run(
            `. ${IMAGE_ENV}; ${wrapCommand(command, pidFile)}`,
            {
              background: true,
              user: 'node',
              timeoutMs: 0,
              onStdout: onOutput,
              onStderr: onOutput,
            },
          );
          return {
            done: handle.wait().then(
              (result) => result.exitCode,
              (err: unknown) => (err instanceof CommandExitError ? err.exitCode : null),
            ),
            kill: async () => {
              await run(killCommand(pidFile)).catch(() => undefined);
            },
          };
        },
        async write(path, _size, body) {
          await box.files.write(inside(path), Readable.toWeb(body) as ReadableStream, {
            user: 'node',
          });
        },
        async read(path) {
          const [found] = await list(path);
          if (!found || found.path !== '' || found.size > MACHINE_FILE_MAX_BYTES) return undefined;
          const stream = await box.files.read(inside(path), {
            format: 'stream',
            user: 'node',
            streamIdleTimeoutMs: 0,
          });
          return { size: found.size, content: Readable.fromWeb(stream as never) };
        },
        list,
      };
    },
    async pause(id) {
      await Box.pause(id, api);
    },
    async destroy(id) {
      await Box.kill(id, api);
    },
  };
}
