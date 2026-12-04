// scripts/deploy.mjs：拿一个临时的「origin」仓库和从它克隆出来的「服务器」仓库真跑一遍，compose、线上实测、
// 重建浏览器镜像、拉桌面版安装包换成只记一笔的假脚本（拉安装包本身见 desktop-release.test.mjs）。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const script = path.resolve(import.meta.dirname, 'deploy.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
/** 假脚本：在 .deploy/ran.txt 里记一笔自己被怎么叫的 */
const stub = (name, extra = '') =>
  `import { appendFileSync, existsSync } from 'node:fs';\n${extra}\nappendFileSync('.deploy/ran.txt', ['${name}', ...process.argv.slice(2)].join(' ') + '\\n');\n`;

function setup(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'oasis-deploy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const origin = path.join(dir, 'origin');
  mkdirSync(path.join(origin, 'scripts'), { recursive: true });
  git(origin, 'init', '--quiet', '--initial-branch=main');
  git(origin, 'config', 'user.email', 'test@oasis.test');
  git(origin, 'config', 'user.name', 'test');
  writeFileSync(path.join(origin, '.gitignore'), '.deploy/\nfail-live\n');
  writeFileSync(path.join(origin, 'scripts/compose.mjs'), stub('compose'));
  writeFileSync(path.join(origin, 'scripts/browser.mjs'), stub('browser'));
  writeFileSync(path.join(origin, 'scripts/desktop-release.mjs'), stub('desktop'));
  writeFileSync(
    path.join(origin, 'scripts/live-check.mjs'),
    stub('live', "if (existsSync('fail-live')) process.exit(1);"),
  );
  git(origin, 'add', '-A');
  git(origin, 'commit', '--quiet', '-m', 'first');
  const server = path.join(dir, 'server');
  git(dir, 'clone', '--quiet', origin, server);
  git(server, 'config', 'user.email', 'test@oasis.test');
  git(server, 'config', 'user.name', 'test');
  const push = (file, text) => {
    mkdirSync(path.dirname(path.join(origin, file)), { recursive: true });
    writeFileSync(path.join(origin, file), text);
    git(origin, 'add', '-A');
    git(origin, 'commit', '--quiet', '-m', file);
    return git(origin, 'rev-parse', 'HEAD');
  };
  const deploy = () => spawnSync(process.execPath, [script], { cwd: server, encoding: 'utf8' });
  const ran = () =>
    existsSync(path.join(server, '.deploy/ran.txt'))
      ? readFileSync(path.join(server, '.deploy/ran.txt'), 'utf8').trim().split('\n')
      : [];
  const status = () => JSON.parse(readFileSync(path.join(server, '.deploy/status.json'), 'utf8'));
  return { server, push, deploy, ran, status };
}

test('把线上更新到 origin/main：快进、换上各服务、线上实测；已经是最新的就不再部署；浏览器镜像的配方变了先重建', (t) => {
  const { server, push, deploy, ran, status } = setup(t);
  const sha = push('apps/web/a.txt', '1');
  const first = deploy();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal(git(server, 'rev-parse', 'HEAD'), sha);
  assert.deepEqual(ran(), ['compose up --services', 'live', 'desktop']);
  assert.match(first.stdout, /部署完成：线上现在是/);
  assert.partialDeepStrictEqual(status(), { sha, ok: true, step: '完成' });
  // 再来一次：线上已经是它，什么都不做
  const again = deploy();
  assert.equal(again.status, 0);
  assert.match(again.stdout, /不用部署/);
  assert.equal(ran().length, 3);
  push('infra/images/inspector-browser/Dockerfile', 'FROM x');
  assert.equal(deploy().status, 0);
  assert.deepEqual(ran().slice(3), ['browser build', 'compose up --services', 'live', 'desktop']);
});

test('线上实测没过：这次部署算没成功，再跑一次会重来；服务器上的代码分叉了就停在更新代码，不动服务', (t) => {
  const { server, push, deploy, ran, status } = setup(t);
  const sha = push('a.txt', '1');
  writeFileSync(path.join(server, 'fail-live'), '');
  const failed = deploy();
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /部署没成功：「线上实测」没成功/);
  assert.partialDeepStrictEqual(status(), { sha, ok: false, step: '线上实测' });
  rmSync(path.join(server, 'fail-live'));
  assert.equal(deploy().status, 0);
  assert.equal(status().ok, true);
  // 服务器上多了自己的提交：只快进，合不上就停
  const before = ran().length;
  writeFileSync(path.join(server, 'local.txt'), 'x');
  git(server, 'add', '-A');
  git(server, 'commit', '--quiet', '-m', 'local');
  push('b.txt', '2');
  const diverged = deploy();
  assert.equal(diverged.status, 1);
  assert.match(diverged.stdout, /部署没成功：git merge --ff-only origin\/main 没成功/);
  assert.equal(ran().length, before);
});

test('部署的输出不进镜像的构建上下文：进了的话每构建一个镜像缓存都失效，最后会全部并行重建一遍', () => {
  const root = path.resolve(import.meta.dirname, '..');
  // 拿整个仓库当上下文的两份排除清单（harness-render 那份是只放行清单，不用管）
  for (const file of ['.dockerignore', 'infra/images/entry/Dockerfile.dockerignore']) {
    const ignored = readFileSync(path.join(root, file), 'utf8').split(/\r?\n/);
    assert.ok(ignored.includes('.deploy'), `${file} 要排除 .deploy`);
    assert.ok(ignored.includes('downloads'), `${file} 要排除 downloads`);
  }
});
