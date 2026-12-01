// oasis-tool cloud：租机器、传文件（同样的相对路径，只能传当前目录下的）、跑命令（没跑完给命令号，
// 接着等时输出接着往下给）、取回（目录按里面的相对路径放）、删掉。假的机器接口。
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cloud } from '../sandbox/cloud.ts';

const api = Fastify();
const files = new Map<string, string>();
const calls: string[] = [];
let polls = 0;
api.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_r, body, done) =>
  done(null, body),
);
api.addHook('onRequest', async (request) => {
  calls.push(`${request.method} ${request.url.split('?')[0]} ${request.headers.authorization}`);
});
api.post('/machine', async () => ({ size: 'large', cores: 8, memoryMb: 8192, fresh: true }));
api.delete('/machine', async (_request, reply) => reply.code(204).send());
api.put('/machine/files', async (request, reply) => {
  const { path, size } = request.query as { path: string; size: string };
  const body = (request.body as Buffer).toString();
  expect(body.length).toBe(Number(size));
  files.set(path, body);
  return reply.code(204).send();
});
api.get('/machine/list', async (request) => {
  const { path } = request.query as { path: string };
  return {
    files: [...files]
      .filter(([name]) => name === path || name.startsWith(`${path}/`))
      .map(([name, content]) => ({ path: name, size: content.length })),
  };
});
api.get('/machine/files', async (request) => files.get((request.query as { path: string }).path));
api.post('/machine/commands', async () => ({
  id: '11111111-1111-4111-8111-111111111111',
  done: false,
  exitCode: null,
  output: '第 1 帧\n',
  next: 6,
  dropped: 0,
}));
api.get('/machine/commands/:id', async (request) => {
  polls += 1;
  const { from } = request.query as { from: string };
  return {
    id: (request.params as { id: string }).id,
    done: true,
    exitCode: 0,
    output: from === '6' ? '第 2 帧\n' : '第 1 帧\n第 2 帧\n',
    next: 12,
    dropped: 0,
  };
});

describe('oasis-tool cloud', () => {
  const said: string[] = [];
  let dir = '';
  const home = process.cwd();
  beforeAll(async () => {
    const address = await api.listen({ port: 0, host: '127.0.0.1' });
    vi.stubEnv('OASIS_MODEL_BASE_URL', address);
    vi.stubEnv('OASIS_TOOL_AUTH', 'run-key');
    vi.stubEnv('OASIS_TOOL_WAIT_SECONDS', '30');
    dir = await mkdtemp(join(tmpdir(), 'oasis-cloud-'));
    process.chdir(dir);
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
  });
  afterEach(() => {
    said.length = 0;
  });
  afterAll(async () => {
    process.chdir(home);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await api.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('租、传、跑、接着等、取回、删：每次都带着这一轮的 Key', async () => {
    await cloud(['start', '--size', 'large']);
    expect(said.join('')).toContain('租好了一台云端机器：8 核 8 GB');
    await mkdir('work/tex', { recursive: true });
    await writeFile('work/scene.blend', 'abc');
    await writeFile('work/tex/a.png', 'xy');
    await cloud(['put', 'work']);
    expect([...files.keys()]).toEqual(['work/scene.blend', 'work/tex/a.png']);
    expect(said.join('')).toContain('传上去了 2 个文件');
    await expect(cloud(['put', '../别处'])).rejects.toThrow('只能传当前目录下的文件');

    said.length = 0;
    await cloud(['run', 'blender', '-b', 'work/scene.blend']);
    // 先给已有的输出，接着等时从上次那里往下给（不重复）
    expect(said.join('')).toBe('第 1 帧\n第 2 帧\n命令跑完了，退出码 0。\n');
    said.length = 0;
    await cloud(['wait', '11111111-1111-4111-8111-111111111111']);
    expect(said.join('')).toContain('第 1 帧\n第 2 帧\n');
    expect(polls).toBe(2);

    files.set('out/帧/0001.png', 'p1');
    files.set('out/帧/0002.png', 'p2');
    await cloud(['get', 'out/帧', '--to', 'out/渲染']);
    expect(await readFile('out/渲染/0001.png', 'utf8')).toBe('p1');
    await cloud(['get', 'work/scene.blend']);
    expect(await readFile('out/scene.blend', 'utf8')).toBe('abc');

    await cloud(['stop']);
    expect(said.join('')).toContain('云端机器删掉了');
    expect(calls.every((call) => call.endsWith('Bearer run-key'))).toBe(true);
  });
});
