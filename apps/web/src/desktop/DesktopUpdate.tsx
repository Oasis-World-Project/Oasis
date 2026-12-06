// 桌面版的更新（用户 2026-12-04 定）：桌面版在后台只下变了的部分，下好了这里弹一个窗——「现在更新」退出、装好、
// 自己重新打开；「下次再说」这次不再问（同一个版本不再弹），退出桌面版时自动装上。这台电脑上有本地任务在做时
// 不能现在更新。浏览器里、旧版桌面版（没有这两个能力）什么也不做。「我」那一页写着现在的版本。
import type { DesktopUpdate as UpdateState } from '@oasis/contracts/desktop';
import { useEffect, useState } from 'react';
import { Dialog } from '../ui/Dialog.tsx';
import { desktop } from './sync.ts';

/** 多久问一次桌面版下好了没有 */
const POLL_MS = 60_000;
/** 「下次再说」过的版本（记在这台电脑的浏览器存储里） */
const LATER_KEY = 'oasis:update-later';

const remembered = () => {
  try {
    return localStorage.getItem(LATER_KEY);
  } catch {
    return null;
  }
};

/** 桌面版现在的更新情况；浏览器里、旧版桌面版是 null */
export function useDesktopUpdate(pollMs = POLL_MS): UpdateState | null {
  const [state, setState] = useState<UpdateState | null>(null);
  useEffect(() => {
    const read = desktop()?.update;
    if (!read) return;
    let alive = true;
    const poll = () =>
      void read()
        .then((next) => alive && setState(next))
        .catch(() => undefined);
    poll();
    const timer = setInterval(poll, pollMs);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [pollMs]);
  return state;
}

/** 下好了新版本：问现在更新还是下次再说（同一个版本说过下次再说就不再问） */
export function DesktopUpdatePrompt({ pollMs }: { pollMs?: number }) {
  const update = useDesktopUpdate(pollMs);
  const [later, setLater] = useState(remembered);
  const [installing, setInstalling] = useState(false);
  // 点了没装成（这时有任务在做）：下次问到桌面版的情况之前不再让点
  const [refused, setRefused] = useState<UpdateState | null>(null);
  if (!update?.next || (update.status !== 'ready' && update.status !== 'busy')) return null;
  if (later === update.next) return null;
  const busy = update.status === 'busy' || refused === update;
  const postpone = () => {
    try {
      localStorage.setItem(LATER_KEY, update.next!);
    } catch {
      // 存不下：这次关掉就是了
    }
    setLater(update.next!);
  };
  const install = async () => {
    setInstalling(true);
    const started = await desktop()?.installUpdate?.();
    // 装的时候桌面版会关掉；没开始装（这时有任务在做）就留在这里
    if (!started) {
      setInstalling(false);
      setRefused(update);
    }
  };
  return (
    <Dialog
      label="桌面版有新版本"
      onClose={postpone}
      place="center"
      className="w-[420px] gap-4 bg-glass-active p-[26px]"
    >
      <h2 className="m-0 text-[17px] font-medium text-ink">有新版本</h2>
      <p className="m-0 text-sm leading-[1.7] text-ink-muted">
        桌面版 {update.next} 已经下好（现在是 {update.version}
        ）。更新要重启一下，约半分钟；下次再说的话，退出桌面版时会自动装上。
      </p>
      {busy && (
        <p role="status" className="m-0 text-sm text-accent-ink">
          这台电脑上有任务在做，做完再更新。
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={postpone}
          className="h-10 rounded-full border-0 bg-glass-active hover:bg-nav-on px-5 text-sm text-ink shadow-edge-strong"
        >
          下次再说
        </button>
        <button
          type="button"
          disabled={busy || installing}
          onClick={() => void install()}
          className="h-10 rounded-full border-0 bg-accent px-5 text-sm text-on-accent disabled:opacity-45"
        >
          {installing ? '正在更新…' : '现在更新'}
        </button>
      </div>
    </Dialog>
  );
}
