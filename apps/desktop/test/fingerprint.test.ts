// 壳的指纹：同一份代码算出来一样（CI 据此判断要不要打安装包、发新版本）；壳的代码、打包脚本变了就变。
// 网页、各服务不在里面：它们变了指纹不变，桌面版不提示更新。
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error 打包脚本是纯 JS
import { fingerprint } from '../scripts/fingerprint.mjs';
// @ts-expect-error 打包脚本是纯 JS
import { ROOT } from '../scripts/shell.mjs';

const of = (root?: string) => fingerprint(root) as Promise<string>;

describe('壳的指纹', () => {
  it('同一份代码算出来一样（在哪个目录算都一样）；壳的代码、打包脚本改一个字就变', async () => {
    const first = await of();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    // 拷一份壳在旁边改：和包目录一样深、依赖指到包的 node_modules，打出来的文件里记的路径才一样
    const copy = mkdtempSync(path.join(ROOT as string, '..', '.fingerprint-test-'));
    try {
      // tsconfig 也要：esbuild 按它决定要不要加 "use strict" 这些
      for (const item of ['src', 'scripts', 'assets', 'tsconfig.json'])
        cpSync(path.join(ROOT as string, item), path.join(copy, item), { recursive: true });
      symlinkSync(
        path.join(ROOT as string, 'node_modules'),
        path.join(copy, 'node_modules'),
        'junction',
      );
      expect(await of(copy)).toBe(first);
      const updater = path.join(copy, 'src', 'updater.ts');
      writeFileSync(updater, readFileSync(updater, 'utf8').replace('4 * 60 * 60', '3 * 60 * 60'));
      const changed = await of(copy);
      expect(changed).not.toBe(first);
      const dist = path.join(copy, 'scripts', 'dist.mjs');
      writeFileSync(dist, `${readFileSync(dist, 'utf8')}\n// 改了打包配置\n`);
      expect(await of(copy)).not.toBe(changed);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
