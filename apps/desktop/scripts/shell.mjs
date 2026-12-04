// 桌面版的壳：主进程和 preload 各打成一个文件（esbuild）。打安装包（dist.mjs）和算壳的指纹（fingerprint.mjs）
// 都用这一段，指纹算的就是打进安装包的那两个文件。
import path from 'node:path';
import { build as bundle } from 'esbuild';

/** 自带的 Node：和沙箱镜像里的是同一个版本（infra/images/harness-sandbox-base/Dockerfile 的 NODE_IMAGE） */
export const NODE = {
  version: '24.21.0',
  sha256: '158f7685b44de51f6c0df1d153526cbcd3e1bc739a8dfc607721cef75de9e541',
};

export const ROOT = path.resolve(import.meta.dirname, '..');

/** 把壳的两个文件打进 outDir：main.js、preload.cjs。root：壳的源码在哪（测试里是一份拷贝） */
export async function bundleShell(outDir, root = ROOT) {
  const shared = {
    bundle: true,
    platform: 'node',
    target: 'node24',
    logLevel: 'warning',
    // 打出来的文件里记的路径都相对这个目录：在哪台机器上打都一样
    absWorkingDir: root,
  };
  await bundle({
    ...shared,
    entryPoints: ['src/main.ts'],
    outfile: path.join(outDir, 'main.js'),
    format: 'esm',
    // ws 的两个可选加速模块没装，运行时它自己会退回纯 JS 的实现
    external: ['electron', 'bufferutil', 'utf-8-validate'],
    // 打进来的 CommonJS 依赖（ws、tar-stream、electron-updater）要用 require 取 Node 自带的模块
    banner: {
      js: "import { createRequire as oasisCreateRequire } from 'node:module';\nconst require = oasisCreateRequire(import.meta.url);",
    },
  });
  await bundle({
    ...shared,
    entryPoints: ['src/preload.cts'],
    outfile: path.join(outDir, 'preload.cjs'),
    format: 'cjs',
    external: ['electron'],
  });
}
