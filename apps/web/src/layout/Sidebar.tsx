// 左侧收起式侧栏，结构照原型 v6：字标 → 拉群/搜索 → 四个主入口 → 群聊 → 私聊 → 底部「我」。
// 群聊、私聊下面的列表能收起，多了在自己那一段里滚（SidebarChats.tsx）。不显示未读数字或红点（PRD G-02）。
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  Globe,
  House,
  Image,
  LayoutGrid,
  MessageCircle,
  MessagesSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  type LucideIcon,
} from 'lucide-react';
import { avatarUrl, meQuery, walletQuery } from '../api/queries.ts';
import { PersonAvatar } from '../ui/Avatar.tsx';
import { formatUsd, usedPercent } from '../ui/format.ts';
import { ChatSection, ITEM_BASE } from './SidebarChats.tsx';
import { useSidebarState } from './use-sidebar-state.ts';

interface NavEntry {
  to: '/' | '/ais' | '/plaza' | '/canvas' | '/groups' | '/dms';
  label: string;
  icon: LucideIcon;
}

const MAIN_ENTRIES: NavEntry[] = [
  { to: '/', label: '首页', icon: House },
  { to: '/ais', label: 'AI 们', icon: LayoutGrid },
  { to: '/plaza', label: '广场', icon: Globe },
  { to: '/canvas', label: '画布', icon: Image },
];

const GROUPS_ENTRY: NavEntry = { to: '/groups', label: '群聊', icon: MessagesSquare };
const DMS_ENTRY: NavEntry = { to: '/dms', label: '私聊', icon: MessageCircle };

/** 一级入口（首页、群聊、私聊…）：人在这一段里时只是很淡的一层，比正开着的那个聊天浅 */
const ENTRY_ITEM = `${ITEM_BASE} aria-[current=page]:bg-nav-on`;
const ROUND_BUTTON =
  'flex size-9 shrink-0 items-center justify-center rounded-item border-0 bg-transparent text-ink-muted hover:bg-nav-here hover:text-ink disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent';

function NavLink({ entry, open }: { entry: NavEntry; open: boolean }) {
  const Icon = entry.icon;
  return (
    <Link
      to={entry.to}
      activeOptions={{ exact: entry.to === '/' }}
      aria-label={open ? undefined : entry.label}
      title={open ? undefined : entry.label}
      className={open ? `${ENTRY_ITEM} gap-3 px-3` : `${ENTRY_ITEM} w-[44px] justify-center`}
    >
      <Icon size={18} strokeWidth={1.8} aria-hidden="true" className="shrink-0 text-accent" />
      {open && <span>{entry.label}</span>}
    </Link>
  );
}

export function Sidebar() {
  const { open, toggle, folded, fold } = useSidebarState();
  const ToggleIcon = open ? PanelLeftClose : PanelLeftOpen;

  return (
    <nav
      aria-label="主导航"
      data-state={open ? 'open' : 'closed'}
      className={`material flex min-h-0 shrink-0 flex-col rounded-panel ${
        open ? 'w-[248px] px-2.5 pb-2.5 pt-3.5' : 'w-[64px] items-center pb-2.5 pt-3.5'
      }`}
    >
      <div className={open ? 'flex items-center gap-2 pb-3 pl-2.5 pr-0.5' : 'pb-2'}>
        {open && (
          <span className="flex-1 font-display text-[19px] font-bold leading-none tracking-[-0.03em]">
            oasis
          </span>
        )}
        <button
          type="button"
          onClick={toggle}
          aria-label={open ? '收起侧栏' : '展开侧栏'}
          className={`${ROUND_BUTTON} cursor-pointer`}
        >
          <ToggleIcon size={18} strokeWidth={1.7} aria-hidden="true" />
        </button>
      </div>

      <div className={open ? 'flex gap-1.5 px-0.5 pb-3' : 'flex flex-col items-center gap-2 pb-2'}>
        <Link
          to="/groups"
          hash="create-group"
          title="创建或加入群"
          aria-label={open ? undefined : '拉群'}
          className={`flex h-9 items-center justify-center gap-1.5 rounded-item border-0 bg-accent text-on-accent no-underline shadow-accent hover:brightness-110 ${
            open ? 'flex-1 text-[13.5px] font-semibold' : 'w-9'
          }`}
        >
          <Plus size={16} strokeWidth={2.2} aria-hidden="true" />
          {open && '拉群'}
        </Link>
        {open && (
          <button
            type="button"
            disabled
            title="搜索：即将开放"
            aria-label="搜索"
            className={ROUND_BUTTON}
          >
            <Search size={18} strokeWidth={1.8} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className={open ? 'flex flex-col gap-0.5' : 'flex flex-col items-center gap-1'}>
        {MAIN_ENTRIES.map((entry) => (
          <NavLink key={entry.to} entry={entry} open={open} />
        ))}
      </div>

      {!open && <span aria-hidden="true" className="my-2 h-px w-6 bg-hairline" />}

      {/* 两段各自能收起；多了各在自己那一段里滚，两段一起也不会把「我」挤出侧栏 */}
      <div className={`flex min-h-0 flex-1 flex-col pb-3 ${open ? 'mt-3 gap-0.5' : 'gap-1'}`}>
        <ChatSection
          section="group"
          open={open}
          folded={folded.includes('group')}
          onFold={() => fold('group')}
          header={<NavLink entry={GROUPS_ENTRY} open={open} />}
        />
        <ChatSection
          section="dm"
          open={open}
          folded={folded.includes('dm')}
          onFold={() => fold('dm')}
          header={<NavLink entry={DMS_ENTRY} open={open} />}
        />
      </div>

      <MeCard open={open} />
    </nav>
  );
}

function MeCard({ open }: { open: boolean }) {
  const { data: me } = useQuery(meQuery);
  const { data: wallet } = useQuery(walletQuery);
  const label = me?.name ?? '我';
  const used = wallet ? usedPercent(wallet.availableMicro, wallet.grantedMicro) : 0;
  return (
    <Link
      to="/me"
      // 名字固定是「我」：额度读到之前、之后都一样（里面的额度条另有自己的说明）
      aria-label="我"
      title={open ? undefined : '我'}
      className={`flex items-center text-ink no-underline ${
        open
          ? 'gap-2.5 rounded-card p-2 hover:bg-nav-on aria-[current=page]:bg-nav-here'
          : 'justify-center rounded-full'
      }`}
    >
      <PersonAvatar label={label} src={me ? avatarUrl(me.id, me.avatarVersion) : undefined} />
      {open && (
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-[13.5px] font-semibold">我</span>
            {wallet && (
              <span className="font-display text-[11.5px] tabular-nums text-ink-muted">
                {formatUsd(wallet.availableMicro)}
              </span>
            )}
          </span>
          {wallet && (
            <span
              role="img"
              aria-label={`额度已用 ${used}%，剩余 ${formatUsd(wallet.availableMicro)}`}
              className="h-1 overflow-hidden rounded-full bg-track"
            >
              <span className="block h-full rounded-full bg-accent" style={{ width: `${used}%` }} />
            </span>
          )}
        </span>
      )}
    </Link>
  );
}
