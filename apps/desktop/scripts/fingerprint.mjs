// 壳的指纹：壳没变就不打安装包、不发新版本（改网页、改服务部署完就生效，桌面版不用更新，也不提示）。
// CI 的检查任务里算，和最近一次发布的比（发布说明里记着「fingerprint: …」，见 .github/workflows/ci.yml）。
// 算的是打进安装包的壳的两个文件（和 dist.mjs 打的是同一份，见 shell.mjs），加上自带的 Node、dsh、Electron、
// 打包和更新用的两个库的版本、打包脚本本身，和程序的图标。
// 用法（先 pnpm --filter @oasis/contracts build）：node apps/desktop/scripts/fingerprint.mjs → 一行十六进制
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DSH_VERSION } from '@oasis/contracts/device';
import { bundleShell, NODE, ROOT } from './shell.mjs';

const require = createRequire(import.meta.url);
const versionOf = (name) =>
  JSON.parse(readFileSync(require.resolve(`${name}/package.json`), 'utf8')).version;

/** root：壳的源码和打包脚本在哪（测试里是一份拷贝） */
export async function fingerprint(root = ROOT) {
  const out = mkdtempSync(path.join(tmpdir(), 'oasis-shell-'));
  try {
    await bundleShell(out, root);
    const hash = createHash('sha256');
    const add = (label, data) => hash.update(`${label}\0`).update(data).update('\0');
    add('main.js', readFileSync(path.join(out, 'main.js')));
    add('preload.cjs', readFileSync(path.join(out, 'preload.cjs')));
    add(
      'versions',
      JSON.stringify({
        node: NODE.version,
        dsh: DSH_VERSION,
        electron: versionOf('electron'),
        builder: versionOf('electron-builder'),
        updater: versionOf('electron-updater'),
      }),
    );
    for (const script of ['dist.mjs', 'shell.mjs'])
      add(script, readFileSync(path.join(root, 'scripts', script)));
    // 程序的图标换了也要重新打包
    add('icon.ico', readFileSync(path.join(root, 'assets', 'icon.ico')));
    return hash.digest('hex');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (process.argv[1] === import.meta.filename) console.log(await fingerprint());
