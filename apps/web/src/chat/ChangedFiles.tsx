// 任务里改了的项目文件（AI 在用户自己电脑上干活时）：只列路径，在用户电脑上的项目里看。
// 能直接打开看的（文档、表格、图片、音视频）另外进了画布，在成果里。
export function ChangedFiles({ paths, heading }: { paths: string[]; heading: string }) {
  return (
    <section aria-label="改了的文件" className="flex flex-col gap-2">
      <h3 className={heading}>
        改了的文件{' '}
        <span className="text-xs font-normal text-ink-muted">
          {paths.length} 个，在你电脑上的项目里
        </span>
      </h3>
      <ul className="scroll-quiet m-0 flex max-h-48 list-none flex-col gap-1 overflow-y-auto p-0 font-mono text-xs text-ink-muted">
        {paths.map((path) => (
          <li key={path} title={path} className="truncate">
            {path}
          </li>
        ))}
      </ul>
    </section>
  );
}
