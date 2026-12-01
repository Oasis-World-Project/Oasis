// oasis-tool cloud：「云端派送」的那一轮里用云端机器（harness 的 /machine 接口，经 tool-api.ts 那条路、
// 同一把临时 Key）。只依赖 Node 自带的能力。
//
//   oasis-tool cloud start --size standard|medium|large     租一台（这段对话已有同样大小的就接着用）
//   oasis-tool cloud put <路径…>                            传文件或目录（到机器上是同样的相对路径）
//   oasis-tool cloud run "<命令>"                           在机器的工作目录里跑，最多等 100 秒
//   oasis-tool cloud wait <命令号>                          接着等，输出接着往下给
//   oasis-tool cloud get <机器上的路径…> [--to out/目录]      取回来（不写 --to 就放进 out/）：目录里的文件按
//                                                          相对这个目录的路径放，单个文件按它的名字放
//   oasis-tool cloud stop                                   不要了：删掉机器和上面的文件
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { openRequest, request, say, waitSeconds } from './tool-api.ts';

const USAGE = `用法：
  oasis-tool cloud start --size standard|medium|large   租一台云端机器（标准 2 核 4 GB、中 4 核 8 GB、大 8 核 8 GB）
  oasis-tool cloud put <路径…>                          传文件或目录上去（同样的相对路径）
  oasis-tool cloud run "<命令>"                         在机器上跑，最多等 100 秒；没跑完给命令号
  oasis-tool cloud wait <命令号>                        接着等
  oasis-tool cloud get <机器上的路径…> [--to out/目录]    取回来（不写 --to 放进 out/；目录按里面的相对路径放）
  oasis-tool cloud stop                                 删掉机器和上面的文件`;

interface Command {
  id: string;
  done: boolean;
  exitCode: number | null;
  output: string;
  next: number;
  dropped: number;
}

/** 本地的一个路径：要在当前目录里面，换成机器上的相对路径（用 / 分隔） */
function remotePath(local: string) {
  const rel = relative(process.cwd(), resolve(local));
  if (!rel || rel.startsWith('..') || isAbsolute(rel))
    throw new Error(`${local} 不在当前目录里面：只能传当前目录下的文件`);
  return rel.split(sep).join('/');
}

async function* walk(path: string): AsyncGenerator<string> {
  const info = await stat(path);
  if (info.isFile()) yield path;
  else if (info.isDirectory())
    for (const entry of (await readdir(path)).sort()) yield* walk(join(path, entry));
}

/** 等这条命令（最多一次命令的时长），把新输出打出来 */
async function follow(first: Command) {
  let command = first;
  const deadline = Date.now() + waitSeconds() * 1000;
  for (;;) {
    if (command.dropped) say(`……（前面 ${command.dropped} 个字的输出太早了，没留）`);
    if (command.output) process.stdout.write(command.output);
    if (command.done) {
      if (command.output && !command.output.endsWith('\n')) say('');
      say(
        command.exitCode === null
          ? '命令被停下了。'
          : `命令跑完了，退出码 ${command.exitCode}${command.exitCode ? '（没成功）' : ''}。`,
      );
      if (command.exitCode) process.exitCode = 1;
      return;
    }
    const left = Math.floor((deadline - Date.now()) / 1000);
    if (left <= 0) {
      say(
        `\n还在跑（命令号 ${command.id}）。先做别的也行，过一会儿运行：oasis-tool cloud wait ${command.id}`,
      );
      return;
    }
    command = (await request(
      `/machine/commands/${command.id}?from=${command.next}&wait=${Math.min(25, left)}`,
    )) as Command;
  }
}

export async function cloud(argv: string[]): Promise<void> {
  const [action, ...rest] = argv;
  const flag = (name: string) => {
    const at = rest.indexOf(`--${name}`);
    if (at < 0) return undefined;
    const value = rest[at + 1];
    rest.splice(at, 2);
    return value;
  };
  if (action === 'start') {
    const size = flag('size');
    if (!size) throw new Error('要写 --size standard、medium 或 large');
    const state = (await request('/machine', {
      method: 'POST',
      body: JSON.stringify({ size }),
    })) as { size: string; cores: number; memoryMb: number; fresh: boolean };
    say(
      `${state.fresh ? '租好了' : '接着用这段对话的'}一台云端机器：${state.cores} 核 ${state.memoryMb / 1024} GB${state.fresh ? '，上面还是空的' : '，之前传的文件、装的东西都在'}。`,
    );
    return;
  }
  if (action === 'put') {
    if (!rest.length) throw new Error('put 后面写要传的文件或目录');
    let count = 0;
    let bytes = 0;
    for (const target of rest) {
      remotePath(target);
      for await (const file of walk(target)) {
        const { size } = await stat(file);
        const path = remotePath(file);
        await openRequest(`/machine/files?path=${encodeURIComponent(path)}&size=${size}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream', 'content-length': String(size) },
          body: Readable.toWeb(createReadStream(file)),
          duplex: 'half',
        } as RequestInit);
        count += 1;
        bytes += size;
      }
    }
    say(`传上去了 ${count} 个文件，共 ${(bytes / 1024 / 1024).toFixed(1)} MB。`);
    return;
  }
  if (action === 'run') {
    const line = rest.join(' ').trim();
    if (!line) throw new Error('run 后面写要跑的命令（用引号括起来）');
    return follow(
      (await request('/machine/commands', {
        method: 'POST',
        body: JSON.stringify({ command: line, wait: Math.min(25, waitSeconds()) }),
      })) as Command,
    );
  }
  if (action === 'wait') {
    const [id] = rest;
    if (!id) throw new Error('wait 后面写命令号');
    return follow(
      (await request(`/machine/commands/${encodeURIComponent(id)}?from=0&wait=0`)) as Command,
    );
  }
  if (action === 'get') {
    const to = flag('to') ?? 'out';
    if (!rest.length) throw new Error('get 后面写机器上的路径');
    let count = 0;
    for (const target of rest) {
      const { files } = (await request(`/machine/list?path=${encodeURIComponent(target)}`)) as {
        files: { path: string; size: number }[];
      };
      if (!files.length) throw new Error(`机器上没有 ${target}`);
      const base = target.replace(/\/+$/, '');
      for (const file of files) {
        // 取一个目录：里面的文件按相对这个目录的路径放；取一个文件：按它的名字放
        const name =
          base === '.'
            ? file.path
            : file.path === base
              ? basename(base)
              : file.path.slice(base.length + 1);
        const local = join(to, name);
        await mkdir(dirname(local), { recursive: true });
        const response = await openRequest(`/machine/files?path=${encodeURIComponent(file.path)}`);
        await pipeline(Readable.fromWeb(response.body as never), createWriteStream(local));
        count += 1;
      }
    }
    say(`取回了 ${count} 个文件，放在 ${to}/ 下。`);
    return;
  }
  if (action === 'stop') {
    await openRequest('/machine', { method: 'DELETE', body: '{}' });
    say('云端机器删掉了，上面的文件也没了。');
    return;
  }
  say(USAGE);
}
