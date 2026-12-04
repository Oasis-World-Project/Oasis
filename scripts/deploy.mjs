#!/usr/bin/env node
// 部署（CD）：在服务器上把线上更新到 origin/main。推到 main、检查通过后，GitHub Actions 的 deploy 任务用
// 部署钥匙连上服务器——那把钥匙只能跑这一个脚本（authorized_keys 里写死的命令，见 docs/ops/部署.md）；
// 手动更新也是跑它。只用 Node 自带的模块：服务器上每次都从 origin/main 取最新的这一份来跑，不依赖装了什么。
// 在仓库根目录（服务器上是 /opt/oasis）运行：
//   node scripts/deploy.mjs           发起并跟着看。没有部署在跑：线上已经是 origin/main 就什么都不做，不是就起
//                                     一次（和这次连接脱开——连接断了、Actions 的任务被新的一次推送取消了，它照样
//                                     做完）。然后把它的输出一直打出来，用它的结果当退出码。已有一次在跑：先跟着
//                                     看完，origin/main 还比它新就接着再起一次。
//   node scripts/deploy.mjs --run     真正干活的那个（上面起的）：占住锁 → 代码快进到 origin/main → 检查用的浏览器
//                                     镜像的配方变了就重建 → 重建并换上各服务（compose.mjs，数据库迁移在服务启动时
//                                     自己跑）→ 线上实测（live-check.mjs）→ 拉最新的桌面版安装包（desktop-release.mjs，
//                                     桌面版的自动更新从这里取）→ 记下结果。
//   node scripts/deploy.mjs --status  最近一次部署的结果。
// 锁、输出、结果都在 .deploy/ 下（不进仓库）。
import { spawn, spawnSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const ROOT = process.cwd();
const STATE = path.join(ROOT, '.deploy');
const LOCK = path.join(STATE, 'lock');
const LOG = path.join(STATE, 'deploy.log');
const STATUS = path.join(STATE, 'status.json');
const say = (line = '') => console.log(line);

function git(...args) {
  const done = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  if (done.status !== 0) throw new Error(`git ${args.join(' ')} 没成功：${done.stderr.trim()}`);
  return done.stdout.trim();
}
const short = (sha) => sha.slice(0, 7);

/** 最近一次部署的结果：部署到哪个提交、成没成、停在哪一步 */
function readStatus() {
  try {
    return JSON.parse(readFileSync(STATUS, 'utf8'));
  } catch {
    return undefined;
  }
}

/** 正在跑的那次部署的进程号；没有在跑的（或锁是上次意外留下的）是 undefined */
function runningPid() {
  let pid;
  try {
    pid = Number(readFileSync(LOCK, 'utf8'));
    process.kill(pid, 0);
    return pid;
  } catch {
    return undefined;
  }
}

// ---------- 真正干活的那个 ----------

/** 跑一步：输出直接进这次部署的输出里；没成功就抛错，部署停在这一步 */
function step(name, command, args) {
  const startedAt = Date.now();
  say(`\n== ${name}`);
  writeStatus({ step: name });
  const done = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' });
  if (done.status !== 0)
    throw new Error(`「${name}」没成功（退出码 ${done.status ?? done.signal}）`);
  say(`== ${name}：用了 ${Math.round((Date.now() - startedAt) / 1000)} 秒`);
}

let status = {};
function writeStatus(patch) {
  status = { ...status, ...patch };
  writeFileSync(STATUS, `${JSON.stringify(status, null, 2)}\n`);
}

function run() {
  mkdirSync(STATE, { recursive: true });
  if (runningPid()) throw new Error('已经有一次部署在跑');
  writeFileSync(LOCK, String(process.pid));
  try {
    const before = git('rev-parse', 'HEAD');
    const target = git('rev-parse', 'origin/main');
    status = { sha: target, before, startedAt: new Date().toISOString(), ok: false };
    say(`部署 ${short(before)} → ${short(target)}（${new Date().toISOString()}）`);
    writeStatus({ step: '更新代码' });
    // 只快进：服务器上的代码不该有自己的提交和改动，有就停下来让人看
    git('merge', '--ff-only', 'origin/main');
    const changed = before === target ? [] : git('diff', '--name-only', before, target).split('\n');
    say(`这次变了 ${changed.length} 个文件`);
    // 沙箱镜像的配方变了：线上的云端沙箱租的是 E2B 的模板，要在开发机上另外重建，这里只提醒
    if (changed.some((file) => file.startsWith('infra/images/harness-sandbox-')))
      say('注意：沙箱镜像的配方变了，线上用的 E2B 模板要在开发机上重建（pnpm sandbox:e2b）');
    if (changed.some((file) => file.startsWith('infra/images/inspector-browser/')))
      step('重建检查用的浏览器镜像', process.execPath, ['scripts/browser.mjs', 'build']);
    step('重建并换上各服务', process.execPath, ['scripts/compose.mjs', 'up', '--services']);
    step('线上实测', process.execPath, ['scripts/live-check.mjs']);
    step('拉桌面版安装包', process.execPath, ['scripts/desktop-release.mjs']);
    writeStatus({ ok: true, step: '完成', finishedAt: new Date().toISOString() });
    say(`\n部署完成：线上现在是 ${short(target)}`);
  } catch (err) {
    writeStatus({ error: err.message, finishedAt: new Date().toISOString() });
    say(`\n部署没成功：${err.message}`);
    process.exitCode = 1;
  } finally {
    rmSync(LOCK, { force: true });
  }
}

// ---------- 发起并跟着看 ----------

/** 把输出文件里从 offset 往后新写的内容打出来，返回读到了哪里 */
function drain(offset) {
  if (!existsSync(LOG)) return offset;
  const size = statSync(LOG).size;
  if (size <= offset) return offset;
  const fd = openSync(LOG, 'r');
  const buffer = Buffer.alloc(size - offset);
  readSync(fd, buffer, 0, buffer.length, offset);
  closeSync(fd);
  process.stdout.write(buffer);
  return size;
}

/** 跟着正在跑的那次部署看，直到它结束 */
async function follow(offset) {
  let at = offset;
  while (runningPid()) {
    at = drain(at);
    await delay(1000);
  }
  drain(at);
}

async function launch() {
  mkdirSync(STATE, { recursive: true });
  git('fetch', '--quiet', 'origin', 'main');
  const target = git('rev-parse', 'origin/main');
  if (runningPid()) {
    say(`已有一次部署在跑，先跟着它看（从头）：`);
    await follow(0);
  }
  const last = readStatus();
  if (last?.sha === target && last.ok && git('rev-parse', 'HEAD') === target) {
    say(`线上已经是 ${short(target)}，不用部署`);
    return;
  }
  // 起一次新的：和这次连接脱开，输出进文件
  const out = openSync(LOG, 'w');
  const child = spawn(process.execPath, [import.meta.filename, '--run'], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', out, out],
  });
  child.unref();
  closeSync(out);
  // 等它开始（占住锁，或者一上来就结束了：结果换成了这一次的）
  const started = () => runningPid() || readStatus()?.startedAt !== last?.startedAt;
  for (let waited = 0; waited < 100 && !started(); waited += 1) await delay(100);
  await follow(0);
  const result = readStatus();
  if (!(result?.sha === target && result.ok)) process.exitCode = 1;
}

const [mode] = process.argv.slice(2);
if (!existsSync(path.join(ROOT, '.git'))) {
  console.error('要在仓库根目录运行（服务器上是 /opt/oasis）');
  process.exit(2);
} else if (mode === '--run') run();
else if (mode === '--status') say(JSON.stringify(readStatus() ?? null, null, 2));
else if (mode === undefined) await launch();
else {
  console.error('用法：node scripts/deploy.mjs [--status]');
  process.exit(2);
}
