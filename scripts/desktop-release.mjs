#!/usr/bin/env node
// 把最新的桌面版安装包从 GitHub Release 拉到服务器的 downloads/（部署时跑，见 deploy.mjs；入口从 /download/ 发出去）。
// CI 只在壳变了时打包、发成 desktop-v<版本> 的 Release（安装包、.blockmap、latest.yml），这里看最新的那个：
//   - 本地已经有、latest.yml 也是它：什么都不做；
//   - 没有：先下成 .part、按 latest.yml 里的 SHA-512 和大小核对再改名，blockmap 同样先 .part 再改名，
//     latest.yml 最后换（桌面版按它找新版本，不会看到指向半截文件的清单），官网页下载的固定名字指到新的；
//   - 旧的：安装包只留最近 2 个（每个 200 多 MB），blockmap 留最近 10 个（增量下载要拿旧版的比对，每个几百 KB）。
// 没有桌面版的 Release 时什么都不做。下载、核对没成功就退出码 1（这次部署记成没成功）。只用 Node 自带的模块。
// 在仓库根目录运行：node scripts/desktop-release.mjs
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

const REPO = 'Oasis-World-Project/Oasis';
const RELEASES =
  process.env.OASIS_RELEASES_URL ?? `https://api.github.com/repos/${REPO}/releases?per_page=30`;
const DOWNLOADS = path.join(process.cwd(), 'downloads');
/** 官网页「下载 Windows 版」指向的固定名字 */
const LATEST = 'Oasis-Setup-x64.exe';
const KEEP_INSTALLERS = 2;
const KEEP_BLOCKMAPS = 10;
const INSTALLER = /^Oasis-Setup-(\d+)\.(\d+)\.(\d+)-x64\.exe$/;
const say = (line) => console.log(line);

/** latest.yml 里要用的几样：版本、安装包的名字、SHA-512（base64）、大小 */
export function readLatest(text) {
  const field = (name) => text.match(new RegExp(`^${name}:\\s*'?([^'\\n]+)'?\\s*$`, 'm'))?.[1];
  const version = field('version');
  const file = field('path');
  const sha512 = field('sha512');
  const size = Number(text.match(/^\s+size:\s*(\d+)\s*$/m)?.[1]);
  if (!version || !file || !sha512 || !Number.isFinite(size))
    throw new Error('latest.yml 里少了版本、安装包名字、SHA-512 或大小');
  return { version, file, sha512, size };
}

/** 安装包按版本从新到旧排；blockmap 跟着它的安装包 */
function byVersion(names, suffix = '') {
  const versionOf = (name) =>
    name
      .slice(0, name.length - suffix.length)
      .match(INSTALLER)
      ?.slice(1)
      .map(Number);
  return names
    .filter((name) => name.endsWith(suffix) && versionOf(name))
    .sort((a, b) => {
      const [x, y] = [versionOf(a), versionOf(b)];
      for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return y[i] - x[i];
      return 0;
    });
}

async function fetchOk(url, what, accept = 'application/octet-stream') {
  const response = await fetch(url, { headers: { 'user-agent': 'oasis-deploy', accept } });
  if (!response.ok) throw new Error(`下载${what}没成功（${response.status}）：${url}`);
  return response;
}

/** 先下成 .part（check 核对内容）再改名 */
async function download(url, target, what, check) {
  const data = Buffer.from(await (await fetchOk(url, what)).arrayBuffer());
  check?.(data);
  writeFileSync(`${target}.part`, data);
  renameSync(`${target}.part`, target);
  return data;
}

/** 固定名字指到新的那个：先建好新的链接再换上去（换的那一下是原子的） */
function point(file) {
  const link = path.join(DOWNLOADS, LATEST);
  rmSync(`${link}.part`, { force: true });
  symlinkSync(file, `${link}.part`);
  renameSync(`${link}.part`, link);
}

function prune() {
  const names = readdirSync(DOWNLOADS).filter((name) => !name.endsWith('.part'));
  const installers = byVersion(names);
  const blockmaps = byVersion(names, '.blockmap');
  for (const name of [...installers.slice(KEEP_INSTALLERS), ...blockmaps.slice(KEEP_BLOCKMAPS)]) {
    rmSync(path.join(DOWNLOADS, name), { force: true });
    say(`删掉旧的 ${name}`);
  }
}

export async function pullDesktopRelease() {
  const releases = await (
    await fetchOk(RELEASES, ' Release 列表', 'application/vnd.github+json')
  ).json();
  const release = releases.find(
    (item) => !item.draft && !item.prerelease && item.tag_name?.startsWith('desktop-v'),
  );
  if (!release) {
    say('还没有桌面版的 Release，不用拉');
    return;
  }
  const asset = (name) => release.assets.find((item) => item.name === name);
  const manifest = asset('latest.yml');
  if (!manifest) throw new Error(`${release.tag_name} 里没有 latest.yml`);
  const yml = Buffer.from(
    await (await fetchOk(manifest.browser_download_url, ' latest.yml')).arrayBuffer(),
  );
  const latest = readLatest(yml.toString('utf8'));
  mkdirSync(DOWNLOADS, { recursive: true });
  const installer = path.join(DOWNLOADS, latest.file);
  const current = path.join(DOWNLOADS, 'latest.yml');
  if (existsSync(installer) && existsSync(current) && readFileSync(current).equals(yml)) {
    say(`桌面版已经是 ${latest.version}`);
    prune();
    return;
  }
  say(`拉桌面版 ${latest.version}（${release.tag_name}）`);
  const exe = asset(latest.file);
  const blockmap = asset(`${latest.file}.blockmap`);
  if (!exe || !blockmap) throw new Error(`${release.tag_name} 里缺安装包或它的 blockmap`);
  if (!existsSync(installer))
    await download(exe.browser_download_url, installer, '安装包', (data) => {
      const sha512 = createHash('sha512').update(data).digest('base64');
      if (data.length !== latest.size || sha512 !== latest.sha512)
        throw new Error(`下到的安装包和 latest.yml 对不上（${data.length} 字节）`);
    });
  await download(blockmap.browser_download_url, `${installer}.blockmap`, ' blockmap', (data) => {
    if (data.length !== blockmap.size) throw new Error('下到的 blockmap 大小不对');
  });
  point(latest.file);
  // 清单最后换：桌面版看到新版本时，安装包和 blockmap 都已经在了
  writeFileSync(`${current}.part`, yml);
  renameSync(`${current}.part`, current);
  say(`桌面版换成了 ${latest.version}`);
  prune();
}

if (process.argv[1] === import.meta.filename)
  await pullDesktopRelease().catch((err) => {
    console.error(`拉桌面版安装包没成功：${err.message}`);
    process.exitCode = 1;
  });
