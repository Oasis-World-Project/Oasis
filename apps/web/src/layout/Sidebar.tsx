// 左侧收起式侧栏：Oasis 图标和名字 → 搜索（SidebarSearch.tsx，有字时下面换成结果）、发起群聊 → 首页、画布 → 群聊 → 私聊 → 发现（AI 们、广场）→ 底部「我」。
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
  Search,
  SquarePen,
  type LucideIcon,
} from 'lucide-react';
import { avatarUrl, meQuery, walletQuery } from '../api/queries.ts';
import { PersonAvatar } from '../ui/Avatar.tsx';
import { useState } from 'react';
import { formatUsd, usedPercent } from '../ui/format.ts';
import { ChatSection, ITEM_BASE } from './SidebarChats.tsx';
import { SearchResults, SidebarSearch } from './SidebarSearch.tsx';
import { useSidebarState } from './use-sidebar-state.ts';

interface NavEntry {
  to: '/' | '/ais' | '/plaza' | '/canvas' | '/groups' | '/dms';
  label: string;
  icon: LucideIcon;
}

// 顺序按用得多少排（2026-12-06）：最常用的在最上面——首页和画布（自己的东西），然后是聊天（群聊、私聊，
// 列表本身就在这里），最后是「发现」（AI 们、广场，偶尔去）。搜索和「发起群聊」在最顶上；
// 「我」在最底下（账户，不是常用操作）。
const HOME: NavEntry = { to: '/', label: '首页', icon: House };
const CANVAS: NavEntry = {
  to: '/canvas',
  label: '画布',
  icon: Image,
};
const GROUPS_ENTRY: NavEntry = {
  to: '/groups',
  label: '群聊',
  icon: MessagesSquare,
};
const DMS_ENTRY: NavEntry = {
  to: '/dms',
  label: '私聊',
  icon: MessageCircle,
};
const DISCOVER: NavEntry[] = [
  { to: '/ais', label: 'AI 们', icon: LayoutGrid },
  { to: '/plaza', label: '广场', icon: Globe },
];

/** 一级入口：人在这一段里时只是很淡的一层，比正开着的那个聊天浅 */
const ENTRY_ITEM = `${ITEM_BASE} aria-[current=page]:bg-nav-on`;
const ROUND_BUTTON =
  'flex size-9 shrink-0 items-center justify-center rounded-item border-0 bg-transparent text-ink-muted hover:bg-nav-here hover:text-ink disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent';
/** 一段的小标题（发现） */
const SECTION_LABEL = 'px-3 pb-1 pt-3 text-[11px] font-semibold text-ink-muted';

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
  const [query, setQuery] = useState('');
  const searching = open && query.trim() !== '';
  const input = () =>
    document.querySelector<HTMLInputElement>('nav[aria-label="主导航"] [aria-label="搜索"]');

  return (
    <nav
      aria-label="主导航"
      data-state={open ? 'open' : 'closed'}
      className={`material relative flex min-h-0 shrink-0 flex-col rounded-panel ${
        open ? 'w-[252px] px-2.5 pb-2.5 pt-3.5' : 'w-[68px] items-center pb-2.5 pt-3.5'
      }`}
    >
      <div
        className={
          open
            ? 'flex items-center gap-2 pb-3 pl-2 pr-0.5'
            : 'flex flex-col items-center gap-2 pb-2'
        }
      >
        {open && (
          <span className="flex flex-1 items-center gap-2.5">
            <img
              src="/oasis.svg"
              alt=""
              width={26}
              height={26}
              className="drop-shadow-[0_1px_2px_var(--oasis-scrim)]"
            />
            <span className="font-display text-[17px] font-semibold leading-none tracking-[-0.02em]">
              Oasis
            </span>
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

      {/* 搜索在最顶上；收起时点放大镜先展开侧栏再进搜索框。旁边是「发起群聊」 */}
      {open ? (
        <>
          <SidebarSearch query={query} onQuery={setQuery} />
          <Link
            to="/groups"
            hash="create-group"
            className="mb-3 flex h-8 items-center justify-center gap-1.5 rounded-item bg-accent-tint text-[13px] font-semibold text-accent no-underline hover:brightness-95"
          >
            <SquarePen size={15} strokeWidth={2} aria-hidden="true" />
            发起群聊
          </Link>
        </>
      ) : (
        <div className="mb-2 flex flex-col items-center gap-1">
          <button
            type="button"
            title="搜索"
            aria-label="搜索"
            onClick={() => {
              toggle();
              requestAnimationFrame(() => input()?.focus());
            }}
            className={`${ROUND_BUTTON} cursor-pointer`}
          >
            <Search size={18} strokeWidth={1.8} aria-hidden="true" />
          </button>
          <Link
            to="/groups"
            hash="create-group"
            title="发起群聊"
            aria-label="发起群聊"
            className={`${ROUND_BUTTON} text-accent no-underline`}
          >
            <SquarePen size={18} strokeWidth={1.8} aria-hidden="true" />
          </Link>
        </div>
      )}

      {searching ? (
        <SearchResults query={query} onDone={() => setQuery('')} />
      ) : (
        <>
          <div className={open ? 'flex flex-col gap-0.5' : 'flex flex-col items-center gap-1'}>
            <NavLink entry={HOME} open={open} />
            <NavLink entry={CANVAS} open={open} />
          </div>

          {/* 聊天：两段各自能收起；多了各在自己那一段里滚，几段一起也不会把底下的「发现」「我」挤出去 */}
          <div className={`flex min-h-0 flex-1 flex-col ${open ? 'mt-3 gap-2' : 'mt-2 gap-1'}`}>
            {!open && <span aria-hidden="true" className="my-1 h-px w-7 self-center bg-hairline" />}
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

          <div
            className={
              open ? 'flex flex-col gap-0.5 pb-3' : 'flex flex-col items-center gap-1 pb-3'
            }
          >
            {open ? (
              <span className={SECTION_LABEL}>发现</span>
            ) : (
              <span aria-hidden="true" className="my-1 h-px w-7 bg-hairline" />
            )}
            {DISCOVER.map((entry) => (
              <NavLink key={entry.to} entry={entry} open={open} />
            ))}
          </div>
        </>
      )}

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
