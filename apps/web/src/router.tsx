// 路由表：侧栏 7 个入口就是全部一级页面（PRD 信息架构）。广场是沉浸式页面，不带侧栏。
// 除登录页和官网页外都要求已登录：没登录时跳到登录页，登录后回到原来要去的页面；
// 在浏览器里没登录直接打开首页的，先到官网页。
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { useEffect, useSyncExternalStore } from 'react';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  redirect,
  useRouter,
  type RouterHistory,
} from '@tanstack/react-router';
import { ApiError, isConnectionError } from './api/client.ts';
import {
  aiSettingsQuery,
  artifactQuery,
  artifactsQuery,
  dmsQuery,
  friendsQuery,
  groupsQuery,
  meQuery,
  modelsQuery,
  roomSnapshotQuery,
  tasksQuery,
  walletQuery,
} from './api/queries.ts';
import { desktop } from './desktop/sync.ts';
import { AppShell, PAGE_SCROLL_ID } from './layout/AppShell.tsx';
import { AiSettingsPage } from './pages/AiSettingsPage.tsx';
import { AisPage } from './pages/AisPage.tsx';
import { ArtifactPage } from './pages/ArtifactPage.tsx';
import { CanvasPage } from './pages/CanvasPage.tsx';
import { DmsPage } from './pages/DmsPage.tsx';
import { GroupsPage } from './pages/GroupsPage.tsx';
import { ChatPage } from './pages/ChatPage.tsx';
import { HomePage } from './pages/HomePage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { MePage } from './pages/MePage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { PlazaPage } from './pages/PlazaPage.tsx';
import { TaskPage } from './pages/TaskPage.tsx';
import { WelcomePage } from './pages/WelcomePage.tsx';

interface RouterContext {
  queryClient: QueryClient;
}

/** 登录态尚未读到时也能恢复连接，不绕过鉴权进入应用。 */
function ConnectionFailure({ error }: { error?: unknown }) {
  const router = useRouter();
  const online = useSyncExternalStore(onlineManager.subscribe, () => onlineManager.isOnline());
  const reconnect = isConnectionError(error);
  useEffect(() => {
    if (!reconnect) return;
    const retry = () => {
      if (onlineManager.isOnline()) void router.invalidate();
    };
    const timer = online ? setInterval(retry, 5_000) : undefined;
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
    };
  }, [router, reconnect, online]);
  return (
    <main className="oasis-ground flex min-h-screen items-center justify-center p-6">
      <section className="glass flex max-w-lg flex-col gap-4 rounded-panel p-8" role="alert">
        <h1 className="m-0 text-xl">
          {!online ? '当前离线' : error ? '暂时无法打开 Oasis' : '正在连接 Oasis'}
        </h1>
        <p className="m-0 text-sm text-ink-muted">
          {reconnect || !error
            ? '连接恢复后会自动重新打开当前页面，已有任务和会话不会因此删除。'
            : '页面加载失败，请重试。'}
        </p>
        <button
          type="button"
          disabled={!online}
          className="rounded-full bg-solid px-5 py-3 text-on-solid"
          onClick={() => void router.invalidate()}
        >
          重新连接
        </button>
      </section>
    </main>
  );
}

async function requireSession({
  context,
  location,
}: {
  context: RouterContext;
  location: { href: string; pathname: string; hash: string };
}) {
  try {
    await context.queryClient.ensureQueryData(meQuery);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      // 浏览器里直接打开网站：先看官网页。桌面版、带着目的地来的（深层页面、邀请）直接去登录
      if (location.pathname === '/' && !location.hash && !desktop()) {
        throw redirect({ to: '/welcome' });
      }
      const separator = location.href.indexOf('#');
      // 邀请留在 fragment，不随登录跳转写进服务端 URL/日志。
      throw redirect({
        to: '/login',
        search: { redirect: separator < 0 ? location.href : location.href.slice(0, separator) },
        hash: location.hash,
      });
    }
    throw err;
  }
}

/** 只接受站内路径，防止登录后被带去别的网站（"//x"、"/\\x" 会被浏览器当成别的站） */
function safeRedirect(value: unknown): string | undefined {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) ? value : undefined;
}

/**
 * 换页前先把新页面要的数据备好，页面一画出来就是完整的，换页的淡入里不会先空一下再蹦出内容。
 * 鼠标移到链接上就开始（defaultPreload: 'intent'）；点下去最多再等 180ms（比 pendingMs 短，不会出现「加载中」），
 * 没读完的照旧由页面自己接着读。读失败不拦换页，页面自己会报
 */
const WARM_WAIT_MS = 180;
function warm(...loads: Promise<unknown>[]) {
  return Promise.race([
    Promise.allSettled(loads),
    new Promise((done) => setTimeout(done, WARM_WAIT_MS)),
  ]).then(() => undefined);
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  errorComponent: ConnectionFailure,
  pendingComponent: ConnectionFailure,
  pendingMs: 200,
  notFoundComponent: NotFoundPage,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  // 要显式给出 redirect（哪怕是 undefined），否则会沿用地址栏里未校验的原值
  validateSearch: (search: Record<string, unknown>): { redirect?: string | undefined } => ({
    redirect: safeRedirect(search.redirect),
  }),
  component: LoginPage,
});

const welcomeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/welcome',
  component: WelcomePage,
});

const shellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
  beforeLoad: requireSession,
  component: AppShell,
});

const homeRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/',
  loader: ({ context: { queryClient: q } }) =>
    warm(
      q.ensureQueryData(dmsQuery),
      q.ensureQueryData(walletQuery),
      q.ensureQueryData(modelsQuery),
      q.ensureQueryData(tasksQuery),
      q.ensureQueryData(groupsQuery),
      q.ensureQueryData(artifactsQuery()),
    ),
  component: HomePage,
});
const aisRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/ais',
  loader: ({ context: { queryClient: q } }) =>
    warm(q.ensureQueryData(modelsQuery), q.ensureQueryData(aiSettingsQuery)),
  component: AisPage,
});
/** 一个 AI 的设置页：档位、名字、人格…… */
const aiSettingsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/ais/$key',
  loader: ({ context: { queryClient: q } }) => warm(q.ensureQueryData(modelsQuery)),
  component: AiSettingsPage,
});
const canvasRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/canvas',
  // ?conversation= 只看某个私聊的成果（任务卡上的「在画布里看」）
  validateSearch: (search: Record<string, unknown>): { conversation?: string | undefined } => ({
    conversation: typeof search.conversation === 'string' ? search.conversation : undefined,
  }),
  loader: ({ context: { queryClient: q } }) =>
    warm(
      q.ensureQueryData(tasksQuery),
      q.ensureQueryData(artifactsQuery()),
      q.ensureQueryData(dmsQuery),
      q.ensureQueryData(modelsQuery),
    ),
  component: CanvasPage,
});
/** 画布上点开一个任务：它的成品和素材 */
const taskRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/canvas/tasks/$runId',
  loader: ({ context: { queryClient: q } }) =>
    warm(
      q.ensureQueryData(tasksQuery),
      q.ensureQueryData(artifactsQuery()),
      q.ensureQueryData(dmsQuery),
      q.ensureQueryData(modelsQuery),
    ),
  component: TaskPage,
});
/** 在画布里打开一个成果 */
const artifactRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/canvas/artifacts/$artifactId',
  staticData: { fixedHeight: true },
  loader: ({ context: { queryClient: q }, params }) =>
    warm(
      q.ensureQueryData(artifactQuery(params.artifactId)),
      q.ensureQueryData(tasksQuery),
      q.ensureQueryData(dmsQuery),
      q.ensureQueryData(modelsQuery),
    ),
  component: ArtifactPage,
});
const taskSearch = (search: Record<string, unknown>): { task?: string | undefined } => ({
  task: typeof search.task === 'string' ? search.task : undefined,
});
const groupsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/groups',
  loader: ({ context: { queryClient: q } }) => warm(q.ensureQueryData(groupsQuery)),
  component: GroupsPage,
});
const groupRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/groups/$groupId',
  // ?task= 进来就弹出这个任务的窗（画布里群任务的「看过程」）
  validateSearch: taskSearch,
  staticData: { fixedHeight: true },
  loader: ({ context: { queryClient: q }, params }) =>
    warm(q.ensureQueryData(roomSnapshotQuery(params.groupId)), q.ensureQueryData(modelsQuery)),
  component: ChatPage,
});
const dmsRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/dms',
  loader: ({ context: { queryClient: q } }) =>
    warm(
      q.ensureQueryData(dmsQuery),
      q.ensureQueryData(friendsQuery),
      q.ensureQueryData(modelsQuery),
    ),
  component: DmsPage,
});
const dmRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/dms/$conversationId',
  // ?task= 进来就弹出这个任务的窗（画布里任务的「看过程」）
  validateSearch: taskSearch,
  staticData: { fixedHeight: true },
  loader: ({ context: { queryClient: q }, params }) =>
    warm(
      q.ensureQueryData(roomSnapshotQuery(params.conversationId)),
      q.ensureQueryData(modelsQuery),
    ),
  component: ChatPage,
});
/** 和一个好友的私聊：和群、和 AI 的私聊是同一页（两个人、没有 AI） */
const chatRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/chats/$chatId',
  staticData: { fixedHeight: true },
  loader: ({ context: { queryClient: q }, params }) =>
    warm(q.ensureQueryData(roomSnapshotQuery(params.chatId))),
  component: ChatPage,
});
const meRoute = createRoute({
  getParentRoute: () => shellRoute,
  path: '/me',
  loader: ({ context: { queryClient: q } }) =>
    warm(q.ensureQueryData(meQuery), q.ensureQueryData(walletQuery)),
  component: MePage,
});
const plazaRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/plaza',
  beforeLoad: requireSession,
  component: PlazaPage,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  welcomeRoute,
  shellRoute.addChildren([
    homeRoute,
    aisRoute,
    aiSettingsRoute,
    canvasRoute,
    taskRoute,
    artifactRoute,
    groupsRoute,
    groupRoute,
    dmsRoute,
    dmRoute,
    chatRoute,
    meRoute,
  ]),
  plazaRoute,
]);

export function createAppRouter(options: { queryClient: QueryClient; history?: RouterHistory }) {
  return createRouter({
    routeTree,
    history: options.history,
    context: { queryClient: options.queryClient },
    defaultPreload: 'intent',
    // 数据的新旧由 React Query 管（loader 里的 ensureQueryData 有缓存就不再读）：每次换页都跑一遍 loader，
    // 聊天页才拿得到刚读的房间快照
    defaultPreloadStaleTime: 0,
    // 换页用浏览器的 View Transitions 做淡入（样式在 styles.css；系统要求减弱动态效果时不动）
    defaultViewTransition: true,
    defaultPendingComponent: ConnectionFailure,
    defaultPendingMs: 200,
    // 换页时外壳里滚动的那一块回到顶上（整页不滚了，路由自带的回顶管不到它）
    scrollToTopSelectors: [`#${PAGE_SCROLL_ID}`],
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
  interface StaticDataRouteOption {
    /** 这一页占满一屏、里面的滚动自己管（聊天、成果页）；不标的页面在外壳右侧那一块里滚 */
    fixedHeight?: boolean;
  }
}
