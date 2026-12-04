// 派送的两种（本地、云端）在各处的样子：名字、底色、标记。任务箱、消息旁的小标签、「＋」菜单、任务弹窗共用。
// 本地是暖的砂色，云端是冷的雾蓝（设计令牌 box-*）。
import type { Dispatch } from '@oasis/contracts/conversation';
import { Cloud, Laptop } from 'lucide-react';

export const VIA: Record<Dispatch, { label: string; short: string; box: string; badge: string }> = {
  local: {
    label: '本地派送',
    short: '本地',
    box: 'bg-box-local',
    badge: 'bg-box-local-badge text-box-local-ink',
  },
  cloud: {
    label: '云端派送',
    short: '云端',
    box: 'bg-box-cloud',
    badge: 'bg-box-cloud-badge text-box-cloud-ink',
  },
};
export const DISPATCHES: Dispatch[] = ['local', 'cloud'];

const BADGE = {
  40: { box: 'size-10 rounded-[14px]', icon: 20 },
  28: { box: 'size-7 rounded-[10px]', icon: 15 },
  22: { box: 'size-[22px] rounded-lg', icon: 13 },
};

/** 种类标记：带图标的小方块（本地是电脑，云端是云） */
export function ViaBadge({ via, size = 40 }: { via: Dispatch; size?: keyof typeof BADGE }) {
  const Icon = via === 'cloud' ? Cloud : Laptop;
  return (
    <span
      aria-hidden="true"
      className={`flex shrink-0 items-center justify-center ${BADGE[size].box} ${VIA[via].badge}`}
    >
      <Icon size={BADGE[size].icon} strokeWidth={1.8} />
    </span>
  );
}

/** 写着哪种派送的小标签 */
export function ViaTag({ via, tall = false }: { via: Dispatch; tall?: boolean }) {
  return (
    <span
      className={`shrink-0 whitespace-nowrap rounded-full font-medium ${
        tall ? 'h-7 px-2.5 text-[12.5px] leading-7' : 'h-5 px-2 text-[11.5px] leading-5'
      } ${VIA[via].badge}`}
    >
      {VIA[via].label}
    </span>
  );
}
