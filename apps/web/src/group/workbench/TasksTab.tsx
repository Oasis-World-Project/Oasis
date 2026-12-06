// 工作台的「任务」页签：只列有任务箱的任务（派送出去的）。四个一样大的框：待开始、进行中、已完成、修改中；
// 任务是扁扁的一条一条，多了在框里滚，不把框撑长。点一条弹出它的窗（TaskDialog.tsx），和聊天里点任务箱是同一个。
// 照原型 ⑥。
// 删任务（用户 2026-12-03 定）：按住一条不放（约 0.4 秒）它就跟着鼠标走，底下出现「拖到这里删除」，在那里松手
// 就删掉；在别处松手什么都不做。结束了的任务才拿得起来，群里只有群主。
import { Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { VIA } from '../../chat/dispatch.tsx';
import { formatCost } from '../../ui/format.ts';
import { useRoom } from '../room.ts';
import { useRemoveTask } from './remove-task.ts';
import { AiStack, StateTag, useAiNames } from './TaskBox.tsx';
import { TASK_COLUMNS, type RoomTask } from './tasks.ts';
import type { Workbench } from './use-workbench.ts';

/** 一个任务一条：谁做、叫什么、做到哪了；在等人时亮一个红点，在做时底下一条进度 */
function TaskRow({
  task,
  onOpen,
  onPress,
  lifted,
}: {
  task: RoomTask;
  onOpen: () => void;
  /** 按下去了（任务页签里用来认长按） */
  onPress?: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  /** 被拿起来了：原处淡一些 */
  lifted?: boolean;
}) {
  const names = useAiNames(task.ais);
  // 分工单里还没有自己那张卡的一项不是哪种派送
  const meta = [
    task.box ? VIA[task.via].short : '',
    task.note,
    task.spentMicro > 0 ? formatCost(task.spentMicro) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button
      type="button"
      aria-label={`${names}：${task.title}${task.asking ? '，在等人' : ''}`}
      onClick={onOpen}
      onPointerDown={onPress}
      className={`relative flex min-h-[52px] w-full flex-none cursor-pointer select-none items-center gap-2 overflow-hidden rounded-item border-0 bg-glass-active px-2.5 py-2 text-left text-ink shadow-edge-strong hover:shadow-raised active:scale-[0.98] [font:inherit] ${
        lifted ? 'opacity-40' : ''
      }`}
    >
      <AiStack keys={task.ais} size={28} glowing={task.live} />
      <span className="flex min-w-0 flex-1 flex-col gap-px">
        <span className="truncate text-[13.5px] font-medium">{task.title}</span>
        <span className="truncate text-[11.5px] text-ink-muted">{meta}</span>
      </span>
      {(task.state === 'paused' || task.state === 'failed') && <StateTag state={task.state} />}
      {task.asking && (
        <span
          role="img"
          aria-label="在等人"
          className="size-2.5 flex-none rounded-full bg-accent shadow-[0_0_0_4px_var(--oasis-accent-tint)]"
        />
      )}
      {task.live && task.percent !== undefined && (
        <span
          aria-hidden="true"
          className="absolute inset-x-2.5 bottom-[3px] h-[3px] overflow-hidden rounded-full bg-track"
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

/** 按住多久算拿起来；这之前手动了这么远就不算（是在滚动或点一下） */
const HOLD_MS = 400;
const SLOP = 8;

/** 长按拿起一条任务拖去删：拿起来的是哪条、现在在哪 */
function useDragToDelete() {
  const remove = useRemoveTask();
  const [held, setHeld] = useState<{ task: RoomTask; x: number; y: number }>();
  const [over, setOver] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 刚拖过：松手带出来的那一下点击不算打开 */
  const dragged = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  const holding = held !== undefined;
  useEffect(() => {
    if (!holding) return;
    const move = (event: PointerEvent) =>
      setHeld((current) => current && { ...current, x: event.clientX, y: event.clientY });
    const end = () => {
      setHeld(undefined);
      setOver(false);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [holding]);
  const press = (task: RoomTask) => (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    dragged.current = false;
    const start = { x: event.clientX, y: event.clientY };
    const target = event.currentTarget;
    // 触屏按下时指针会一直算在这一条上：放开它，松手时底下那一栏才收得到
    if (target.hasPointerCapture?.(event.pointerId)) target.releasePointerCapture(event.pointerId);
    const cancel = () => {
      clearTimeout(timer.current);
      target.removeEventListener('pointermove', moved);
      target.removeEventListener('pointerup', cancel);
      target.removeEventListener('pointerleave', cancel);
    };
    const moved = (next: PointerEvent) => {
      if (Math.hypot(next.clientX - start.x, next.clientY - start.y) > SLOP) cancel();
    };
    target.addEventListener('pointermove', moved);
    target.addEventListener('pointerup', cancel);
    target.addEventListener('pointerleave', cancel);
    timer.current = setTimeout(() => {
      cancel();
      dragged.current = true;
      setHeld({ task, ...start });
    }, HOLD_MS);
  };
  return {
    held,
    over,
    setOver,
    press,
    /** 点了一条：刚拖过的那一下不算 */
    clicked: () => !dragged.current,
    drop: () => {
      if (held) void remove(held.task);
    },
  };
}

export function TasksTab({ bench }: { bench: Workbench }) {
  const room = useRoom();
  const drag = useDragToDelete();
  const { held } = drag;
  if (!bench.tasks.length)
    return (
      <p className="m-0 flex flex-1 items-center justify-center px-6 text-center text-[13px] leading-relaxed text-ink-muted">
        还没有任务。
        <br />
        用「＋」里的本地派送、云端派送发出去的事在这里一条一条列着。
      </p>
    );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col gap-3">
      <div
        className={`grid min-h-0 flex-1 gap-3 ${
          bench.mode === 'wide' ? 'grid-cols-4 grid-rows-1' : 'grid-cols-2 grid-rows-2'
        }`}
      >
        {TASK_COLUMNS.map((column) => {
          const tasks = bench.tasks.filter((task) => task.column === column.id);
          return (
            <section
              key={column.id}
              aria-label={column.title}
              className="box-border flex min-h-0 min-w-0 flex-col gap-2 rounded-card bg-well px-2 pb-2 pt-3"
            >
              <h3 className="m-0 mx-2 flex items-baseline gap-2 text-sm font-medium leading-[1.3]">
                {column.title}
                <span className="font-display text-xs font-normal text-ink-muted">
                  {tasks.length}
                </span>
              </h3>
              <div className="scroll-quiet flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-0.5 pb-0.5">
                {tasks.map((task) => (
                  <TaskRow
                    key={task.runId}
                    task={task}
                    onOpen={() => drag.clicked() && bench.setFocus(task.box ?? task.runId)}
                    {...(task.removable && room.owner ? { onPress: drag.press(task) } : {})}
                    lifted={held?.task.runId === task.runId}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
      {held && (
        <>
          <div
            role="button"
            aria-label={`拖到这里删除：${held.task.title}`}
            onPointerEnter={() => drag.setOver(true)}
            onPointerLeave={() => drag.setOver(false)}
            onPointerUp={drag.drop}
            className={`flex h-14 flex-none items-center justify-center gap-2 rounded-card border-2 border-dashed text-[13px] ${
              drag.over
                ? 'border-danger bg-danger text-on-accent'
                : 'border-danger bg-danger-tint text-danger'
            }`}
          >
            <Trash2 size={16} aria-hidden="true" />
            {drag.over ? '松手删除' : '拖到这里删除'}
          </div>
          <div
            aria-hidden="true"
            className="pointer-events-none fixed z-50 max-w-[260px] -translate-x-1/2 -translate-y-1/2 truncate rounded-item bg-glass-active px-3 py-2 text-[13.5px] font-medium text-ink shadow-dialog"
            style={{ left: held.x, top: held.y }}
          >
            {held.task.title}
          </div>
        </>
      )}
    </div>
  );
}
