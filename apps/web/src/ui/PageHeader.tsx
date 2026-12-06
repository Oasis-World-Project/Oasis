interface PageHeaderProps {
  title: string;
  description: string;
}

/** 页面顶部：粗体大标题 + 一行说明（照系统的 Large Title）。 */
export function PageHeader({ title, description }: PageHeaderProps) {
  return (
    <header className="px-1.5 pt-1">
      <h1 className="m-0 text-[34px] font-bold leading-[1.15] tracking-[-0.028em]">{title}</h1>
      <p className="mb-0 mt-2 text-[15px] leading-relaxed text-ink-muted">{description}</p>
    </header>
  );
}
