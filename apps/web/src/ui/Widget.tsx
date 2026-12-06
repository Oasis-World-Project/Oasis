// 首页的小组件（照 macOS 桌面小组件）：大圆角的方块，左上角一个小图标和名字，下面是内容。三种大小：
// 小（一格）、中（横着两格）、大（两格见方）、高（宽屏时两格见方，窄了变成中），排在首页的网格里。
// 网格按首页自己的宽度（容器查询）分 2、4、6 列，首页的小组件按顺序正好铺满每一行，不留空格子（HomePage.tsx）。
import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

const SIZE = {
  small: '',
  medium: 'col-span-2',
  large: 'col-span-2 row-span-2',
  tall: 'col-span-2 @[960px]:row-span-2',
} as const;

/** 网格外面那一层：容器查询看的是它的宽度 */
export const WIDGET_AREA = '@container';
/** 首页放小组件的网格：一行 170px 高；页面宽了从 2 列变 4 列、6 列 */
export const WIDGET_GRID =
  'grid grid-flow-dense auto-rows-[170px] grid-cols-2 gap-4 @[600px]:grid-cols-4 @[960px]:grid-cols-6';

export function Widget({
  title,
  icon: Icon,
  tint = 'text-accent',
  size = 'small',
  children,
}: {
  title: string;
  icon: LucideIcon;
  /** 小图标和名字的颜色（Tailwind 的 text-*） */
  tint?: string;
  size?: keyof typeof SIZE;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className={`glass lift flex min-w-0 flex-col gap-2.5 overflow-hidden rounded-[26px] p-4 ${SIZE[size]}`}
    >
      <h2 className={`m-0 flex items-center gap-1.5 text-[13px] font-semibold ${tint}`}>
        <Icon size={15} strokeWidth={2.2} aria-hidden="true" />
        {title}
      </h2>
      {children}
    </section>
  );
}
