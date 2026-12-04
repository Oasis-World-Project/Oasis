// scripts/desktop-release.mjs：拿一个本地的假 GitHub（Release 列表和文件）真跑一遍。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import test from 'node:test';

const script = path.resolve(import.meta.dirname, 'desktop-release.mjs');

/** 一个版本的三个文件：安装包、它的 blockmap、指向它的 latest.yml（electron-builder 打出来的样子） */
function build(version, body = `installer ${version}`) {
  const file = `Oasis-Setup-${version}-x64.exe`;
  const exe = Buffer.from(body);
  const sha512 = createHash('sha512').update(exe).digest('base64');
  const yml = [
    `version: ${version}`,
    'files:',
    `  - url: ${file}`,
    `    sha512: ${sha512}`,
    `    size: ${exe.length}`,
    `path: ${file}`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-05T00:00:00.000Z'",
    '',
  ].join('\n');
  return { file, exe, blockmap: Buffer.from(`blockmap ${version}`), yml: Buffer.from(yml) };
}

async function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'oasis-desktop-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = new Map();
  let releases = [];
  const server = createServer((request, response) => {
    if (request.url === '/releases') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(releases));
      return;
    }
    const data = files.get(request.url);
    response.statusCode = data ? 200 : 404;
    response.end(data ?? 'not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  /** 发一个版本：tampered 时安装包和清单对不上 */
  const publish = (version, { tampered = false } = {}) => {
    const made = build(version);
    const asset = (name, data) => {
      files.set(`/${version}/${name}`, data);
      return { name, size: data.length, browser_download_url: `${base}/${version}/${name}` };
    };
    releases = [
      {
        tag_name: `desktop-v${version}`,
        draft: false,
        prerelease: false,
        assets: [
          asset(made.file, tampered ? Buffer.from('something else') : made.exe),
          asset(`${made.file}.blockmap`, made.blockmap),
          asset('latest.yml', made.yml),
        ],
      },
      ...releases,
    ];
    return made;
  };
  // 不能用 spawnSync：它会卡住这个进程，假 GitHub 就回不了话
  const pull = () =>
    new Promise((resolve) =>
      execFile(
        process.execPath,
        [script],
        {
          cwd: dir,
          encoding: 'utf8',
          env: { ...process.env, OASIS_RELEASES_URL: `${base}/releases` },
        },
        (err, stdout, stderr) => resolve({ status: err ? (err.code ?? 1) : 0, stdout, stderr }),
      ),
    );
  const downloads = path.join(dir, 'downloads');
  const listed = () => readdirSync(downloads).sort();
  return { publish, pull, downloads, listed };
}

test('拉最新的桌面版：安装包按 SHA-512 核对、清单最后换、固定名字指到新的；已经是它就不动；旧的按数清', async (t) => {
  const { publish, pull, downloads, listed } = await setup(t);
  const none = await pull();
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /还没有桌面版的 Release/);
  const first = publish('0.1.3');
  const pulled = await pull();
  assert.equal(pulled.status, 0, pulled.stderr);
  assert.deepEqual(readFileSync(path.join(downloads, first.file)), first.exe);
  assert.deepEqual(readFileSync(path.join(downloads, 'latest.yml')), first.yml);
  assert.equal(readlinkSync(path.join(downloads, 'Oasis-Setup-x64.exe')), first.file);
  assert.ok(!listed().some((name) => name.endsWith('.part')));
  assert.match((await pull()).stdout, /桌面版已经是 0\.1\.3/);
  // 版本按数比（0.1.10 比 0.1.9 新）：安装包留最近 2 个，blockmap 都留着（增量下载要拿旧版的比）
  for (const version of ['0.1.9', '0.1.10']) {
    publish(version);
    assert.equal((await pull()).status, 0);
  }
  assert.deepEqual(
    listed().filter((name) => name.endsWith('.exe') && name !== 'Oasis-Setup-x64.exe'),
    ['Oasis-Setup-0.1.10-x64.exe', 'Oasis-Setup-0.1.9-x64.exe'],
  );
  assert.equal(listed().filter((name) => name.endsWith('.blockmap')).length, 3);
  assert.equal(
    readlinkSync(path.join(downloads, 'Oasis-Setup-x64.exe')),
    'Oasis-Setup-0.1.10-x64.exe',
  );
});

test('下到的安装包和清单对不上：不换、退出码 1，桌面版看到的还是原来那个', async (t) => {
  const { publish, pull, downloads } = await setup(t);
  const first = publish('0.1.3');
  assert.equal((await pull()).status, 0);
  publish('0.1.4', { tampered: true });
  const failed = await pull();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /下到的安装包和 latest\.yml 对不上/);
  assert.deepEqual(readFileSync(path.join(downloads, 'latest.yml')), first.yml);
  assert.ok(!existsSync(path.join(downloads, 'Oasis-Setup-0.1.4-x64.exe')));
  assert.equal(readlinkSync(path.join(downloads, 'Oasis-Setup-x64.exe')), first.file);
  mkdirSync(downloads, { recursive: true });
  writeFileSync(path.join(downloads, 'note.txt'), '别的文件不动');
  assert.equal((await pull()).status, 1);
  assert.ok(existsSync(path.join(downloads, 'note.txt')));
});
