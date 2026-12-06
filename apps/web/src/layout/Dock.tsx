// 底部浮着的程序坞（液态玻璃）：放侧栏里没有的东西，两边不重复。
//  - 左边是 AI 们，一个 AI 一个 App 图标：点一下打开和它的私聊（还没聊过就新开一段）。它正在干活时图标下面亮一个小点，
//    和 macOS 程序坞里「正在运行」的 App 一样。放哪几个自己定（use-dock.ts，记在本地）：从「AI 们」页把卡片拖进来、
//    在程序坞里拖着换位置、拖出程序坞就拿走；右键菜单和「AI 们」卡片上的按钮也能放进、拿走。
//  - 右边两个「堆栈」：任务（在做的、刚做完的）、最近成果，点开从程序坞上方弹出来。
// 页面导航（首页、AI 们、广场、画布、群聊、私聊、我）在左边的侧栏里（Sidebar.tsx）。不显示未读数字或红点（PRD G-02）。
import type { ModelEntry } from '@oasis/contracts/agent';
import type { ArtifactBody } from '@oasis/contracts/canvas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  AppWindow,
  Box,
  Database,
  FileText,
  Film,
  Layers,
  ListChecks,
  type LucideIcon,
} from 'lucide-react';
import {
  Fragment,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { artifactsQuery, createDm, dmsQuery, modelsQuery, tasksQuery } from '../api/queries.ts';
import { StatusTag } from '../chat/parts.tsx';
import { taskStatus } from '../chat/task-status.ts';
import { logoOf } from '../ui/ai-logos.ts';
import { AiAvatar } from '../ui/Avatar.tsx';
import { Popover } from '../ui/Popover.tsx';
import { DOCK_DRAG_TYPE, useDock } from './use-dock.ts';

/** 堆栈弹出的卡片多宽（和下面的 w-[340px] 一致） */
const CARD_WIDTH = 340;

/** 一格：图标（鼠标移上去放大、按下）+ 名字（浮在上面）+ 下面的小点 */
const ITEM = 'group/dock relative flex list-none flex-col items-center';
const ICON =
  'dock-icon flex origin-bottom transition-[scale,translate] duration-300 ease-[var(--ease-spring)] group-hover/dock:-translate-y-1.5 group-hover/dock:scale-[1.2] group-active/dock:scale-[1.06]';
const BUTTON =
  'flex cursor-pointer flex-col items-center gap-1 rounded-card border-0 bg-transparent p-0 pt-0.5 outline-offset-4 active:scale-100 active:filter-none disabled:cursor-default';
const LABEL =
  'liquid-glass pointer-events-none absolute -top-10 left-1/2 z-10 -translate-x-1/2 translate-y-1 whitespace-nowrap rounded-full px-3 py-1 text-[12px] font-medium text-ink opacity-0 transition-[opacity,translate] duration-200 group-hover/dock:translate-y-0 group-hover/dock:opacity-100';

function Dot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={`size-1 rounded-full transition-colors ${on ? 'bg-ink' : 'bg-transparent'}`}
    />
  );
}

/** 程序坞里的一个 AI：点了打开和它的私聊 */
function AiApp({
  model,
  dm,
  busy,
  onOpen,
  onRemove,
  lifted,
  onDragStart,
  onDragEnd,
}: {
  model: ModelEntry;
  dm: { id: string; turn: unknown } | undefined;
  busy: boolean;
  onOpen: () => void;
  onRemove: () => void;
  /** 正被拖着：从程序坞里拿起来了，原来的位置不再显示（但还留在页面上，松手的事件要发到它身上） */
  lifted: boolean;
  onDragStart: () => void;
  /** 松手了：dropped 是放进了程序坞（换位置），没放进就是拖出去了 */
  onDragEnd: (dropped: boolean) => void;
}) {
  const name = model.profile.name ?? model.name;
  const working = !!dm?.turn;
  const [menu, setMenu] = useState<{ left: number; top: number } | undefined>();
  return (
    <li
      data-dock-ai={lifted ? undefined : ''}
      data-flip={model.key}
      className={lifted ? 'hidden' : ITEM}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(DOCK_DRAG_TYPE, model.key);
        event.dataTransfer.effectAllowed = 'move';
        // 跟着指针走的只是图标本身（不带名字气泡），抓在哪儿就从哪儿拎起来
        const icon = event.currentTarget.querySelector<HTMLElement>('.dock-icon');
        if (icon) {
          const rect = icon.getBoundingClientRect();
          event.dataTransfer.setDragImage(
            icon,
            event.clientX - rect.left,
            event.clientY - rect.top,
          );
        }
        // 浏览器先拍下拖动的图，下一帧再把原来那格收起来：看起来就是把图标拿了出来
        requestAnimationFrame(onDragStart);
      }}
      onDragEnd={(event) => onDragEnd(event.dataTransfer.dropEffect !== 'none')}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu({ left: event.clientX, top: event.clientY - 8 });
      }}
    >
      {menu && (
        <Popover
          label={`${name}：更多`}
          role="menu"
          at={menu}
          onClose={() => setMenu(undefined)}
          className="w-[180px] -translate-y-full gap-0.5 rounded-item p-1.5"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(undefined);
              onOpen();
            }}
            className={MENU_ITEM}
          >
            打开私聊
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(undefined);
              onRemove();
            }}
            className={MENU_ITEM}
          >
            从程序坞移除
          </button>
        </Popover>
      )}
      <button
        type="button"
        onClick={onOpen}
        disabled={busy}
        aria-label={`${working ? `${name}（在干活）` : name}：打开私聊`}
        className={BUTTON}
      >
        <span className={ICON}>
          <AiAvatar
            mono={model.mono}
            glow={model.glow}
            logo={logoOf(model)}
            size={46}
            glowing={working}
          />
        </span>
        <Dot on={working} />
      </button>
      <span aria-hidden="true" className={LABEL}>
        {name}
      </span>
    </li>
  );
}

/** 右边的堆栈：一个图标，点开从上面弹出一张液态玻璃的卡片 */
function Stack({
  label,
  icon: Icon,
  fill,
  active,
  children,
}: {
  label: string;
  icon: LucideIcon;
  fill: string;
  active: boolean;
  children: (close: () => void) => ReactNode;
}) {
  // 卡片挂到页面最外层（Popover 的 at）：放在程序坞里面的话，它的玻璃只能模糊程序坞自己，透不到后面的页面
  const [at, setAt] = useState<{ left: number; top: number } | undefined>();
  const open = at !== undefined;
  return (
    <li className={ITEM}>
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setAt(open ? undefined : { left: rect.right + 10 - CARD_WIDTH, top: rect.top - 14 });
        }}
        className={BUTTON}
      >
        <span
          className={`app-icon ${ICON} size-[46px] items-center justify-center text-on-accent`}
          style={{ ['--icon-fill' as string]: fill }}
        >
          <Icon size={23} strokeWidth={1.9} aria-hidden="true" />
        </span>
        <Dot on={active} />
      </button>
      {!open && (
        <span aria-hidden="true" className={LABEL}>
          {label}
        </span>
      )}
      {open && (
        <Popover
          label={label}
          at={at}
          onClose={() => setAt(undefined)}
          className="w-[340px] -translate-y-full gap-1 rounded-pop p-2.5"
        >
          <h2 className="m-0 px-2 pb-1 pt-0.5 text-[13px] font-semibold text-ink">{label}</h2>
          {children(() => setAt(undefined))}
        </Popover>
      )}
    </li>
  );
}

const MENU_ITEM =
  'flex h-8 items-center rounded-[7px] border-0 bg-transparent px-2.5 text-left text-[13px] text-ink hover:bg-accent hover:text-on-accent';
const ROW =
  'flex min-h-11 items-center gap-3 rounded-item px-2 py-1.5 text-ink no-underline hover:bg-nav-here';

/**
 * 拖着图标时空出来的那一格。拿起程序坞里的图标时，它原来的位置先空着（程序坞不会一下变窄）；
 * 挪到别处时新的那格从 0 宽长出来，旁边的图标跟着滑开；拖出程序坞时这一格慢慢收成 0 宽。
 */
function DropGap({ open, grow }: { open: boolean; grow: boolean }) {
  return (
    <li
      aria-hidden="true"
      data-flip="gap"
      className={`h-[46px] list-none rounded-[23%] bg-well transition-[width,margin-right,opacity] duration-200 ease-[var(--ease-out)] ${
        open
          ? `w-[46px] ${grow ? 'animate-[oasis-dock-gap_220ms_var(--ease-out)]' : ''}`
          : '-mr-2 w-0 opacity-0'
      }`}
    />
  );
}

const CATEGORY_ICON: Record<ArtifactBody['category'], LucideIcon> = {
  doc: FileText,
  media: Film,
  threed: Box,
  app: AppWindow,
  data: Database,
};

/**
 * 程序坞里的图标换位置时滑过去，不是一下跳过去（FLIP）：每次排完版，看每个图标（和空出来的那一格）
 * 比上次挪了多少，先用 transform 把它放回原处，再动画回到 0。刚出现的（放下的那个）从小放大出来。
 */
function useDockFlip(list: RefObject<HTMLUListElement | null>) {
  const last = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const ul = list.current;
    if (!ul) return;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const next = new Map<string, number>();
    for (const el of ul.querySelectorAll<HTMLElement>('[data-flip]')) {
      // 上一段滑动还没滑完：记下它现在多偏了多少（t），停掉它，接着从眼睛看到的位置滑
      const seen = el.getBoundingClientRect().left;
      if (typeof el.getAnimations === 'function') for (const a of el.getAnimations()) a.cancel();
      const rect = el.getBoundingClientRect();
      if (rect.width === 0) continue; // 拿起来、收起的那个
      const key = el.dataset.flip!;
      next.set(key, rect.left);
      if (calm || typeof el.animate !== 'function') continue;
      const old = last.current.get(key);
      const before = old === undefined ? undefined : old + (seen - rect.left);
      if (before === undefined) {
        if (key !== 'gap' && last.current.size > 0)
          el.animate(
            [
              { transform: 'scale(0.6)', opacity: 0 },
              { transform: 'none', opacity: 1 },
            ],
            { duration: 320, easing: 'cubic-bezier(0.34, 1.4, 0.64, 1)' },
          );
        continue;
      }
      const dx = before - rect.left;
      if (Math.abs(dx) < 1) continue;
      el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], {
        duration: 300,
        easing: 'cubic-bezier(0.2, 0.9, 0.25, 1)',
      });
    }
    last.current = next;
  });
}

export function Dock() {
  const navigate = useNavigate();
  const client = useQueryClient();
  const { data: models = [] } = useQuery(modelsQuery);
  const { data: dms = [] } = useQuery(dmsQuery);
  const { data: tasks = [] } = useQuery(tasksQuery);
  const { data: artifacts = [] } = useQuery(artifactsQuery());
  const start = useMutation({
    mutationFn: createDm,
    onSuccess: async (conversation) => {
      await client.invalidateQueries({ queryKey: dmsQuery.queryKey });
      await navigate({ to: '/dms/$conversationId', params: { conversationId: conversation.id } });
    },
  });
  const chattable = models.filter((m) => m.category === 'llm' && m.available);
  const dock = useDock(chattable.map((m) => m.key));
  const ais = dock.keys.flatMap((key) => chattable.filter((m) => m.key === key));
  /** 拖着的那个 AI 要放在第几个前面（拖进来时空出一格）；没在拖进来就是 null */
  const [hole, setHole] = useState<{ at: number; open: boolean; grow: boolean } | null>(null);
  /**
   * 空格要开在哪儿：同一处就不重画。已经开着的空格换个位置时直接整格挪过去（滑过去，见 useDockFlip），
   * 不是旧的收起、新的长出来——那样程序坞会一伸一缩。只有刚拖进来时才从 0 宽长出来。
   */
  const openHole = (at: number) =>
    setHole((prev) =>
      prev?.open && prev.at === at ? prev : { at, open: true, grow: !prev?.open },
    );
  const gap = hole?.open ? hole.at : null;
  const [dragging, setDragging] = useState<string | null>(null);
  /** 这一次拖动最后是不是放回了程序坞（不只看浏览器给的 dropEffect，有的环境里它不准） */
  const droppedIn = useRef(false);
  const list = useRef<HTMLUListElement>(null);
  useDockFlip(list);
  const accepts = (event: DragEvent) => event.dataTransfer.types.includes(DOCK_DRAG_TYPE);
  /** 指针在哪两个图标之间（只数还在程序坞里的，拿起来的那个不算） */
  const gapAt = (event: DragEvent<HTMLUListElement>) => {
    const icons = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-dock-ai]')];
    const index = icons.findIndex((icon) => {
      const rect = icon.getBoundingClientRect();
      return event.clientX < rect.left + rect.width / 2;
    });
    return index === -1 ? icons.length : index;
  };
  /** 还在程序坞里的（拖着的那个先拿出来） */
  const shown = ais.filter((m) => m.key !== dragging);
  const dmOf = (key: string) => dms.find((dm) => dm.modelKey === key);
  const recentTasks = tasks.slice(0, 6);
  const running = tasks.some((task) => task.status === 'running');
  const recent = artifacts.slice(0, 6);
  if (chattable.length === 0 && tasks.length === 0 && artifacts.length === 0) return null;

  return (
    <nav
      aria-label="程序坞"
      className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center"
    >
      <ul
        ref={list}
        onDragOver={(event) => {
          if (!accepts(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          openHole(gapAt(event));
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setHole((prev) => prev && { ...prev, open: false });
        }}
        onDrop={(event) => {
          const key = event.dataTransfer.getData(DOCK_DRAG_TYPE);
          if (!key || !chattable.some((m) => m.key === key)) return;
          event.preventDefault();
          dock.put(key, gapAt(event));
          droppedIn.current = true;
          setHole(null);
        }}
        className={
          'liquid-glass pointer-events-auto relative m-0 flex items-end gap-2 rounded-[26px] px-3 pb-1 pt-2.5 ' +
          // 放大的那一个两边的跟着大一点
          '[&>li:has(+li:hover)_.dock-icon]:scale-[1.08] [&>li:hover+li_.dock-icon]:scale-[1.08]'
        }
      >
        {ais.map((model) => {
          const dm = dmOf(model.key);
          const lifted = dragging === model.key;
          // 空格的位置按还在程序坞里的那些数
          const index = shown.indexOf(model);
          return (
            <Fragment key={model.key}>
              {!lifted && hole?.at === index && <DropGap open={hole.open} grow={hole.grow} />}
              <AiApp
                model={model}
                dm={dm}
                busy={start.isPending}
                onOpen={() =>
                  dm
                    ? void navigate({
                        to: '/dms/$conversationId',
                        params: { conversationId: dm.id },
                      })
                    : start.mutate(model.key)
                }
                onRemove={() => dock.remove(model.key)}
                lifted={lifted}
                onDragStart={() => {
                  droppedIn.current = false;
                  setDragging(model.key);
                  // 原来的位置先空着
                  setHole({ at: ais.indexOf(model), open: true, grow: false });
                }}
                onDragEnd={(dropped) => {
                  // 拖出程序坞松手：拿走（和 macOS 一样）
                  if (!dropped && !droppedIn.current) dock.remove(model.key);
                  setDragging(null);
                  setHole(null);
                }}
              />
            </Fragment>
          );
        })}
        {hole && hole.at >= shown.length && <DropGap open={hole.open} grow={hole.grow} />}
        {shown.length === 0 && gap === null && (
          <li className="flex h-[54px] list-none items-center px-2 text-[12px] text-ink-muted">
            把 AI 拖到这里
          </li>
        )}
        {(shown.length > 0 || gap !== null) && (
          <li aria-hidden="true" className="mx-1 mb-3 h-10 w-px self-center bg-hairline" />
        )}
        <Stack label="任务" icon={ListChecks} fill="var(--oasis-icon-groups)" active={running}>
          {(close) =>
            recentTasks.length === 0 ? (
              <p className="m-0 px-2 py-3 text-[13px] text-ink-muted">
                派送出去的任务会出现在这里。
              </p>
            ) : (
              recentTasks.map((task) => {
                const status = taskStatus(task);
                return (
                  <Link
                    key={task.runId}
                    to="/canvas/tasks/$runId"
                    params={{ runId: task.runId }}
                    onClick={close}
                    className={ROW}
                  >
                    <span className="min-w-0 flex-1 truncate text-[13.5px]">{task.title}</span>
                    <StatusTag tone={status.tone}>{status.label}</StatusTag>
                  </Link>
                );
              })
            )
          }
        </Stack>
        <Stack label="最近成果" icon={Layers} fill="var(--oasis-icon-canvas)" active={false}>
          {(close) =>
            recent.length === 0 ? (
              <p className="m-0 px-2 py-3 text-[13px] text-ink-muted">
                AI 们做好的成果会出现在这里。
              </p>
            ) : (
              recent.map((artifact) => {
                const Icon = CATEGORY_ICON[artifact.category];
                return (
                  <Link
                    key={artifact.id}
                    to="/canvas/artifacts/$artifactId"
                    params={{ artifactId: artifact.id }}
                    onClick={close}
                    className={ROW}
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-item bg-well text-ink-muted">
                      <Icon size={16} aria-hidden="true" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[13.5px]">{artifact.name}</span>
                      <span className="truncate text-[12px] text-ink-muted">{artifact.task}</span>
                    </span>
                  </Link>
                );
              })
            )
          }
        </Stack>
      </ul>
    </nav>
  );
}
