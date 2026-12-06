// 任务几处都要用的：状态怎么写（进行中、已完成、修改中……）、用时怎么写、进行中每秒走一次的钟。
import { taskPhase, type TaskCard as TaskData } from '@oasis/contracts/conversation';
import { useEffect, useState } from 'react';

/**
 * 任务现在的状态（任务箱、任务弹窗、任务卡上写的那个词）。等你回答、等你确认、停下了、出错了都还没完，
 * 在工作台的「进行中」；修改中是做完过、从箱子外面要求改的
 */
export type TaskState =
  'wait' | 'doing' | 'fixing' | 'asking' | 'confirm' | 'paused' | 'failed' | 'done';
export const TASK_STATE: Record<
  TaskState,
  { label: string; tone: 'muted' | 'accent' | 'solid' | 'alert' | 'danger' }
> = {
  wait: { label: '待开始', tone: 'muted' },
  doing: { label: '进行中', tone: 'accent' },
  fixing: { label: '修改中', tone: 'accent' },
  asking: { label: '等你回答', tone: 'alert' },
  confirm: { label: '等你确认', tone: 'alert' },
  paused: { label: '停下了', tone: 'muted' },
  failed: { label: '出错了', tone: 'danger' },
  done: { label: '已完成', tone: 'solid' },
};
/** 只看任务卡能定的状态（聊天消息没读全时用；读全了的见 workbench/tasks.ts） */
export const cardState = (
  card: Pick<TaskData, 'status' | 'fixing' | 'open' | 'asking'>,
): TaskState =>
  card.status === 'running'
    ? card.asking
      ? 'confirm'
      : taskPhase(card) === 'fixing'
        ? 'fixing'
        : 'doing'
    : card.status === 'stopped'
      ? 'paused'
      : card.status === 'failed'
        ? 'failed'
        : card.open
          ? 'asking'
          : 'done';
/** 只看任务卡的状态怎么写（画布上的任务用；提醒的那两种在那边和进行中同一个颜色） */
export const taskStatus = (card: Pick<TaskData, 'status' | 'fixing' | 'open' | 'asking'>) => {
  const { label, tone } = TASK_STATE[cardState(card)];
  return { label, tone: tone === 'alert' ? ('accent' as const) : tone };
};
/** 状态的小标签：底色和字 */
export const STATE_TONE: Record<(typeof TASK_STATE)[TaskState]['tone'], string> = {
  muted: 'bg-well text-ink-muted',
  accent: 'bg-accent-tint text-accent-ink',
  alert: 'bg-accent text-on-accent',
  solid: 'bg-well text-ink',
  danger: 'bg-danger-tint text-danger',
};

/** 用时：几小时几分、几分几秒 */
export function elapsedText(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
  return minutes ? `${minutes} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
}

/** 进行中每秒走一次 */
export function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return now;
}
