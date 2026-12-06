// 侧栏的搜索：输入就在侧栏里列出找到的东西（页面、群聊、私聊、AI），按组分开；
// ↑↓ 选、回车打开、Esc 清空。⌘K / Ctrl+K 在哪儿都能跳到搜索框。只在本地已经有的数据里找，不发请求。
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { dmsQuery, friendsQuery, groupsQuery, modelsQuery } from '../api/queries.ts';
import { dmTitle } from '../api/use-model-map.ts';
import { AiGlyph } from '../ui/Avatar.tsx';
import { logoOf } from '../ui/ai-logos.ts';

interface Hit {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: ReactNode;
  go: (navigate: ReturnType<typeof useNavigate>) => void;
}

const PAGES: {
  to: '/' | '/canvas' | '/groups' | '/dms' | '/ais' | '/plaza' | '/me';
  label: string;
  words: string;
}[] = [
  { to: '/', label: '首页', words: 'home 桌面 小组件' },
  { to: '/canvas', label: '画布', words: 'canvas 任务 成果' },
  { to: '/groups', label: '群聊', words: 'groups 群' },
  { to: '/dms', label: '私聊', words: 'dms 聊天' },
  { to: '/ais', label: 'AI 们', words: 'ais 模型 model' },
  { to: '/plaza', label: '广场', words: 'plaza' },
  { to: '/me', label: '我', words: 'me 钱包 额度 设置 账户' },
];
const GROUP_ORDER = ['页面', '群聊', '私聊', 'AI'];
const MAX_PER_GROUP = 6;
/** 快捷键的写法：Mac 上是 ⌘K，Windows 上是 Ctrl K */
const SHORTCUT =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘K' : 'Ctrl K';

function useHits(query: string): Hit[] {
  const { data: groups } = useQuery(groupsQuery);
  const { data: dms } = useQuery(dmsQuery);
  const { data: friends } = useQuery(friendsQuery);
  const { data: models } = useQuery(modelsQuery);
  return useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const has = (...texts: (string | null | undefined)[]) =>
      texts.some((text) => text?.toLowerCase().includes(q));
    const modelMap = new Map((models ?? []).map((model) => [model.key, model]));
    const hits: Hit[] = [];
    for (const page of PAGES)
      if (has(page.label, page.words))
        hits.push({
          id: `page:${page.to}`,
          group: '页面',
          label: page.label,
          icon: <Search size={15} strokeWidth={2} className="text-accent" />,
          go: (navigate) => void navigate({ to: page.to }),
        });
    for (const group of groups ?? [])
      if (has(group.title))
        hits.push({
          id: `group:${group.id}`,
          group: '群聊',
          label: group.title,
          icon: <span data-light={group.light} className="light-dot size-3 rounded-full" />,
          go: (navigate) =>
            void navigate({ to: '/groups/$groupId', params: { groupId: group.id } }),
        });
    for (const dm of dms ?? []) {
      const model = dm.modelKey ? modelMap.get(dm.modelKey) : undefined;
      const title = dmTitle(modelMap, dm);
      if (has(title, model?.name, model?.vendor))
        hits.push({
          id: `dm:${dm.id}`,
          group: '私聊',
          label: title,
          icon: <AiGlyph mono={model?.mono ?? '?'} logo={logoOf(model)} size={16} />,
          go: (navigate) =>
            void navigate({ to: '/dms/$conversationId', params: { conversationId: dm.id } }),
        });
    }
    for (const friend of friends?.friends ?? [])
      if (friend.chatId && has(friend.profile.name)) {
        const chatId = friend.chatId;
        hits.push({
          id: `chat:${chatId}`,
          group: '私聊',
          label: friend.profile.name,
          icon: <AiGlyph mono={friend.profile.name.slice(0, 1)} size={16} />,
          go: (navigate) => void navigate({ to: '/chats/$chatId', params: { chatId } }),
        });
      }
    for (const model of models ?? [])
      if (has(model.name, model.vendor, ...model.tags))
        hits.push({
          id: `ai:${model.key}`,
          group: 'AI',
          label: model.name,
          hint: model.vendor,
          icon: <AiGlyph mono={model.mono} logo={logoOf(model)} size={16} />,
          // 能私聊的去它的设置页（那里能开始私聊）；工具型号去「AI 们」
          go: (navigate) =>
            model.category === 'llm'
              ? void navigate({ to: '/ais/$key', params: { key: model.key } })
              : void navigate({ to: '/ais' }),
        });
    return GROUP_ORDER.flatMap((name) =>
      hits.filter((hit) => hit.group === name).slice(0, MAX_PER_GROUP),
    );
  }, [query, groups, dms, friends, models]);
}

/** 搜索框；有字时 onQuery 告诉侧栏，让它把下面换成结果 */
export function SidebarSearch({
  query,
  onQuery,
}: {
  query: string;
  onQuery: (query: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <label className="mb-2 flex h-8 items-center gap-2 rounded-item bg-well px-2.5 text-ink-muted focus-within:ring-2 focus-within:ring-accent/40">
      <Search size={15} strokeWidth={2} aria-hidden="true" />
      <input
        ref={input}
        type="text"
        role="searchbox"
        aria-label="搜索"
        aria-controls="sidebar-search-results"
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === 'Escape') {
            onQuery('');
            event.currentTarget.blur();
          }
          if (event.key === 'ArrowDown' || event.key === 'Enter') {
            const first = document.querySelector<HTMLButtonElement>(
              '#sidebar-search-results button',
            );
            if (!first) return;
            event.preventDefault();
            if (event.key === 'Enter') first.click();
            else first.focus();
          }
        }}
        placeholder="搜索"
        className="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-ink outline-none placeholder:text-ink-muted"
      />
      {query ? (
        <button
          type="button"
          aria-label="清空搜索"
          onClick={() => onQuery('')}
          className="flex size-4 cursor-pointer items-center justify-center rounded-full border-0 bg-ink-muted p-0 text-on-accent"
        >
          <X size={11} strokeWidth={3} aria-hidden="true" />
        </button>
      ) : (
        <kbd className="font-sans text-[11px] text-ink-muted">{SHORTCUT}</kbd>
      )}
    </label>
  );
}

/** 找到的东西：按组列出来，点了打开并清空搜索 */
export function SearchResults({ query, onDone }: { query: string; onDone: () => void }) {
  const hits = useHits(query);
  const navigate = useNavigate();
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Escape') return;
    event.preventDefault();
    if (event.key === 'Escape') {
      onDone();
      return;
    }
    const all = [...document.querySelectorAll<HTMLButtonElement>('#sidebar-search-results button')];
    const at = all.indexOf(event.currentTarget);
    const next = all[at + (event.key === 'ArrowDown' ? 1 : -1)];
    if (next) next.focus();
    else if (event.key === 'ArrowUp')
      document.querySelector<HTMLInputElement>('[aria-label="搜索"]')?.focus();
  };
  return (
    <div
      id="sidebar-search-results"
      className="scroll-rail flex min-h-0 flex-1 flex-col overflow-y-auto pb-3"
    >
      {hits.length === 0 ? (
        <p className="m-0 px-3 py-6 text-center text-[13px] text-ink-muted">
          没有找到「{query.trim()}」
        </p>
      ) : (
        GROUP_ORDER.map((name) => {
          const list = hits.filter((hit) => hit.group === name);
          if (!list.length) return null;
          return (
            <section key={name} aria-label={name} className="flex flex-col gap-0.5">
              <h3 className="m-0 px-3 pb-1 pt-3 text-[11px] font-semibold text-ink-muted">
                {name}
              </h3>
              {list.map((hit) => (
                <button
                  key={hit.id}
                  type="button"
                  onKeyDown={move}
                  onClick={() => {
                    hit.go(navigate);
                    onDone();
                  }}
                  className="flex h-9 w-full cursor-pointer items-center gap-3 rounded-item border-0 bg-transparent px-3 text-left text-[13.5px] text-ink hover:bg-nav-on focus-visible:bg-nav-on"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-[18px] shrink-0 items-center justify-center"
                  >
                    {hit.icon}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{hit.label}</span>
                  {hit.hint && (
                    <span className="shrink-0 text-[11.5px] text-ink-muted">{hit.hint}</span>
                  )}
                </button>
              ))}
            </section>
          );
        })
      )}
    </div>
  );
}
