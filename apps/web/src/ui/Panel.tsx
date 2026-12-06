import type { ReactNode } from 'react';

interface PanelProps {
  title: string;
  children: ReactNode;
  className?: string;
}

/** 内容层的一块面（白底卡片）：首页的各个分区、各页面的内容区都用它。 */
export function Panel({ title, children, className = '' }: PanelProps) {
  return (
    <section
      aria-label={title}
      className={`glass flex min-w-0 flex-col gap-3.5 rounded-panel p-6 ${className}`}
    >
      <h2 className="m-0 px-1 text-[17px] font-semibold leading-snug tracking-[-0.016em]">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** 还没有内容时的说明文字。 */
export function EmptyHint({ children }: { children: ReactNode }) {
  return (
    <p className="m-0 rounded-item bg-glass-strong px-4 py-4 text-[13px] text-ink-muted">
      {children}
    </p>
  );
}
