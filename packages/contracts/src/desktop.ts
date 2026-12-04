// 桌面端（Electron）给页面开放的接口：preload 用 contextBridge 挂在 window.oasisDesktop 上。
// 只开放这几个明确的能力；写文件只能写进用户自己选的同步文件夹。旧版桌面端没有的能力是可选的，页面按有没有来判断。

export interface DesktopSyncStatus {
  /** 用户选的同步文件夹；还没选为 null */
  folder: string | null;
  /** 已经同步到这个文件夹的成果 id（用户在电脑上删了也算同步过，不会再下回来） */
  synced: string[];
}

export interface OasisDesktop {
  syncStatus(): Promise<DesktopSyncStatus>;
  /** 弹出系统对话框选文件夹；用户取消时返回 null */
  chooseSyncFolder(): Promise<string | null>;
  /**
   * 把一个成果写进同步文件夹的 relativePath（相对路径，不能跳出文件夹）。
   * artifactId：成果 id；同一个成果修改后原地换成新版时是「id@新摘要」，这样会再同步一次。
   * replacesSha256：修改出的新版要替换的旧文件摘要；那里的文件正是旧版（用户没改过）就覆盖，
   * 否则另存为「名字 (新版).扩展名」。
   */
  beginSyncedFile(
    artifactId: string,
    relativePath: string,
    size: number,
    sha256?: string | null,
    replacesSha256?: string | null,
  ): Promise<string | null>;
  appendSyncedFile(token: string, data: Uint8Array): Promise<void>;
  finishSyncedFile(token: string): Promise<void>;
  abortSyncedFile(token: string): Promise<void>;
  /** 在文件管理器里打开同步文件夹 */
  openSyncFolder(): Promise<void>;
  /** 在你的电脑上干活：这台电脑的设备号、连没连上 Oasis。旧版桌面端没有这个能力 */
  deviceStatus?(): Promise<DesktopDevice>;
  /**
   * 弹出系统对话框选 AI 干活的项目文件夹（Windows 上顺手给自己加上这个文件夹的完全控制，dsh 的沙箱要）；
   * 用户取消时返回 null。旧版桌面端没有这个能力
   */
  chooseProjectFolder?(): Promise<DesktopProjectFolder | null>;
  /**
   * 一段对话没选过文件夹时用的那个：「文档\Oasis\<对话名>」，没有就建好（同名的接着用），并登记成可以干活的
   * 文件夹。旧版桌面端没有这个能力
   */
  defaultProjectFolder?(name: string): Promise<DesktopProjectFolder>;
  /** 自动更新：现在的版本、新版本下没下好（见 DesktopUpdate）。旧版桌面端没有这个能力 */
  update?(): Promise<DesktopUpdate>;
  /**
   * 退出并装上下好的新版本，装好自己重新打开。没有下好的、这台电脑上有本地任务在做时不装，返回 false。
   * 旧版桌面端没有这个能力
   */
  installUpdate?(): Promise<boolean>;
}

/**
 * 桌面版的更新（用户 2026-12-04 定）：后台只下变了的部分，下好了页面问「现在更新 / 下次再说」，下次再说的退出时
 * 自动装上。idle：没有新的（或从源码跑的，不更新）；downloading：在下；ready：下好了；busy：下好了，但这台电脑上
 * 有本地任务在做，做完再装
 */
export interface DesktopUpdate {
  /** 现在的版本 */
  version: string;
  status: 'idle' | 'downloading' | 'ready' | 'busy';
  /** 下好（或在下）的那个版本 */
  next?: string;
}

/** 这台电脑接 Oasis 的活的情况 */
export interface DesktopDevice {
  /** 这台电脑的设备号（存在桌面版自己的数据目录里） */
  deviceId: string;
  /** 连上了 Oasis（登录着、网络通），能接活 */
  connected: boolean;
  /** 接不了活的原因（如没装 Node.js 24）；没问题为 null */
  problem: string | null;
}

export interface DesktopProjectFolder {
  deviceId: string;
  folder: string;
}

/** 单个同步文件的大小上限（主进程也会检查） */
export const DESKTOP_SYNC_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/** 主进程和 preload 之间的 IPC 频道名 */
export const DESKTOP_CHANNELS = {
  status: 'oasis:sync-status',
  choose: 'oasis:sync-choose',
  begin: 'oasis:sync-begin',
  append: 'oasis:sync-append',
  finish: 'oasis:sync-finish',
  abort: 'oasis:sync-abort',
  open: 'oasis:sync-open',
  device: 'oasis:device-status',
  project: 'oasis:project-choose',
  projectDefault: 'oasis:project-default',
  update: 'oasis:update-status',
  install: 'oasis:update-install',
} as const;
