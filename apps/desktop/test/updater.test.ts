// 桌面版的自动更新：问到新版本就在后台下，下好了才告诉页面；有本地任务在做时不让现在装；没下好、没有新的不装；
// 下次再说的退出时自动装（交给 electron-updater 的 autoInstallOnAppQuit）。
import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { createUpdater, type UpdateSource } from '../src/updater.ts';

/** 假的更新源：记着问了几次、装了没有，事件由测试发 */
function fakeSource() {
  const events = new EventEmitter();
  const source = {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    checks: 0,
    installed: [] as [boolean | undefined, boolean | undefined][],
    fail: false,
    async checkForUpdates() {
      source.checks += 1;
      if (source.fail) throw new Error('连不上');
      return null;
    },
    quitAndInstall(silent?: boolean, run?: boolean) {
      source.installed.push([silent, run]);
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      events.on(event, listener);
      return source;
    },
    emit: (event: string, ...args: unknown[]) => events.emit(event, ...args),
  };
  return source;
}

describe('桌面版的自动更新', () => {
  it('问到新版本在后台下，下好了才是 ready；点「现在更新」静默装好、自己重新打开', async () => {
    const source = fakeSource();
    const logs: string[] = [];
    const updater = createUpdater({
      source: source as unknown as UpdateSource,
      version: '0.1.7',
      busy: () => false,
      log: (line) => logs.push(line),
    });
    expect([source.autoDownload, source.autoInstallOnAppQuit]).toEqual([true, true]);
    updater.start();
    expect(source.checks).toBe(1);
    expect(updater.state()).toEqual({ version: '0.1.7', status: 'idle' });
    // 还没下好：不装
    source.emit('update-available', { version: '0.1.9' });
    expect(updater.state()).toEqual({ version: '0.1.7', status: 'downloading', next: '0.1.9' });
    expect(updater.install()).toBe(false);
    source.emit('update-downloaded', { version: '0.1.9' });
    expect(updater.state()).toEqual({ version: '0.1.7', status: 'ready', next: '0.1.9' });
    expect(updater.install()).toBe(true);
    expect(source.installed).toEqual([[true, true]]);
    updater.stop();
  });

  it('有本地任务在做：下好了也是 busy，不让现在装；做完了再装', () => {
    const source = fakeSource();
    let working = true;
    const updater = createUpdater({
      source: source as unknown as UpdateSource,
      version: '0.1.7',
      busy: () => working,
      log: () => undefined,
    });
    source.emit('update-downloaded', { version: '0.1.9' });
    expect(updater.state().status).toBe('busy');
    expect(updater.install()).toBe(false);
    expect(source.installed).toEqual([]);
    working = false;
    expect(updater.state().status).toBe('ready');
    expect(updater.install()).toBe(true);
  });

  it('下到一半出错：回到没有新的，下次问的时候再下；问不到不报错；每隔一段时间再问', async () => {
    const source = fakeSource();
    const logs: string[] = [];
    const updater = createUpdater({
      source: source as unknown as UpdateSource,
      version: '0.1.7',
      busy: () => false,
      log: (line) => logs.push(line),
      everyMs: 20,
    });
    source.fail = true;
    updater.start();
    await new Promise((resolve) => setTimeout(resolve, 70));
    expect(source.checks).toBeGreaterThanOrEqual(3);
    expect(logs.some((line) => line.includes('问新版本没成功：连不上'))).toBe(true);
    source.emit('update-available', { version: '0.1.9' });
    source.emit('error', new Error('断了'));
    expect(updater.state()).toEqual({ version: '0.1.7', status: 'idle' });
    // 已经下好的，后来再出错（比如又问了一次没问到）：还在
    source.emit('update-downloaded', { version: '0.1.9' });
    source.emit('error', new Error('又断了'));
    expect(updater.state().status).toBe('ready');
    updater.stop();
  });
});
