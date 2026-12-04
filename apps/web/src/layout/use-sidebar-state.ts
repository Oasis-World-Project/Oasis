import { useCallback, useState } from 'react';

const STORAGE_KEY = 'oasis.sidebar';
const FOLDED_KEY = 'oasis.sidebar.folded';

/** 侧栏里能收起的两段 */
export type SidebarSection = 'group' | 'dm';

// 侧栏展开状态、哪几段收着记在本地（PRD G-01）。隐私模式等情况下 localStorage 可能不可用，失败就用默认值。
function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 存不了就只在本次会话里生效
  }
}

const readFolded = (): SidebarSection[] =>
  (read(FOLDED_KEY) ?? '')
    .split(',')
    .filter((name): name is SidebarSection => name === 'group' || name === 'dm');

export function useSidebarState() {
  const [open, setOpen] = useState(() => read(STORAGE_KEY) !== 'closed');
  const [folded, setFolded] = useState(readFolded);
  const toggle = useCallback(() => {
    setOpen((current) => {
      write(STORAGE_KEY, current ? 'closed' : 'open');
      return !current;
    });
  }, []);
  /** 收起、展开群聊或私聊那一段的列表 */
  const fold = useCallback((section: SidebarSection) => {
    setFolded((current) => {
      const next = current.includes(section)
        ? current.filter((name) => name !== section)
        : [...current, section];
      write(FOLDED_KEY, next.join(','));
      return next;
    });
  }, []);
  return { open, toggle, folded, fold };
}
