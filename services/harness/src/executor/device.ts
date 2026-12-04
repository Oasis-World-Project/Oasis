// 用户自己的电脑当执行环境：桌面版经 gateway 连上来（WebSocket，协议见 @oasis/contracts/device），
// harness 让它在用户选的项目文件夹里起 dsh。接口和 Docker 执行器一样：起进程、标准输入输出、
// 放文件取文件、结束；会话（dsh 的家目录）在那台电脑上，按会话分开放。只用这个人自己连上来的电脑。
// 协议里的 runId 是起这个 dsh 的那一轮：同一份会话后面几轮接着用它，输入输出仍按这个号走。
// 连接只在这个进程里（多实例部署时要按用户把连接和运行放到同一个实例上）。
import { randomUUID } from 'node:crypto';
import { PassThrough, Readable, Writable } from 'node:stream';
import { DeviceMessage, type HarnessMessage } from '@oasis/contracts/device';
import { DEVICE_OFFLINE, type Workplace } from '@oasis/contracts/harness';
import { HttpError, readLimited, type Logger } from '@oasis/service-kit';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import type { Executor, Sandbox } from './executor.ts';

type DeviceWorkplace = Extract<Workplace, { kind: 'device' }>;

/** 等桌面版回话最多多久；起 dsh 时第一次要在那台电脑上装 dsh（约 3 分钟），给足时间 */
const REPLY_MS = 60_000;
const START_MS = 15 * 60_000;
/** 隔多久确认一次连接还活着（中间的代理会断开长时间没动静的连接） */
const PING_MS = 25_000;
/** 一次交给电脑或从电脑取回的文件最多多大 */
const FILES_MAX_BYTES = 512 * 1024 * 1024;
/** 一轮做到一半电脑断开：这一轮停下，会话还在那台电脑上，下一轮接着做 */
const DISCONNECTED =
  '你的电脑断开了（桌面版关了或断网），这一轮停在这里；打开桌面版后说「继续」接着做';

/** 电脑列回来的文件清单 */
const WorkspaceFiles = z.array(
  z.object({
    path: z.string().min(1).max(2000),
    size: z.number().int().nonnegative(),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }),
);
/** 项目里改了的文件：只有路径和大小 */
const ChangedFiles = z.array(
  z.object({ path: z.string().min(1).max(2000), size: z.number().int().nonnegative() }),
);

type Reply = Extract<DeviceMessage, { type: 'reply' }>;
interface DeviceRun {
  workspaceId: string;
  stdout: PassThrough;
  stderr: PassThrough;
  notify?: (status: string) => void;
}
interface Connection {
  socket: WebSocket;
  problem: string | null;
  replies: Map<string, (reply: Reply) => void>;
  runs: Map<string, DeviceRun>;
}

export function createDeviceHub(deps: {
  logger: Logger;
  /** 沙箱里的目录 → 电脑上的位置（{project}、{home} 由桌面版换成实际的），长的在前 */
  paths: [sandbox: string, device: string][];
}) {
  const connections = new Map<string, Connection>();
  const keyOf = (userId: string, deviceId: string) => `${userId}:${deviceId}`;

  function toDevice(path: string): string {
    for (const [from, to] of deps.paths)
      if (path === from || path.startsWith(`${from}/`)) return to + path.slice(from.length);
    throw new Error(`电脑上没有对应的位置：${path}`);
  }

  /** 交给电脑的文件包：base64 */
  const encode = async (tar: Buffer | Readable) =>
    (Buffer.isBuffer(tar) ? tar : await readLimited(tar, FILES_MAX_BYTES)).toString('base64');

  function send(connection: Connection, message: HarnessMessage) {
    connection.socket.send(JSON.stringify(message));
  }

  async function ask(
    connection: Connection,
    message: HarnessMessage & { id: string },
    timeoutMs = REPLY_MS,
  ): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        connection.replies.delete(message.id);
        reject(new HttpError(504, 'device_timeout', '你的电脑没有回应，稍后再试'));
      }, timeoutMs);
      connection.replies.set(message.id, (reply) => {
        clearTimeout(timer);
        connection.replies.delete(message.id);
        resolve(reply);
      });
      send(connection, message);
    });
  }

  async function read(connection: Connection, folder: string, workspaceId: string, path: string) {
    const reply = await ask(connection, {
      type: 'read',
      id: randomUUID(),
      folder,
      workspaceId,
      path: toDevice(path),
    });
    return reply.ok && reply.data ? Readable.from([Buffer.from(reply.data, 'base64')]) : undefined;
  }

  function attach(socket: WebSocket, userId: string, deviceId: string) {
    const key = keyOf(userId, deviceId);
    connections.get(key)?.socket.close(4000, '这台电脑又连上来了，旧的连接不用了');
    const connection: Connection = { socket, problem: null, replies: new Map(), runs: new Map() };
    connections.set(key, connection);
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, PING_MS);
    socket.on('pong', () => (alive = true));
    socket.on('message', (raw) => {
      let message: DeviceMessage;
      try {
        message = DeviceMessage.parse(JSON.parse(String(raw)));
      } catch (err) {
        deps.logger.warn({ err, deviceId }, '电脑发来的消息看不懂，丢掉');
        return;
      }
      const run = 'runId' in message ? connection.runs.get(message.runId) : undefined;
      if (message.type === 'hello') {
        connection.problem = message.problem;
        deps.logger.info(
          { deviceId, platform: message.platform, problem: message.problem },
          '电脑连上了',
        );
      } else if (message.type === 'reply') connection.replies.get(message.id)?.(message);
      else if (message.type === 'stdout') run?.stdout.write(message.data);
      else if (message.type === 'stderr') run?.stderr.write(message.data);
      else if (message.type === 'progress') run?.notify?.(message.status);
      else if (message.type === 'exit' && run) {
        connection.runs.delete(message.runId);
        // 退出码记进 stderr：起不来时报错里看得到
        run.stderr.write(`（dsh 退出了，退出码 ${message.code ?? '无（被结束）'}）`);
        run.stdout.end();
        run.stderr.end();
      }
    });
    socket.on('close', () => {
      clearInterval(heartbeat);
      if (connections.get(key) === connection) connections.delete(key);
      for (const run of connection.runs.values()) {
        run.stdout.destroy(new Error(DISCONNECTED));
        run.stderr.end();
      }
      connection.runs.clear();
      for (const answer of connection.replies.values())
        answer({ type: 'reply', id: '', ok: false, error: DISCONNECTED });
      deps.logger.info({ deviceId }, '电脑断开了');
    });
  }

  /**
   * 这个人这台电脑、这个项目文件夹上的执行器（电脑没连上时报 409 device_offline）。
   * others：是别人在用这个人的电脑（群里的活都在建群的人选的文件夹里做）
   */
  function executor(userId: string, workplace: DeviceWorkplace, others = false): Executor {
    const { deviceId, folder } = workplace;
    const connected = () => {
      const connection = connections.get(keyOf(userId, deviceId));
      if (!connection)
        throw new HttpError(
          409,
          DEVICE_OFFLINE,
          others
            ? '群的文件夹在建群的人的电脑上，那台电脑没连上 Oasis：等他打开 Oasis 桌面版再发'
            : '你的电脑没连上 Oasis：在那台电脑上打开 Oasis 桌面版（登录同一个账号），再发一次',
        );
      return connection;
    };
    const answer = async (message: HarnessMessage & { id: string }) => {
      const reply = await ask(connected(), message);
      if (!reply.ok && reply.error) throw new HttpError(502, 'device_failed', reply.error);
      return reply.ok;
    };
    const admit = () => {
      const { problem } = connected();
      if (problem) throw new HttpError(409, 'device_unready', problem);
    };
    return {
      async check() {
        admit();
      },
      admit,
      async start(spec) {
        // 电脑上按会话分开的是 dsh 的家目录；工作目录就是项目文件夹（群里几份会话共用它）
        const home = spec.sessionId ?? spec.workspaceId;
        const connection = connected();
        const run: DeviceRun = {
          workspaceId: home,
          stdout: new PassThrough({ encoding: 'utf8' }),
          stderr: new PassThrough({ encoding: 'utf8' }),
          ...(spec.notify ? { notify: spec.notify } : {}),
        };
        // 电脑上的每个 dsh 进程一个新号（不用这一轮的号）：打开对话时备好的那个和第一轮是同一个运行号，
        // 设置变了要收掉重起时，旧进程迟到的「退出了」会被当成新进程退出（12-02 群里自己起话头就这样报错）
        const handle = randomUUID();
        connection.runs.set(handle, run);
        try {
          const files = await Promise.all(
            spec.files.map(async ({ dir, tar }) => ({
              dir: toDevice(dir),
              tar: await encode(tar),
            })),
          );
          const reply = await ask(
            connection,
            {
              type: 'start',
              id: randomUUID(),
              runId: handle,
              folder,
              workspaceId: home,
              env: spec.env,
              files,
            },
            START_MS,
          );
          if (!reply.ok) throw new Error(reply.error ?? '你的电脑没能起 dsh');
        } catch (err) {
          connection.runs.delete(handle);
          throw err;
        }
        let stopped = false;
        const stop = async () => {
          if (stopped) return;
          stopped = true;
          if (connections.get(keyOf(userId, deviceId)) === connection)
            send(connection, { type: 'stop', runId: handle });
        };
        const sandbox: Sandbox = {
          id: `device-${deviceId}-${handle}`,
          stdin: new Writable({
            decodeStrings: false,
            write(chunk: string | Buffer, _encoding, done) {
              if (connection.socket.readyState !== connection.socket.OPEN)
                return done(new Error(DISCONNECTED));
              send(connection, { type: 'stdin', runId: handle, data: String(chunk) });
              done();
            },
          }),
          stdout: run.stdout,
          stderr: run.stderr,
          readArchive: (path) => read(connection, folder, home, path),
          async put(dir, tar) {
            const reply = await ask(connection, {
              type: 'put',
              id: randomUUID(),
              folder,
              workspaceId: home,
              files: [{ dir: toDevice(dir), tar: await encode(tar) }],
            });
            if (!reply.ok) throw new Error(reply.error ?? '你的电脑没能收下文件');
          },
          // 用户电脑上不一定装了 LibreOffice：Word、PPT 不配 PDF
          exec: async () => {
            throw new Error('用户电脑上不跑平台的命令');
          },
          pause: stop,
          destroy: stop,
        };
        return sandbox;
      },
      removeOrphans: async () => 0,
      workspaceExists: (workspaceId, sessionId = workspaceId) =>
        answer({ type: 'exists', id: randomUUID(), workspaceId: sessionId }),
      // 项目文件夹是用户的，不删；删的是这份会话的家目录（只给工作目录时就是它自己那份）
      async purgeWorkspace(workspaceId, sessionId = workspaceId) {
        await answer({ type: 'purge', id: randomUUID(), workspaceId: sessionId });
      },
      // 文件就在用户的项目文件夹里：电脑连着就能取，没连上取不到
      async readWorkspace(workspaceId, path, sessionId = workspaceId) {
        const connection = connections.get(keyOf(userId, deviceId));
        return connection ? read(connection, folder, sessionId, path) : undefined;
      },
      async changedSince(since) {
        // 给时长不给时刻（电脑的钟和服务器的不一定对得上），多算 2 秒的路上耽搁
        const reply = await ask(connected(), {
          type: 'changed',
          id: randomUUID(),
          folder,
          withinMs: Math.max(0, Date.now() - since.getTime()) + 2000,
        });
        if (!reply.ok || !reply.data)
          throw new HttpError(502, 'device_failed', reply.error ?? '你的电脑没能列出改了的文件');
        return ChangedFiles.parse(JSON.parse(reply.data));
      },
      async listWorkspace(workspaceId, path, sessionId = workspaceId) {
        const reply = await ask(connected(), {
          type: 'list',
          id: randomUUID(),
          folder,
          workspaceId: sessionId,
          path: toDevice(path),
        });
        if (!reply.ok || !reply.data)
          throw new HttpError(502, 'device_failed', reply.error ?? '你的电脑没能列出文件');
        return WorkspaceFiles.parse(JSON.parse(reply.data));
      },
    };
  }

  return {
    attach,
    executor,
    /** 服务关闭：断开所有电脑（它们会自己重连） */
    close() {
      for (const connection of connections.values()) connection.socket.close(1001, '服务重启');
    },
  };
}

export type DeviceHub = ReturnType<typeof createDeviceHub>;
