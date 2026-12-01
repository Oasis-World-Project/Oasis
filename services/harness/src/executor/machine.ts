// 云端机器（「云端派送」的那一轮里 AI 租的，见 service/machines.ts）开在哪：和沙箱同一个镜像（装的软件一样），
// 不跑 dsh，只等着 AI 传文件、跑命令。两种实现：本机 Docker（开发机、回归，这里）和 E2B（线上，machine-e2b.ts）。
import { randomUUID } from 'node:crypto';
import { PassThrough, type Readable } from 'node:stream';
import { MACHINE_SIZES, type MachineSize } from '@oasis/contracts/machine';
import { demultiplex, onlyFile, packStreams, type DockerApi } from '@oasis/service-kit';

/** 机器上的工作目录：AI 传上来的文件、命令都在这里 */
export const MACHINE_WORKDIR = '/workspace';
/** 一次取回的单个文件最大多少 */
export const MACHINE_FILE_MAX_BYTES = 4 * 1024 ** 3;

/** 一条在后台跑的命令 */
export interface MachineRun {
  /** 跑完的退出码；被停下（或机器没了）是 null */
  done: Promise<number | null>;
  kill(): Promise<void>;
}

/** 连上的一台机器 */
export interface MachineBox {
  /** 在工作目录里起一条命令（普通用户），输出边跑边交给 onOutput */
  start(command: string, onOutput: (text: string) => void): Promise<MachineRun>;
  /** 写一个文件（路径相对工作目录，上级目录自动建） */
  write(path: string, size: number, body: Readable): Promise<void>;
  /** 读一个文件；不在或不是普通文件返回 undefined */
  read(path: string): Promise<{ size: number; content: Readable } | undefined>;
  /** 一个路径下的文件（是文件就是它自己），路径相对工作目录 */
  list(path: string): Promise<{ path: string; size: number }[]>;
}

export interface MachineBackend {
  /** 起一台新的，返回它的号（记进库）；labels 记着是哪段对话的 */
  create(size: MachineSize, conversationId: string): Promise<string>;
  /** 连上（暂停着的叫起来） */
  open(id: string): Promise<MachineBox>;
  /** 歇着：不收运行费，进程和文件都留着 */
  pause(id: string): Promise<void>;
  /** 删掉（可重复调用） */
  destroy(id: string): Promise<void>;
}

/** 写成 shell 里的一个单引号参数 */
export const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
const inside = (path: string) => `${MACHINE_WORKDIR}/${path}`;

/** 列一个路径下的文件（参数：路径），输出 JSON；不在输出 [] */
export const MACHINE_LIST_SCRIPT = `const fs=require('node:fs'),path=require('node:path');const root=process.argv[1],out=[];
function walk(p,rel){let st;try{st=fs.lstatSync(p)}catch{return}if(st.isFile())out.push({path:rel,size:st.size});
else if(st.isDirectory())for(const e of fs.readdirSync(p).sort())walk(path.join(p,e),rel?rel+'/'+e:e)}
walk(root,'');process.stdout.write(JSON.stringify(out))`;

/**
 * 命令放进它自己的进程组跑（setsid；-w：它要另起一个进程才能自成一组时也等那个进程跑完、带回退出码），
 * 号记在文件里：停下时整组一起结束（AI 起的子进程也不留）。
 * pidFile 在 /tmp 下，机器删了就没了。
 */
export const wrapCommand = (command: string, pidFile: string) =>
  `setsid -w bash -c ${quote(`echo $$ > ${pidFile}; cd ${MACHINE_WORKDIR} && ${command}`)}`;
export const killCommand = (pidFile: string) =>
  `[ -f ${pidFile} ] && kill -KILL -- -$(cat ${pidFile}) 2>/dev/null; rm -f ${pidFile}; true`;

export function createDockerMachines(deps: {
  docker: DockerApi;
  image: string;
  network: string;
  /** 机器里的环境变量（装软件包的代理、仓库） */
  env: Record<string, string>;
  pidsLimit: number;
}): MachineBackend {
  const { docker } = deps;
  /** 跑一条命令、等它结束，拿回标准输出 */
  async function output(id: string, cmd: string[]) {
    const started = await docker.exec(id, cmd);
    const out = new PassThrough();
    const errors = new PassThrough();
    errors.resume();
    demultiplex(started.stream, out, errors);
    return Buffer.concat(await out.toArray()).toString('utf8');
  }
  return {
    async create(size, conversationId) {
      const { cores, memoryMb } = MACHINE_SIZES[size];
      const { Id: id } = await docker.createContainer(`oasis-machine-${randomUUID()}`, {
        Image: deps.image,
        Entrypoint: ['sleep'],
        Cmd: ['infinity'],
        Env: Object.entries(deps.env).map(([key, value]) => `${key}=${value}`),
        Labels: {
          'oasis.component': 'harness-machine',
          'oasis.conversation-id': conversationId,
        },
        WorkingDir: MACHINE_WORKDIR,
        HostConfig: {
          NetworkMode: deps.network,
          NanoCpus: cores * 1e9,
          Memory: memoryMb * 1024 * 1024,
          PidsLimit: deps.pidsLimit,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
        },
      });
      await docker.startContainer(id);
      return id;
    },
    async open(id) {
      const state = await docker.inspectContainer(id);
      if (state.State.Paused) await docker.unpauseContainer(id);
      else if (!state.State.Running) await docker.startContainer(id);
      return {
        async start(command, onOutput) {
          const pidFile = `/tmp/oasis-command-${randomUUID()}`;
          const started = await docker.exec(id, ['bash', '-c', wrapCommand(command, pidFile)]);
          const both = new PassThrough();
          demultiplex(started.stream, both, both);
          both.setEncoding('utf8');
          both.on('data', (text: string) => onOutput(text));
          const done = new Promise<number | null>((resolve) => {
            started.stream.once('close', () =>
              docker.inspectExec(started.id).then(
                (exec) => resolve(exec.ExitCode),
                () => resolve(null),
              ),
            );
          });
          return {
            done,
            kill: async () => {
              await output(id, ['bash', '-c', killCommand(pidFile)]).catch(() => undefined);
            },
          };
        },
        async write(path, size, body) {
          await docker.putArchive(
            id,
            MACHINE_WORKDIR,
            packStreams([{ path, size, open: async () => body }]),
          );
        },
        async read(path) {
          const tar = await docker.getArchive(id, inside(path));
          if (!tar) return undefined;
          return onlyFile(tar, MACHINE_FILE_MAX_BYTES).catch(() => undefined);
        },
        async list(path) {
          return JSON.parse(
            await output(id, ['node', '-e', MACHINE_LIST_SCRIPT, inside(path)]),
          ) as { path: string; size: number }[];
        },
      };
    },
    async pause(id) {
      const state = await docker.inspectContainer(id);
      if (state.State.Running && !state.State.Paused) await docker.pauseContainer(id);
    },
    async destroy(id) {
      await docker.removeContainer(id);
    },
  };
}
