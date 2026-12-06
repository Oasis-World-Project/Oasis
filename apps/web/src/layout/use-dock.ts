// 程序坞里放哪几个 AI、什么顺序：记在本地（这台电脑、这个浏览器），没动过时是型号清单里能聊的前几个。
// 拖进来、拖走、换位置、「AI 们」页的「放进程序坞」按钮都改这一份；几处同时看着它，一处改了别处跟着变。
import { useSyncExternalStore } from 'react';

const STORAGE_KEY = 'oasis.dock';
/** 拖着一个 AI 时 dataTransfer 里的类型（程序坞、「AI 们」的卡片都认它） */
export const DOCK_DRAG_TYPE = 'application/x-oasis-ai';
/** 没动过时放几个；最多放几个 */
const DEFAULT_COUNT = 6;
const DOCK_MAX = 12;

const listeners = new Set<() => void>();
let cache: string | null | undefined;

function read(): string | null {
  if (cache !== undefined) return cache;
  try {
    cache = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    cache = null;
  }
  return cache;
}

function write(keys: string[]) {
  cache = JSON.stringify(keys);
  try {
    window.localStorage.setItem(STORAGE_KEY, cache);
  } catch {
    // 存不了就只在这次打开里生效
  }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

function parse(raw: string | null): string[] | null {
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? value.filter((key): key is string => typeof key === 'string')
      : null;
  } catch {
    return null;
  }
}

/**
 * available：现在能聊的 AI（按型号清单的顺序）。返回程序坞里的那几个（只留现在还能聊的）和改它的几个办法
 */
export function useDock(available: readonly string[]) {
  const raw = useSyncExternalStore(subscribe, read, () => null);
  const saved = parse(raw);
  const keys = (saved ?? available.slice(0, DEFAULT_COUNT)).filter((key) =>
    available.includes(key),
  );
  const save = (next: string[]) => write([...new Set(next)].slice(0, DOCK_MAX));
  return {
    keys,
    has: (key: string) => keys.includes(key),
    /** 放进程序坞（at：放在第几个前面；不给就放最后）；已经在里面的就是挪到那个位置 */
    put(key: string, at?: number) {
      // at 是放在剩下那些（不算它自己）里的第几个前面：拖动时它自己已经从程序坞里拿起来了
      const rest = keys.filter((k) => k !== key);
      const index = Math.max(0, Math.min(at ?? rest.length, rest.length));
      save([...rest.slice(0, index), key, ...rest.slice(index)]);
    },
    /** 从程序坞里拿走 */
    remove(key: string) {
      save(keys.filter((k) => k !== key));
    },
  };
}
