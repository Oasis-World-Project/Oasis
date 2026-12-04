// 工作台的状态：收起 / 展开 / 拉宽，在看哪个页签，预览里打开了哪些文件，展开了哪个任务；
// 群文件和任务从服务端读（群文件变了、有任务开始或结束时重新读）。
// 工作台只有群有。和 AI 的私聊用的是同一份状态里的任务和文件：点任务弹出它的窗，点文件弹出预览。
import type { GroupFile, GroupMessage, GroupSnapshot } from '@oasis/contracts/group';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { groupFilesQuery, groupWorkQuery } from '../../api/queries.ts';
import { tasksOf, workMark, type RoomTask } from './tasks.ts';

type BenchMode = 'collapsed' | 'open' | 'wide';
export type BenchTab = 'preview' | 'files' | 'tasks';

const STORAGE_KEY = 'oasis.workbench';
// 展开还是收起记在本地；隐私模式等情况下 localStorage 可能不可用，失败就用默认值
function storedMode(): BenchMode {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'open' || value === 'wide' ? value : 'collapsed';
  } catch {
    return 'collapsed';
  }
}

function storeMode(mode: BenchMode): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // 存不了就只在本次会话里生效
  }
}

export interface Workbench {
  mode: BenchMode;
  setMode: (mode: BenchMode) => void;
  tab: BenchTab;
  setTab: (tab: BenchTab) => void;
  files: GroupFile[];
  tasks: RoomTask[];
  /** 预览里打开着的文件（路径，还在群文件里的） */
  opened: string[];
  /** 正在看的那个（和 AI 的私聊里：弹出预览的那个） */
  current: GroupFile | undefined;
  openFile: (path: string) => void;
  closeFile: (path: string) => void;
  /** 点开着的那个任务：任务箱（任务卡那条消息）的 ID，或它哪一轮的编号 */
  focus: string | undefined;
  setFocus: (task: string | undefined) => void;
  openTasks: (task?: string) => void;
}

const EMPTY: never[] = [];

/**
 * 和 AI 的私聊没有群文件：能点开看的是它交的成果——任务的在任务卡上，不是任务的那几轮写在 AI 的话上——
 * 拼成和群文件一样的形状（同一个路径后交的算数，新的在前）。
 */
function deliveredFiles(messages: GroupMessage[]): GroupFile[] {
  const files = new Map<string, GroupFile>();
  for (const message of messages) {
    if (message.kind !== 'task' && message.kind !== 'text') continue;
    const author = { kind: 'ai' as const, id: message.authorId };
    const at =
      message.kind === 'task'
        ? (message.data.finishedAt ?? message.data.startedAt)
        : message.createdAt;
    for (const file of message.data.files ?? []) {
      files.delete(file.path);
      files.set(file.path, {
        id: file.artifactId,
        artifactId: file.artifactId,
        path: file.path,
        name: file.name,
        size: file.size,
        madeBy: author,
        changedBy: author,
        runId: message.data.runId ?? null,
        updatedAt: at,
      });
    }
  }
  return [...files.values()].reverse();
}

/** task：进来就弹出这个任务的窗（群里工作台收着也先展开，不改记住的收放） */
export function useWorkbench(group: GroupSnapshot | null, task?: string): Workbench {
  const [mode, setModeState] = useState<BenchMode>(() =>
    task && storedMode() === 'collapsed' ? 'open' : storedMode(),
  );
  const [tab, setTab] = useState<BenchTab>('tasks');
  const [openedPaths, setOpened] = useState<string[]>([]);
  const [currentPath, setCurrent] = useState<string>();
  const [focus, setFocus] = useState(task);
  const enabled = group?.kind === 'group';
  const id = group?.id ?? '';
  const messages = group?.messages ?? EMPTY;
  const filesQuery = useQuery({ ...groupFilesQuery(id, group?.filesRev ?? 0), enabled });
  const mark = useMemo(() => workMark(messages), [messages]);
  const workQuery = useQuery({ ...groupWorkQuery(id, mark), enabled });
  const delivered = useMemo(
    () => (group?.kind === 'dm' ? deliveredFiles(messages) : EMPTY),
    [group?.kind, messages],
  );
  const files = group?.kind === 'dm' ? delivered : (filesQuery.data ?? EMPTY);
  const work = workQuery.data ?? EMPTY;
  const tasks = useMemo(() => tasksOf([...work, ...messages]), [work, messages]);

  const setMode = useCallback((next: BenchMode) => {
    setModeState(next);
    storeMode(next);
  }, []);
  /** 去看某个页签；工作台收着的话先展开（没有工作台的私聊里什么都不做） */
  const show = useCallback(
    (next: BenchTab) => {
      if (!enabled) return;
      setTab(next);
      setModeState((current) => {
        if (current !== 'collapsed') return current;
        storeMode('open');
        return 'open';
      });
    },
    [enabled],
  );
  const openFile = useCallback(
    (path: string) => {
      setOpened((list) => (list.includes(path) ? list : [...list, path]));
      setCurrent(path);
      show('preview');
    },
    [show],
  );
  const closeFile = useCallback((path: string) => {
    setOpened((list) => list.filter((item) => item !== path));
  }, []);
  const openTasks = useCallback(
    (runId?: string) => {
      if (runId) setFocus(runId);
      show('tasks');
    },
    [show],
  );

  const opened = useMemo(
    () => openedPaths.filter((path) => files.some((file) => file.path === path)),
    [openedPaths, files],
  );
  const shown = opened.includes(currentPath ?? '') ? currentPath : opened.at(-1);
  return {
    mode,
    setMode,
    tab,
    setTab,
    files,
    tasks,
    opened,
    current: files.find((file) => file.path === shown),
    openFile,
    closeFile,
    focus,
    setFocus,
    openTasks,
  };
}
