// 聊天里的任务箱：用户用「本地派送」「云端派送」发出去的那件事。只占一条——哪种派送、任务名、状态、谁在做、
// 最新一句、花费、进度；点开是完整的弹窗（TaskDialog.tsx），不在原地展开。它做的每一步、它问的、你对它说的都收在
// 里面：只是看着和聊天隔开，上下文是同一份。本地的箱子是暖的砂色，云端的是冷的雾蓝。照原型 ㉛。
import { STATE_TONE, TASK_STATE, type TaskState } from '../../chat/task-status.ts';
import { VIA, ViaBadge } from '../../chat/dispatch.tsx';
import { AiAvatar } from '../../ui/Avatar.tsx';
import { logoOf } from '../../ui/ai-logos.ts';
import { formatCost } from '../../ui/format.ts';
import { aiLook } from '../people.ts';
import { useRoom } from '../room.ts';
import type { RoomTask } from './tasks.ts';

/** 状态的小标签：进行中、等你回答、停下了…… */
export function StateTag({ state }: { state: TaskState }) {
  const { label, tone } = TASK_STATE[state];
  return (
    <span
      className={`h-[22px] flex-none whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium leading-[22px] ${STATE_TONE[tone]}`}
    >
      {label}
    </span>
  );
}

/** 做这个任务的 AI：几个就叠成一小排（箱子跟任务走，不跟 AI 走） */
export function AiStack({
  keys,
  size,
  glowing = false,
}: {
  keys: string[];
  size: number;
  glowing?: boolean;
}) {
  const { models } = useRoom();
  return (
    <span className="flex flex-none items-center">
      {keys.map((key, index) => {
        const look = aiLook(models, key);
        return (
          <span
            key={key}
            className="flex"
            style={index ? { marginLeft: -Math.round(size * 0.3) } : undefined}
          >
            <AiAvatar
              mono={look.mono}
              glow={look.glow}
              logo={logoOf(look)}
              size={size}
              glowing={glowing}
            />
          </span>
        );
      })}
    </span>
  );
}

/** 这个任务是谁在做，写成一句：「Gemini、阿光」 */
export function useAiNames(keys: string[]): string {
  const { models } = useRoom();
  return keys.map((key) => aiLook(models, key).name).join('、');
}

/** 聊天里一句话下面带着的任务：这句说的是哪个任务（点它也是打开任务箱） */
export function TaskRef({ task, onOpen }: { task: RoomTask; onOpen: () => void }) {
  return (
    <button
      type="button"
      aria-label={`打开任务 ${task.title}，${TASK_STATE[task.state].label}`}
      onClick={onOpen}
      className="inline-flex h-[34px] max-w-full cursor-pointer items-center gap-2 rounded-full border-0 bg-glass-active pl-1.5 pr-3 text-[12.5px] text-ink shadow-edge-strong [font:inherit]"
    >
      <ViaBadge via={task.via} size={22} />
      <span className="min-w-0 truncate font-medium">{task.title}</span>
      <span className="flex-none text-ink-muted">{TASK_STATE[task.state].label}</span>
    </button>
  );
}

export function TaskBox({ task, onOpen }: { task: RoomTask; onOpen: () => void }) {
  const names = useAiNames(task.ais);
  const via = VIA[task.via];
  const waiting = task.state === 'asking' || task.state === 'confirm';
  const meta = [via.short, task.spentMicro > 0 ? formatCost(task.spentMicro) : '']
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      aria-label={`${via.label}的任务：${task.title}，${names}，${TASK_STATE[task.state].label}，点开看全部`}
      onClick={onOpen}
      className={`relative flex min-h-[72px] w-full max-w-[480px] cursor-pointer items-center gap-3 overflow-hidden rounded-card border-0 py-3 pl-3 pr-3.5 text-left text-ink shadow-edge-strong [font:inherit] hover:shadow-raised active:scale-[0.985] ${via.box}`}
    >
      <ViaBadge via={task.via} />
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{task.title}</span>
          <StateTag state={task.state} />
        </span>
        <span className="flex items-center gap-[7px] text-[12.5px] text-ink-muted">
          <AiStack keys={task.ais} size={24} glowing={task.live} />
          <span className={`min-w-0 flex-1 truncate ${waiting ? 'text-ink' : ''}`}>
            {task.note}
          </span>
          <span className="flex-none whitespace-nowrap text-[11.5px]">{meta}</span>
        </span>
      </span>
      {task.live && task.percent !== undefined && (
        <span
          aria-hidden="true"
          className="absolute inset-x-3.5 bottom-1 h-[3px] overflow-hidden rounded-full bg-track"
        >
          <span
            className="block h-full rounded-full bg-accent"
            style={{ width: `${task.percent}%` }}
          />
        </span>
      )}
    </button>
  );
}
