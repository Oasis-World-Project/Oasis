// E2B 上的沙箱：线上的云端。一个工作目录一个 E2B 沙箱（按工作目录打元数据），dsh 在里面常驻；文件进出走 E2B
// 的文件接口。沙箱的盘就是持久工作目录：做完不删，空着就暂停——暂停不收运行费，进程和内存都留着，恢复约 1 秒
// （2026-11-26 实测），之前的 dsh 接着用；删对话、开新话题时才真的删掉。私聊一份会话一个沙箱；群里每个 AI 一份
// 会话、共用群的那一个沙箱（用户 2026-12-05 定）：各起各的 dsh、各有各的家目录，可以同时做，都空着才暂停。
// 沙箱只能访问放行的域名（Oasis 的 gateway、软件包仓库）：dsh 调模型和工具走公网上 gateway 的 /api/run/v1，
// 和用户电脑上的 dsh 同一条路、同一种临时 Key。接口和 Docker 执行器一样（executor.ts）。
import { randomUUID } from 'node:crypto';
import path from 'node:path/posix';
import { PassThrough, Readable, Writable } from 'node:stream';
import { ExecutionEnvironment } from '@oasis/contracts/harness';
import { readLimited, type Logger } from '@oasis/service-kit';
import { CommandExitError, Sandbox as Box, type CommandHandle } from 'e2b';
import { PROBE_SCRIPT, type Executor, type Sandbox, type WorkspaceFile } from './executor.ts';

/** 镜像配方里的环境变量（PATH、DSH_HOME……）：模板里的 ENV 对 E2B 起的命令不生效，建模板时写成了这个文件 */
const IMAGE_ENV = '/opt/oasis/image-env.sh';
const COMPONENT = 'harness-sandbox';
/** 为读一个文件把暂停的沙箱叫起来时，多久没动静让它再暂停 */
const READ_AWAKE_MS = 60_000;
/** 一次放进沙箱的文件包最多多大 */
const FILES_MAX_BYTES = 512 * 1024 * 1024;
/** 在沙箱里列一个目录下的文件和摘要（参数：目录）；目录不在时输出空列表 */
const LIST_SCRIPT = `const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const out=[],buf=Buffer.alloc(1<<20);
(function walk(dir,prefix){let entries=[];try{entries=fs.readdirSync(dir,{withFileTypes:true})}catch{return}
for(const e of entries.sort((a,b)=>a.name<b.name?-1:1)){const file=path.join(dir,e.name);
if(e.isDirectory())walk(file,prefix+e.name+'/');else if(e.isFile()){const hash=crypto.createHash('sha256'),fd=fs.openSync(file,'r');let size=0,n;
while((n=fs.readSync(fd,buf,0,buf.length,null))>0){hash.update(buf.subarray(0,n));size+=n}fs.closeSync(fd);
out.push({path:prefix+e.name,size,sha256:hash.digest('hex')})}}})(process.argv[1],'');
process.stdout.write(JSON.stringify(out))`;

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** 这个进程里在一个沙箱里起的一个 dsh */
interface Proc {
  pid: number;
  /** 做完一轮空着（等下一轮） */
  asleep: boolean;
  /** 歇下时沙箱暂停过几次：叫醒时沙箱又暂停过，就要重新接上输出 */
  seen: number;
}

/** 一个工作目录的沙箱：群里几份会话的 dsh 都在这一个沙箱里 */
interface Place {
  box: Box;
  procs: Set<Proc>;
  /** 整个沙箱暂停过几次 */
  pauses: number;
  paused: boolean;
}

export function createE2bExecutor(deps: {
  apiKey: string;
  /** 模板名：按沙箱镜像的配方在 E2B 上建的（pnpm sandbox:e2b） */
  template: string;
  /** 沙箱连续运行多久到点自动暂停（E2B 档位的上限：Hobby 1 小时） */
  timeoutMs: number;
  /** 沙箱能访问的域名；别的出站一律不通 */
  allowOut: string[];
  workdir: string;
  /** 镜像里 dsh 的家目录（会话记录在它下面的 sessions/） */
  home: string;
  logger: Logger;
}): Executor {
  const api = { apiKey: deps.apiKey };
  const metadataOf = (sessionId: string) => ({
    oasisComponent: COMPONENT,
    oasisSession: sessionId,
  });
  /** 正被读着文件的会话：清理时别把它的沙箱暂停掉 */
  const reading = new Map<string, number>();
  let detected: Promise<ExecutionEnvironment> | undefined;

  const find = async (sessionId: string) =>
    (await Box.list({ ...api, query: { metadata: metadataOf(sessionId) } }).nextItems())[0];

  /** 结束沙箱里 node 用户的所有进程（dsh 和它起的命令），和销毁容器一个效果，盘留着 */
  const sweep = (box: Box) =>
    box.commands.run('pkill -KILL -u node; true', { user: 'root', timeoutMs: 30_000 });

  async function put(box: Box, dir: string, tar: Buffer | Readable) {
    const tmp = `/tmp/oasis-put-${randomUUID()}.tar`;
    const data = Buffer.isBuffer(tar) ? tar : await readLimited(tar, FILES_MAX_BYTES);
    await box.files.write(tmp, new Uint8Array(data), { user: 'root' });
    // 用 root 解：包里的条目写着属主（沙箱用户），和 Docker 解出来的一样
    await box.commands.run(
      `mkdir -p ${quote(dir)} && tar -xf ${tmp} -C ${quote(dir)}; code=$?; rm -f ${tmp}; exit $code`,
      { user: 'root', timeoutMs: 0 },
    );
  }

  /** 把沙箱里的一个路径打成 tar 流取出（条目以它的名字开头，和 Docker 取出的一样）；不存在返回 undefined */
  async function archive(
    box: Box,
    target: string,
    done?: () => void,
  ): Promise<Readable | undefined> {
    const tmp = `/tmp/oasis-read-${randomUUID()}.tar`;
    const packed = await box.commands
      .run(
        `[ -e ${quote(target)} ] && tar -cf ${tmp} -C ${quote(path.dirname(target))} ${quote(path.basename(target))}`,
        { user: 'root', timeoutMs: 0 },
      )
      .then(
        () => true,
        (err: unknown) => {
          if (err instanceof CommandExitError) return false;
          throw err;
        },
      );
    if (!packed) {
      done?.();
      return undefined;
    }
    const stream = Readable.fromWeb(
      (await box.files.read(tmp, {
        format: 'stream',
        user: 'root',
        streamIdleTimeoutMs: 0,
      })) as never,
    );
    stream.once('close', () => {
      done?.();
      void box.files.remove(tmp, { user: 'root' }).catch(() => undefined);
    });
    return stream;
  }

  /** 连上这份会话的沙箱去读（暂停着的先叫起来，读完没动静自己再暂停）；没有这份会话返回 undefined */
  async function visit(sessionId: string) {
    const found = await find(sessionId);
    if (!found) return undefined;
    reading.set(sessionId, (reading.get(sessionId) ?? 0) + 1);
    const done = () => {
      const left = (reading.get(sessionId) ?? 1) - 1;
      if (left > 0) reading.set(sessionId, left);
      else reading.delete(sessionId);
    };
    try {
      return {
        box: await Box.connect(found.sandboxId, { ...api, timeoutMs: READ_AWAKE_MS }),
        done,
      };
    } catch (err) {
      done();
      throw err;
    }
  }

  /** 沙箱里的一个路径：共用的工作目录里，dsh 家目录下的换到这份会话自己的家目录 */
  const located = (workspaceId: string, sessionId: string, target: string) =>
    sessionId !== workspaceId && (target === deps.home || target.startsWith(`${deps.home}/`))
      ? homeOf(sessionId) + target.slice(deps.home.length)
      : target;

  /** 这个进程里在用的沙箱（按工作目录）和里面起的 dsh */
  const places = new Map<string, Place>();
  /** 正在连上或新开的沙箱：同一个工作目录同时来两份会话时只开一个 */
  const opening = new Map<string, Promise<Place>>();

  /** 共用的工作目录里一份会话的 dsh 家目录 */
  const homeOf = (sessionId: string) => `${deps.home}-${sessionId}`;

  /** 结束一个进程和它起的全部子进程（共用的沙箱里只停这一份会话的 dsh） */
  const killTree = (box: Box, pid: number) =>
    box.commands.run(
      `tree(){ for c in $(pgrep -P "$1"); do tree "$c"; done; echo "$1"; }; kill -KILL $(tree ${pid}) 2>/dev/null; true`,
      { user: 'root', timeoutMs: 30_000 },
    );

  /** 这一份会话的 dsh 停下：沙箱里只有它就像以前一样把 node 用户的进程都结束 */
  async function end(place: Place, proc: Proc) {
    if ([...place.procs].some((other) => other !== proc)) await killTree(place.box, proc.pid);
    else await sweep(place.box);
  }

  /** 连上这个工作目录的沙箱（这个进程里已经在用的直接用，暂停着的叫起来）；没有就新开一个 */
  function enter(workspaceId: string, restore: boolean | undefined): Promise<Place> {
    const going =
      opening.get(workspaceId) ??
      (async () => {
        const live = places.get(workspaceId);
        if (live) {
          await resume(live);
          // 又有一份会话起来：沙箱到点暂停的时间从现在重新算
          await live.box.setTimeout(deps.timeoutMs);
          return live;
        }
        const existing = await find(workspaceId);
        if (!existing && restore) throw new Error('原运行持久工作目录缺失，不能从空目录恢复');
        const box = existing
          ? await Box.connect(existing.sandboxId, { ...api, timeoutMs: deps.timeoutMs })
          : await Box.create(deps.template, {
              ...api,
              timeoutMs: deps.timeoutMs,
              metadata: metadataOf(workspaceId),
              lifecycle: { onTimeout: 'pause' },
              network: { allowOut: deps.allowOut, denyOut: ['0.0.0.0/0'] },
            });
        // 这个进程里没有记着的旧进程（服务重启前起的 dsh）：先结束，不让两个 dsh 写同一份会话
        if (existing) await sweep(box);
        const place: Place = { box, procs: new Set(), pauses: 0, paused: false };
        places.set(workspaceId, place);
        return place;
      })().finally(() => opening.delete(workspaceId));
    opening.set(workspaceId, going);
    return going;
  }

  /** 暂停着的沙箱叫起来 */
  async function resume(place: Place) {
    if (!place.paused) return;
    place.box = await Box.connect(place.box.sandboxId, { ...api, timeoutMs: deps.timeoutMs });
    place.paused = false;
  }

  /** 沙箱里没有在用的 dsh 了：都空着就整个暂停；一个都不剩就暂停、不再记着（下次连上时清掉留下的进程） */
  async function settle(workspaceId: string, place: Place) {
    if ([...place.procs].some((proc) => !proc.asleep)) return;
    if (!place.procs.size) places.delete(workspaceId);
    if (place.paused) return;
    if (!place.procs.size) await sweep(place.box).catch(() => undefined);
    place.paused = true;
    place.pauses += 1;
    await place.box.pause();
  }

  return {
    async check() {
      await Box.list({ ...api, limit: 1 }).nextItems();
    },

    /** 沙箱里装了什么：开一个沙箱探测一次，之后记着（换了模板要重启服务） */
    environment() {
      detected ??= (async () => {
        const box = await Box.create(deps.template, { ...api, timeoutMs: 120_000 });
        try {
          const { stdout } = await box.commands.run(`. ${IMAGE_ENV}; node -e "$OASIS_PROBE"`, {
            user: 'node',
            envs: { OASIS_PROBE: PROBE_SCRIPT },
            timeoutMs: 90_000,
          });
          return ExecutionEnvironment.parse({
            image: deps.template,
            imageId: box.sandboxId,
            ...JSON.parse(stdout),
          });
        } finally {
          await box.kill().catch(() => undefined);
        }
      })();
      detected.catch(() => {
        detected = undefined;
      });
      return detected;
    },

    async start(spec) {
      const sessionId = spec.sessionId ?? spec.workspaceId;
      const shared = sessionId !== spec.workspaceId;
      // 共用的工作目录里每份会话一个家目录（说明、人设、会话记录各是各的）；自己一个工作目录的用镜像里的
      const home = shared ? homeOf(sessionId) : deps.home;
      const local = (target: string) => located(spec.workspaceId, sessionId, target);
      const place = await enter(spec.workspaceId, spec.restore);
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const proc: Proc = { pid: 0, asleep: false, seen: place.pauses };
      let ended: Promise<void> | undefined;
      let current: CommandHandle<string | undefined> | undefined;
      /** dsh 真的退出了（不是沙箱暂停断开的）才算输出结束 */
      const watch = (handle: CommandHandle<string | undefined>) => {
        current = handle;
        void handle
          .wait()
          .catch(() => undefined)
          .then(() => {
            if (current !== handle || proc.asleep) return;
            stdout.end();
            stderr.end();
          });
      };
      const output = {
        onStdout: (data: string) => void stdout.write(data),
        onStderr: (data: string) => void stderr.write(data),
        retainOutput: false,
        timeoutMs: 0,
      };
      const command = (cmd: string[]) => `. ${IMAGE_ENV}; ${cmd.map(quote).join(' ')}`;
      const commandOpts = {
        user: 'node',
        cwd: deps.workdir,
        // 指着家目录的（插件读的 $OASIS_IN）跟着换到这份会话自己的家目录
        envs: Object.fromEntries(
          Object.entries(spec.env).map(([key, value]) => [key, local(value)]),
        ),
        timeoutMs: 0,
      } as const;
      try {
        for (const file of spec.files) await put(place.box, local(file.dir), file.tar);
        // 镜像里的 DSH_HOME 指着默认的家目录：共用的工作目录里换成这份会话自己的
        const handle = await place.box.commands.run(
          `. ${IMAGE_ENV} && ${shared ? `export DSH_HOME=${quote(home)} && ` : ''}exec dsh --profile oasis`,
          { ...commandOpts, ...output, background: true, stdin: true },
        );
        proc.pid = handle.pid;
        place.procs.add(proc);
        watch(handle);
      } catch (err) {
        await settle(spec.workspaceId, place).catch(() => undefined);
        throw err;
      }
      const { pid } = proc;
      const sandbox: Sandbox = {
        id: place.box.sandboxId,
        stdin: new Writable({
          decodeStrings: false,
          write(chunk: string | Buffer, _encoding, done) {
            place.box.commands.sendStdin(pid, String(chunk)).then(() => done(), done);
          },
        }),
        stdout,
        stderr,
        put: (dir, tar) => put(place.box, local(dir), tar),
        readArchive: (target) => archive(place.box, local(target)),
        async exec(cmd) {
          await place.box.commands.run(command(cmd), commandOpts).catch((err: unknown) => {
            if (err instanceof CommandExitError)
              throw new Error(`沙箱里的命令没成功（退出码 ${err.exitCode}）`);
            throw err;
          });
        },
        run: (cmd) =>
          place.box.commands.run(command(cmd), commandOpts).then(
            (result) => result.stdout,
            (err: unknown) => {
              if (err instanceof CommandExitError) return err.stdout;
              throw err;
            },
          ),
        // 停下：这个 dsh 和它起的命令都结束，之后再列产出（同一个沙箱里别的会话的不动）
        pause: async () => void (await end(place, proc)),
        /** 空着：这个 dsh 留在里面；沙箱里的都空着了，整个沙箱暂停 */
        async sleep() {
          proc.asleep = true;
          proc.seen = place.pauses;
          await settle(spec.workspaceId, place);
        },
        /** 下一轮来了：沙箱暂停着就恢复；暂停过就重新接上 dsh 的输出 */
        async wake() {
          await resume(place);
          if (proc.seen !== place.pauses) watch(await place.box.commands.connect(pid, output));
          proc.asleep = false;
        },
        // 收掉：这个 dsh 和它的命令结束；沙箱里没有别的会话了就整个暂停——盘是工作目录，不能删
        destroy: () =>
          (ended ??= (async () => {
            current = undefined;
            place.procs.delete(proc);
            if (!place.paused) await end(place, proc).catch(() => undefined);
            stdout.end();
            stderr.end();
            await settle(spec.workspaceId, place);
          })()),
      };
      return sandbox;
    },

    async suspend(workspaceId) {
      // 群里几份会话的沙箱：已经有别的会话被接管、在里面重新起了 dsh（连上时清掉了全部旧进程），不能暂停它
      if (places.has(workspaceId) || opening.has(workspaceId)) return { endedAt: new Date() };
      const found = await find(workspaceId);
      if (!found) return undefined;
      if (found.state === 'running') await Box.pause(found.sandboxId, api);
      return { endedAt: new Date() };
    },

    async readWorkspace(workspaceId, target, sessionId = workspaceId) {
      const at = located(workspaceId, sessionId, target);
      const live = places.get(workspaceId);
      if (live && !live.paused) return archive(live.box, at);
      const visiting = await visit(workspaceId);
      return visiting ? archive(visiting.box, at, visiting.done) : undefined;
    },

    async listWorkspace(workspaceId, dir, sessionId = workspaceId) {
      const list = (box: Box) =>
        box.commands
          .run(`node -e "$OASIS_LIST" ${quote(located(workspaceId, sessionId, dir))}`, {
            user: 'node',
            envs: { OASIS_LIST: LIST_SCRIPT },
            timeoutMs: 0,
          })
          .then(({ stdout }) => JSON.parse(stdout) as WorkspaceFile[]);
      const live = places.get(workspaceId);
      if (live && !live.paused) return list(live.box);
      const visiting = await visit(workspaceId);
      if (!visiting) return [];
      try {
        return await list(visiting.box);
      } finally {
        visiting.done();
      }
    },

    async workspaceExists(workspaceId, sessionId = workspaceId) {
      if (sessionId === workspaceId)
        return places.has(workspaceId) || Boolean(await find(workspaceId));
      // 共用的工作目录里的一份会话：还要它的家目录里有会话记录
      const check = (box: Box) =>
        box.commands
          .run(`test -d ${quote(`${homeOf(sessionId)}/sessions`)}`, {
            user: 'root',
            timeoutMs: 30_000,
          })
          .then(
            () => true,
            (err: unknown) => {
              if (err instanceof CommandExitError) return false;
              throw err;
            },
          );
      const live = places.get(workspaceId);
      if (live && !live.paused) return check(live.box);
      const visiting = await visit(workspaceId);
      if (!visiting) return false;
      try {
        return await check(visiting.box);
      } finally {
        visiting.done();
      }
    },

    async purgeWorkspace(workspaceId, sessionId) {
      // 共用的工作目录里的一份会话：只删它的家目录（说明、会话记录），沙箱和工作目录留给别的会话
      if (sessionId && sessionId !== workspaceId) {
        const remove = (box: Box) =>
          box.commands.run(`rm -rf ${quote(homeOf(sessionId))}`, {
            user: 'root',
            timeoutMs: 60_000,
          });
        const live = places.get(workspaceId);
        if (live && !live.paused) return void (await remove(live.box));
        const visiting = await visit(workspaceId);
        if (!visiting) return;
        try {
          await remove(visiting.box);
        } finally {
          visiting.done();
        }
        return;
      }
      places.delete(workspaceId);
      const pages = Box.list({ ...api, query: { metadata: metadataOf(workspaceId) } });
      while (pages.hasNext)
        for (const found of await pages.nextItems()) await Box.kill(found.sandboxId, api);
    },

    /** 还在运行、又不在 keep（会话、工作目录）里的沙箱：暂停（盘是工作目录，不删） */
    async removeOrphans(keep) {
      let paused = 0;
      const pages = Box.list({
        ...api,
        query: { metadata: { oasisComponent: COMPONENT }, state: ['running'] },
      });
      while (pages.hasNext)
        for (const found of await pages.nextItems()) {
          const session = found.metadata.oasisSession ?? '';
          if (keep.has(session) || reading.has(session) || places.has(session)) continue;
          await Box.pause(found.sandboxId, api).catch((err: unknown) =>
            deps.logger.warn({ err, session }, '遗留的沙箱没能暂停'),
          );
          paused += 1;
        }
      return paused;
    },
  };
}
