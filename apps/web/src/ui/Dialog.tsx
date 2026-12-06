// 弹窗的外壳，所有弹窗共用：盖住整页的一层，上面一块窗；点窗外、按 Esc 关掉。
// 放到页面最外层：外壳里有的地方带模糊或裁切，fixed 的东西在它们里面会被框住。
import { useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** 开着的弹窗，后开的在后：按 Esc 只关最上面那个（确认弹窗开在任务窗上面时，先关确认弹窗） */
const stack: symbol[] = [];

export function Dialog({
  label,
  onClose,
  place = 'top',
  closeOnOutside = true,
  className,
  children,
  ...panel
}: {
  /** 读屏读出来的名字 */
  label: string;
  onClose: () => void;
  /** 内容多的靠上、能整页滚；内容少的放正中 */
  place?: 'top' | 'center';
  /** 点窗外关不关：里面要填东西的不关，免得填到一半点偏了全没了 */
  closeOnOutside?: boolean;
  /** 窗自己的样子：宽度、底色、内边距 */
  className: string;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, 'role' | 'aria-label' | 'aria-modal'>) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const id = Symbol('dialog');
    stack.push(id);
    // 抢在页面上别的 Esc 之前（弹层也听 Esc）：最上面的弹窗关掉，这一下就到此为止
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || stack.at(-1) !== id) return;
      event.stopPropagation();
      close.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      stack.splice(stack.indexOf(id), 1);
    };
  }, []);
  return createPortal(
    <div
      className={`fixed inset-0 z-40 box-border flex justify-center overflow-y-auto bg-veil animate-[oasis-fade_220ms_var(--ease-out)] ${
        place === 'top' ? 'items-start px-4 py-9' : 'items-center p-6'
      }`}
      onPointerDown={(event) => closeOnOutside && event.target === event.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={`box-border flex max-w-full animate-[oasis-sheet_420ms_var(--ease-sheet)] flex-col rounded-dialog shadow-dialog ${className}`}
        {...panel}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
