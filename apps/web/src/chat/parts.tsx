// 卡片（问卷、任务单）和几处按钮共用的小东西：标题行、状态标签、按钮、确认弹窗和点了弹出它的按钮。
import { useState, type ReactNode } from 'react';
import { Dialog } from '../ui/Dialog.tsx';

/** 卡片顶上的小标题行：左边类别，右边状态 */
export function CardHeading({
  kind,
  title,
  status,
}: {
  kind: string;
  title?: string;
  status?: ReactNode;
}) {
  return (
    <header className="flex items-start gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-[12px] text-ink-muted">{kind}</span>
        {title && <h3 className="m-0 text-[15px] font-semibold leading-snug">{title}</h3>}
      </div>
      {status}
    </header>
  );
}

export function StatusTag({
  children,
  tone = 'muted',
}: {
  children: ReactNode;
  tone?: 'muted' | 'accent' | 'solid' | 'danger';
}) {
  const toneClass = {
    muted: 'bg-well text-ink-muted',
    accent: 'bg-accent-tint text-accent-ink',
    solid: 'bg-well text-ink',
    danger: 'bg-danger-tint text-danger',
  }[tone];
  return (
    <span
      className={`shrink-0 rounded-full px-2 py-[5px] text-[11.5px] font-semibold leading-none ${toneClass}`}
    >
      {children}
    </span>
  );
}

type ButtonTone = 'accent' | 'solid' | 'plain' | 'text' | 'danger';

const BUTTON: Record<ButtonTone, string> = {
  accent: 'h-9 px-4 bg-accent text-on-accent font-medium hover:brightness-110',
  solid: 'h-9 px-4 bg-solid text-on-solid font-medium',
  plain: 'h-9 px-4 bg-glass-active text-ink shadow-edge-strong hover:bg-nav-on',
  text: 'h-9 px-2 bg-transparent text-ink-muted hover:text-ink',
  danger: 'h-9 px-4 bg-danger text-on-accent font-medium hover:brightness-110',
};

export function CardButton({
  tone = 'plain',
  onClick,
  disabled,
  autoFocus,
  children,
}: {
  tone?: ButtonTone;
  onClick: () => void;
  disabled?: boolean;
  /** 弹窗一打开焦点就在它上面 */
  autoFocus?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      autoFocus={autoFocus}
      className={`inline-flex items-center gap-1.5 rounded-full border-0 text-[13.5px] disabled:cursor-not-allowed disabled:opacity-45 ${BUTTON[tone]}`}
    >
      {children}
    </button>
  );
}

/**
 * 确认弹窗（所有删除、移出、清空共用）：一句问话，要说后果的下面加一行；「取消」和动手的那个按钮。
 * onConfirm 要等的（返回 Promise）等它做完才关；没做成就把原因写在弹窗里，不关
 */
export function ConfirmDialog({
  title,
  body,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  body?: string | undefined;
  confirmLabel: string;
  onConfirm: () => unknown;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirm = () => {
    setBusy(true);
    setError('');
    Promise.resolve()
      .then(onConfirm)
      .then(onClose, (err: unknown) => {
        setError(err instanceof Error ? err.message : '没做成，请重试');
        setBusy(false);
      });
  };
  return (
    <Dialog
      label={title}
      place="center"
      onClose={onClose}
      className="glass-pop w-[380px] gap-2 p-6"
    >
      <h2 className="m-0 text-[16px] font-semibold leading-snug">{title}</h2>
      {body && <p className="m-0 text-[13.5px] leading-relaxed text-ink-muted">{body}</p>}
      {error && (
        <p role="alert" className="m-0 text-[13px] text-danger">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2 pt-3">
        <CardButton onClick={onClose} autoFocus>
          取消
        </CardButton>
        <CardButton tone="danger" onClick={confirm} disabled={busy}>
          {confirmLabel}
        </CardButton>
      </div>
    </Dialog>
  );
}

/** 不可撤销的操作（删除、移出等）的按钮：点了弹出确认弹窗，确认了再做 */
export function ConfirmButton({
  label,
  title,
  body,
  confirmLabel,
  onConfirm,
  disabled,
  tone = 'text',
}: {
  label: string;
  title: string;
  body?: string;
  confirmLabel: string;
  onConfirm: () => unknown;
  disabled?: boolean;
  tone?: ButtonTone;
}) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <CardButton tone={tone} onClick={() => setAsking(true)} disabled={disabled}>
        {label}
      </CardButton>
      {asking && (
        <ConfirmDialog
          title={title}
          body={body}
          confirmLabel={confirmLabel}
          onConfirm={onConfirm}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

export function CardActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 pt-0.5">{children}</div>;
}

/** 卡片里的单选项（问卷的选项） */
export function Choice({
  name,
  label,
  checked,
  onChange,
  disabled,
  isDefault,
}: {
  name: string;
  label: string;
  checked: boolean;
  onChange: () => void;
  disabled: boolean;
  isDefault?: boolean;
}) {
  return (
    <label
      // relative：看不见的单选框铺满这一格，位置跟着这一格走
      className={`relative inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13.5px] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${
        checked ? 'bg-accent text-on-accent' : 'bg-glass-active text-ink shadow-edge-strong'
      } ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}
    >
      <input
        type="radio"
        name={name}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        className="absolute inset-0 m-0 size-full cursor-[inherit] opacity-0"
      />
      {label}
      {isDefault && <span className={checked ? 'opacity-70' : 'text-ink-muted'}>· 默认</span>}
    </label>
  );
}
