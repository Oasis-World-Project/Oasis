// 很长的话（比如粘贴的大段材料、要改的地方）在聊天里只显示开头，全文在对话框里。
import { useState, type ReactNode } from 'react';
import { Dialog } from '../ui/Dialog.tsx';
import { CardButton } from './parts.tsx';

function MessageDialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      label={title}
      place="center"
      onClose={onClose}
      className="max-h-[80vh] w-[640px] overflow-y-auto bg-glass-active p-6"
    >
      <header className="mb-4 flex items-center justify-between gap-4">
        <h2 className="m-0 text-base font-medium">{title}</h2>
        <CardButton onClick={onClose}>关闭</CardButton>
      </header>
      <div>{children}</div>
    </Dialog>
  );
}

/** mark：把一段字排成要显示的样子（群里把「@谁」标亮），默认原样 */
export function MessageText({
  content,
  mark = (text) => text,
}: {
  content: string;
  mark?: (text: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const long = content.length > 360 || content.split('\n').length > 8;
  if (!long) return <>{mark(content)}</>;
  return (
    <>
      <p className="m-0 line-clamp-4">{mark(content.slice(0, 240))}…</p>
      <button
        type="button"
        className="mt-2 rounded-item border-0 bg-glass-strong px-3 py-1 text-xs text-ink"
        onClick={() => setOpen(true)}
      >
        查看全文 · {content.length} 字
      </button>
      {open && (
        <MessageDialog title="消息全文" onClose={() => setOpen(false)}>
          <p className="m-0 whitespace-pre-wrap break-words text-sm leading-relaxed">
            {mark(content)}
          </p>
          <CardButton onClick={() => void navigator.clipboard.writeText(content)}>
            复制全文
          </CardButton>
        </MessageDialog>
      )}
    </>
  );
}
