// 弹层（菜单、小卡片）：点外面或按 Esc 收起。
import { useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export function Popover({
  label,
  role = 'dialog',
  className,
  at,
  onClose,
  children,
}: {
  label: string;
  role?: 'dialog' | 'menu' | 'listbox';
  /** 弹层的样子；没给 at 时还要写它相对谁放在哪 */
  className: string;
  /**
   * 放在窗口里的哪个位置（左上角）。给了就挂到页面最外层：在会滚、会裁掉内容的地方（侧栏的列表）
   * 打开的弹层用它，不会被裁掉
   */
  at?: { left: number; top: number } | undefined;
  onClose: () => void;
  children: ReactNode;
}) {
  // 焦点不在弹层里（还在打开它的按钮上）时按 Esc 也要收起
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const layer = (
    <>
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        onClick={onClose}
        className="fixed inset-0 z-10 cursor-default border-0 bg-transparent"
      />
      <div
        role={role}
        aria-label={label}
        style={at}
        className={`glass-pop z-20 box-border flex animate-[oasis-pop_220ms_var(--ease-out)] flex-col ${at ? 'fixed' : 'absolute'} ${className}`}
      >
        {children}
      </div>
    </>
  );
  return at ? createPortal(layer, document.body) : layer;
}
