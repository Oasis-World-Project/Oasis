// Oasis 桌面端主进程：一个加载 Web 外壳的窗口。
// 安全默认值：渲染进程隔离 + 沙箱 + 不开放 Node；外部链接交给系统浏览器；权限申请只放行自己页面的
// 麦克风（和数字人对话），摄像头等别的一律拒绝。
// 给页面开放的能力只有 preload 里的几个：把成果同步到用户选的文件夹、
// 选 AI 干活的项目文件夹和看这台电脑连没连上（在你的电脑上干活，见 device.ts）、桌面版的更新（updater.ts）。
import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DESKTOP_CHANNELS } from '@oasis/contracts/desktop';
import { SESSION_COOKIE } from '@oasis/contracts/identity';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  nativeTheme,
  session,
  shell,
} from 'electron';
import { createDeviceClient, type DeviceClient } from './device.ts';
import { createDshRuntime } from './dsh-runtime.ts';
import { createSyncFolder, freePath, type SyncFolder } from './sync-folder.ts';
import { createUpdater, type Updater } from './updater.ts';

const envFile = path.join(import.meta.dirname, '..', '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

/** 装好的版本（安装包）：窗口加载哪个网址写在包里的 app.json（打包时定的，见 scripts/dist.mjs） */
const packaged = app.isPackaged
  ? (JSON.parse(readFileSync(path.join(import.meta.dirname, 'app.json'), 'utf8')) as {
      webUrl: string;
    })
  : undefined;
const webUrl = process.env.OASIS_WEB_URL ?? packaged?.webUrl;
if (!webUrl) {
  process.stderr.write('缺少 OASIS_WEB_URL：请先运行 pnpm env:init，或设置这个环境变量\n');
  process.exit(1);
}
const appOrigin = new URL(webUrl).origin;

/** 不是本应用自己的页面，一律不在窗口里打开。 */
function isExternal(url: string): boolean {
  try {
    return new URL(url).origin !== appOrigin;
  } catch {
    return true;
  }
}

/** Chromium 自带的 PDF 查看器（扩展编号是固定的）：框里打开 PDF 时会再转到这里显示。 */
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';

function openInBrowser(url: string): void {
  if (/^https?:\/\//.test(url)) void shell.openExternal(url);
}

/** 开发期 Vite 可能还没起来：每秒重试一次，最多等 30 秒。 */
async function loadWithRetry(win: BrowserWindow, url: string, attempts = 30): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await win.loadURL(url);
      return;
    } catch (err) {
      if (attempt >= attempts) throw err;
      await delay(1_000);
    }
  }
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1280,
    minHeight: 720,
    title: 'Oasis',
    // 打开窗口、页面还没画出来时的底色：和网页的窗口底色一致，跟着系统的浅色、深色外观
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#161617' : '#F5F5F7',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      preload: path.join(import.meta.dirname, 'preload.cjs'),
    },
  });
  win.webContents.setWindowOpenHandler(({ url, disposition }) => {
    // 文件框没有脚本/弹窗能力；仅主页面的用户点击交给系统浏览器。
    if (disposition !== 'new-window') openInBrowser(url);
    return { action: 'deny' };
  });
  // 页面里的框只许打开本应用自己的地址（成果文件、配套 PDF）和内置 PDF 查看器，框里的网页想跳去别处
  // 一律拦下。以前框的跳转全拦，画布里的 PDF 因此一片空白，只有成果页的「编辑」里用 pdf.js 画的那一份看得到（2026-11-14 查明）。
  win.webContents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame || !isExternal(event.url) || event.url.startsWith(PDF_VIEWER)) return;
    event.preventDefault();
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isExternal(url)) return;
    event.preventDefault();
    openInBrowser(url);
  });
  return win;
}

/** 只接受本应用自己页面发来的请求 */
function fromApp(event: IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url ?? '';
  if (event.senderFrame !== event.sender.mainFrame || isExternal(url))
    throw new Error('不接受这个页面的请求');
}

/** 弹出系统对话框选一个文件夹（挂在发起请求的窗口上）；取消时返回 undefined */
async function pickFolder(event: IpcMainInvokeEvent, title: string): Promise<string | undefined> {
  const owner = BrowserWindow.fromWebContents(event.sender);
  const options = {
    title,
    properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
  };
  const result = owner
    ? await dialog.showOpenDialog(owner, options)
    : await dialog.showOpenDialog(options);
  return result.canceled ? undefined : result.filePaths[0];
}

/** 同步到电脑：选文件夹、看状态、写文件、打开文件夹 */
function registerSync(sync: SyncFolder): void {
  ipcMain.handle(DESKTOP_CHANNELS.status, (event) => {
    fromApp(event);
    return sync.status();
  });
  ipcMain.handle(DESKTOP_CHANNELS.choose, async (event) => {
    fromApp(event);
    const folder = await pickFolder(event, '选一个文件夹，任务的成果会自动存进去');
    if (!folder) return null;
    await sync.setFolder(folder);
    return sync.folder();
  });
  ipcMain.handle(
    DESKTOP_CHANNELS.begin,
    (event, id: unknown, relative: unknown, size: unknown, sha256: unknown, replaces: unknown) => {
      fromApp(event);
      if (
        typeof id !== 'string' ||
        typeof relative !== 'string' ||
        typeof size !== 'number' ||
        (sha256 != null && typeof sha256 !== 'string') ||
        (replaces != null && typeof replaces !== 'string')
      )
        throw new Error('参数不合格');
      return sync.begin(
        id,
        relative,
        size,
        sha256 as string | null | undefined,
        replaces as string | null | undefined,
      );
    },
  );
  ipcMain.handle(DESKTOP_CHANNELS.append, (event, token: unknown, data: unknown) => {
    fromApp(event);
    if (typeof token !== 'string' || !(data instanceof Uint8Array)) throw new Error('参数不合格');
    return sync.append(token, data);
  });
  ipcMain.handle(DESKTOP_CHANNELS.finish, (event, token: unknown) => {
    fromApp(event);
    if (typeof token !== 'string') throw new Error('参数不合格');
    return sync.finish(token);
  });
  ipcMain.handle(DESKTOP_CHANNELS.abort, (event, token: unknown) => {
    fromApp(event);
    if (typeof token !== 'string') throw new Error('参数不合格');
    return sync.abort(token);
  });
  ipcMain.handle(DESKTOP_CHANNELS.open, async (event) => {
    fromApp(event);
    const folder = await sync.folder();
    if (folder) await shell.openPath(folder);
  });
}

/** 在你的电脑上干活：选 AI 干活的项目文件夹、看这台电脑连没连上 Oasis */
function registerDevice(device: DeviceClient): void {
  ipcMain.handle(DESKTOP_CHANNELS.device, (event) => {
    fromApp(event);
    return device.status();
  });
  ipcMain.handle(DESKTOP_CHANNELS.project, async (event) => {
    fromApp(event);
    const folder = await pickFolder(event, '选一个项目文件夹，AI 在这里面干活');
    return folder ? device.allowFolder(folder) : null;
  });
  ipcMain.handle(DESKTOP_CHANNELS.projectDefault, async (event, name: unknown) => {
    fromApp(event);
    if (typeof name !== 'string') throw new Error('参数不合格');
    // 对话名里不能当文件夹名的字符换掉；空的就叫「对话」
    const safe = name
      .replace(/[<>:"/\\|?*]/g, ' ')
      .trim()
      .replace(/[. ]+$/, '');
    const folder = path.join(app.getPath('documents'), 'Oasis', safe.slice(0, 80) || '对话');
    await mkdir(folder, { recursive: true });
    return device.allowFolder(folder);
  });
}

/** 连 Oasis 接活：带上窗口里登录的 Cookie；登出就断开，登录了就连 */
function startDevice(): DeviceClient {
  const device = createDeviceClient({
    dataDir: app.getPath('userData'),
    webOrigin: appOrigin,
    cookie: async () => {
      const [found] = await session.defaultSession.cookies.get({
        url: webUrl,
        name: SESSION_COOKIE,
      });
      return found ? `${found.name}=${found.value}` : undefined;
    },
    // 装好的版本自带 Node 和 dsh（安装目录的 resources/runtime 下）；从源码跑时用电脑上的 Node、现装 dsh
    runtime: createDshRuntime(
      app.getPath('userData'),
      app.isPackaged
        ? {
            nodeDir: path.join(process.resourcesPath, 'runtime', 'node'),
            dshRoot: path.join(process.resourcesPath, 'runtime', 'dsh'),
          }
        : undefined,
    ),
    log: (line) => process.stdout.write(`[在你的电脑上干活] ${line}\n`),
  });
  session.defaultSession.cookies.on('changed', (_event, cookie, cause, removed) => {
    // 会话续期时旧的先被换掉（overwrite），不算登出
    if (cookie.name === SESSION_COOKIE && cause !== 'overwrite') device.signedIn(!removed);
  });
  app.on('before-quit', () => device.close());
  return device;
}

/**
 * 桌面版的更新：装好的版本才更新（从源码跑的不更新，页面看到的一直是没有新的）。有本地任务在做时不让现在装
 */
async function registerUpdate(device: DeviceClient): Promise<void> {
  let updater: Updater | undefined;
  if (app.isPackaged) {
    const { autoUpdater } = await import('electron-updater');
    updater = createUpdater({
      source: autoUpdater,
      version: app.getVersion(),
      busy: () => device.working(),
      log: (line) => process.stdout.write(`[更新] ${line}\n`),
    });
    updater.start();
    app.on('before-quit', () => updater?.stop());
  }
  ipcMain.handle(DESKTOP_CHANNELS.update, (event) => {
    fromApp(event);
    return updater?.state() ?? { version: app.getVersion(), status: 'idle' };
  });
  ipcMain.handle(DESKTOP_CHANNELS.install, (event) => {
    fromApp(event);
    return updater?.install() ?? false;
  });
}

/** 点下载：存进系统的「下载」文件夹（重名加序号），存好后在文件管理器里选中它，不用再去找 */
function handleDownloads(): void {
  session.defaultSession.on('will-download', (_event, item) => {
    const target = freePath(path.join(app.getPath('downloads'), item.getFilename()));
    item.setSavePath(target);
    item.once('done', (_done, state) => {
      if (state === 'completed') shell.showItemInFolder(target);
    });
  });
}

app.whenReady().then(
  async () => {
    // 只给自己的页面开麦克风（和数字人对话要用）；摄像头、定位这些别的权限一律拒绝
    session.defaultSession.setPermissionRequestHandler(
      (_contents, permission, callback, details) => {
        const media = 'mediaTypes' in details ? (details.mediaTypes ?? []) : [];
        const own =
          URL.canParse(details.requestingUrl) &&
          new URL(details.requestingUrl).origin === appOrigin;
        callback(
          own && permission === 'media' && media.length > 0 && media.every((t) => t === 'audio'),
        );
      },
    );
    const sync = createSyncFolder(path.join(app.getPath('userData'), 'sync.json'));
    await sync.recover();
    registerSync(sync);
    const device = startDevice();
    registerDevice(device);
    await device.start();
    await registerUpdate(device);
    handleDownloads();
    await loadWithRetry(createWindow(), webUrl);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) void loadWithRetry(createWindow(), webUrl);
    });
  },
  (err: unknown) => {
    process.stderr.write(`桌面端启动失败：${String(err)}\n`);
    app.exit(1);
  },
);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
