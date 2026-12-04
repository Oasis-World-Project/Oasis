// 桌面版自动更新（用户 2026-12-04 定）：装好的版本在后台问服务器（<网页的网址>/download/latest.yml，打包时写进
// 安装包的 app-update.yml）有没有新版本，有就在后台只下变了的部分（electron-updater 的增量下载：按块比对新旧两个
// 安装包，没变的块从这台电脑上留着的旧安装包里取）。下好了页面问「现在更新 / 下次再说」；下次再说的退出时自动装上。
// 这台电脑上有本地任务在做时不让「现在更新」（装的时候要关掉桌面版，正在跑的 dsh 会停）。
// 不签名：electron-updater 只在安装包写了发布者名字时才验签名，我们没写；下到的文件按 latest.yml 里的 SHA-512 核对。
// 从源码跑（pnpm desktop）时不启用。
import type { DesktopUpdate } from '@oasis/contracts/desktop';

/** electron-updater 的 autoUpdater 里用到的那几样（测试里换成假的） */
export interface UpdateSource {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(
    event: 'update-available' | 'update-downloaded',
    listener: (info: { version: string }) => void,
  ): unknown;
  on(event: 'update-not-available', listener: () => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
}

/** 多久再问一次有没有新版本 */
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

export function createUpdater(deps: {
  source: UpdateSource;
  /** 现在的版本 */
  version: string;
  /** 这台电脑上有本地任务在做 */
  busy: () => boolean;
  log: (line: string) => void;
  everyMs?: number;
}) {
  const { source, log } = deps;
  let status: 'idle' | 'downloading' | 'ready' = 'idle';
  let next: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  // 发现了就在后台下；下好了没点「现在更新」的，退出时装上
  source.autoDownload = true;
  source.autoInstallOnAppQuit = true;
  source.on('update-available', (info) => {
    if (status === 'ready') return;
    status = 'downloading';
    next = info.version;
    log(`有新版本 ${info.version}，在后台下`);
  });
  source.on('update-downloaded', (info) => {
    status = 'ready';
    next = info.version;
    log(`新版本 ${info.version} 下好了`);
  });
  source.on('update-not-available', () => {
    if (status === 'downloading') status = 'idle';
  });
  source.on('error', (err) => {
    log(`更新没成功：${err.message}`);
    // 没下完就算了，下次问的时候再下；已经下好的还在
    if (status === 'downloading') {
      status = 'idle';
      next = undefined;
    }
  });
  const check = () =>
    source
      .checkForUpdates()
      .catch((err: unknown) => log(`问新版本没成功：${err instanceof Error ? err.message : err}`));

  return {
    /** 现在问一次，之后每隔一段时间再问 */
    start() {
      void check();
      timer = setInterval(() => void check(), deps.everyMs ?? CHECK_EVERY_MS);
      timer.unref();
    },
    state(): DesktopUpdate {
      return {
        version: deps.version,
        status: status === 'ready' && deps.busy() ? 'busy' : status,
        ...(next ? { next } : {}),
      };
    },
    /** 退出、装上、自己重新打开；没下好、有本地任务在做时不装（返回 false） */
    install(): boolean {
      if (status !== 'ready' || deps.busy()) return false;
      log(`退出并装上 ${next}`);
      source.quitAndInstall(true, true);
      return true;
    },
    stop() {
      clearInterval(timer);
    },
  };
}

export type Updater = ReturnType<typeof createUpdater>;
