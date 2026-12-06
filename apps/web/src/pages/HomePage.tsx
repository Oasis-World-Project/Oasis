// 首页是一张「桌面」：一排 macOS 风格的小组件——日历、额度、AI 用量、我的 AI、任务、群聊、最近成果，都是真数据。点小组件里的东西直接去那里。
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  ChartNoAxesColumn,
  Gauge,
  Layers,
  ListChecks,
  MessagesSquare,
  Sparkles,
} from 'lucide-react';
import {
  aiUsageQuery,
  artifactsQuery,
  dmsQuery,
  groupsQuery,
  monthStart,
  tasksQuery,
  walletQuery,
} from '../api/queries.ts';
import { aiName, useModelMap } from '../api/use-model-map.ts';
import { StatusTag } from '../chat/parts.tsx';
import { taskStatus } from '../chat/task-status.ts';
import { AiAvatar } from '../ui/Avatar.tsx';
import { logoOf } from '../ui/ai-logos.ts';
import { formatCost, formatUsd, usedPercent } from '../ui/format.ts';
import { PageHeader } from '../ui/PageHeader.tsx';
import { Widget, WIDGET_AREA, WIDGET_GRID } from '../ui/Widget.tsx';

function greeting(hour: number): string {
  if (hour < 5) return '夜深了';
  if (hour < 11) return '早上好';
  if (hour < 13) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

const HINT = 'm-0 text-[13px] leading-relaxed text-ink-muted';
const ROW =
  '-mx-1.5 flex min-h-9 items-center gap-2.5 rounded-item px-1.5 text-ink no-underline hover:bg-nav-on';

const WEEK_HEAD = ['日', '一', '二', '三', '四', '五', '六'];
const MONTHS = [
  '一月',
  '二月',
  '三月',
  '四月',
  '五月',
  '六月',
  '七月',
  '八月',
  '九月',
  '十月',
  '十一月',
  '十二月',
];
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();
const clock = (at: Date) =>
  `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;

/**
 * 日历（照 macOS 的中号「日历」小组件）：左边红色的星期、大大的日子，下面是今天开始的任务（像日程，左边一道彩色的竖条、
 * 时间）；右边是这个月的月历，今天是红色的圆，有任务的日子下面一个小点
 */
function CalendarWidget({ now }: { now: Date }) {
  const { data: tasks = [] } = useQuery(tasksQuery);
  const today = tasks
    .filter((task) => sameDay(new Date(task.startedAt), now))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .slice(0, 3);
  const busyDays = new Set(
    tasks
      .map((task) => new Date(task.startedAt))
      .filter((at) => at.getFullYear() === now.getFullYear() && at.getMonth() === now.getMonth())
      .map((at) => at.getDate()),
  );
  const first = new Date(now.getFullYear(), now.getMonth(), 1).getDay();
  const days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const cells = [
    ...Array<null>(first).fill(null),
    ...Array.from({ length: days }, (_, i) => i + 1),
  ];
  return (
    <section
      aria-label="日历"
      className="glass lift col-span-2 flex min-w-0 gap-4 overflow-hidden rounded-[26px] p-4"
    >
      <div className="flex w-[42%] min-w-0 flex-col">
        <span className="text-[12px] font-semibold text-danger">{`星期${WEEK_HEAD[now.getDay()]}`}</span>
        <span className="font-display text-[44px] font-normal leading-[1] tracking-[-0.03em]">
          {now.getDate()}
        </span>
        <ul className="m-0 mt-auto flex list-none flex-col gap-1.5 p-0">
          {today.length === 0 ? (
            <li className="text-[12px] text-ink-muted">今天没有任务</li>
          ) : (
            today.map((task) => (
              <li key={task.runId} className="flex min-w-0 gap-1.5">
                <span
                  aria-hidden="true"
                  className={`w-[3px] shrink-0 rounded-full ${task.status === 'running' ? 'bg-accent' : task.status === 'failed' ? 'bg-danger' : 'bg-positive'}`}
                />
                <Link
                  to="/canvas/tasks/$runId"
                  params={{ runId: task.runId }}
                  className="flex min-w-0 flex-col text-ink no-underline"
                >
                  <span className="truncate text-[12px] font-semibold leading-tight">
                    {task.title}
                  </span>
                  <span className="text-[11px] leading-tight text-ink-muted">
                    {clock(new Date(task.startedAt))}
                    {task.status === 'running' ? ' · 进行中' : ''}
                  </span>
                </Link>
              </li>
            ))
          )}
        </ul>
      </div>
      <div className="flex min-w-0 flex-1 flex-col" aria-label={`${now.getMonth() + 1} 月月历`}>
        <span className="pb-1 text-[11px] font-semibold text-danger">{MONTHS[now.getMonth()]}</span>
        <div className="grid flex-1 grid-cols-7 content-start gap-y-px text-center">
          {WEEK_HEAD.map((day) => (
            <span key={day} className="text-[9.5px] font-semibold text-ink-muted">
              {day}
            </span>
          ))}
          {cells.map((day, index) => {
            const isToday = day === now.getDate();
            const weekend = index % 7 === 0 || index % 7 === 6;
            return (
              <span
                key={index}
                className="relative flex h-[17px] items-center justify-center font-display text-[10px] leading-none"
              >
                {day !== null && (
                  <>
                    <span
                      className={`flex size-[17px] items-center justify-center rounded-full ${
                        isToday
                          ? 'bg-danger font-semibold text-on-accent'
                          : weekend
                            ? 'text-ink-muted'
                            : 'text-ink'
                      }`}
                    >
                      {day}
                    </span>
                    {busyDays.has(day) && !isToday && (
                      <span
                        aria-hidden="true"
                        className="absolute -bottom-px size-[3px] rounded-full bg-ink-muted"
                      />
                    )}
                  </>
                )}
              </span>
            );
          })}
        </div>
      </div>
    </section>
  );
}

/** AI 用量：这个月每个 AI 花了多少（model-gateway 的调用记录，只算自己的钱包），一条一条的横条，最多的那个最长 */
function AiUsageWidget({ now }: { now: Date }) {
  const usage = useQuery(aiUsageQuery(monthStart(now)));
  const models = useModelMap();
  const data = usage.data;
  const top = data?.ais.slice(0, 5) ?? [];
  const max = Math.max(1, ...top.map((ai) => ai.spentMicro));
  const extras = data
    ? [
        ['工具', data.toolsMicro],
        ['算力', data.computeMicro],
        ['其他', data.otherMicro],
      ].filter(([, micro]) => (micro as number) > 0)
    : [];
  return (
    <Widget title="AI 用量 · 本月" icon={ChartNoAxesColumn} tint="text-accent" size="large">
      {usage.isError ? (
        <p className={HINT}>用量暂时读不到，稍后再看。</p>
      ) : !data ? (
        <p className={HINT}>正在算…</p>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          <div className="flex items-baseline gap-2">
            <span className="font-display text-[30px] font-semibold leading-none tracking-[-0.03em]">
              {formatUsd(data.totalMicro)}
            </span>
            <span className="text-[12px] text-ink-muted">这个月一共</span>
          </div>
          {top.length === 0 ? (
            <p className={HINT}>这个月还没有叫 AI 干过活。</p>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2.5 p-0">
              {top.map((ai) => {
                const model = models.get(ai.key);
                return (
                  <li key={ai.key} className="flex items-center gap-2.5">
                    <AiAvatar
                      mono={model?.mono ?? ai.key.slice(0, 2)}
                      glow={model?.glow ?? 'var(--oasis-hairline)'}
                      logo={logoOf(model ?? { key: ai.key })}
                      size={26}
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
                        <span className="truncate font-medium">
                          {model?.profile.name ?? model?.name ?? ai.key}
                        </span>
                        <span className="shrink-0 font-display text-ink-muted">
                          {formatCost(ai.spentMicro)} · {ai.calls} 次
                        </span>
                      </div>
                      <span className="h-1.5 overflow-hidden rounded-full bg-track">
                        <span
                          className="block h-full rounded-full transition-[width] duration-700"
                          style={{
                            width: `${Math.max(3, (ai.spentMicro / max) * 100)}%`,
                            background: model?.glow ?? 'var(--oasis-accent)',
                          }}
                        />
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {extras.length > 0 && (
            <p className="m-0 mt-auto text-[12px] text-ink-muted">
              {extras
                .map(([label, micro]) => `${label} ${formatCost(micro as number)}`)
                .join(' · ')}
            </p>
          )}
        </div>
      )}
    </Widget>
  );
}

/** 额度：钱包里的真数（billing 的钱包）——圆环是还剩多少（可用 ÷ 一共到账的），右边是可用、本月已用、一共到账 */
function UsageWidget() {
  const { data: wallet } = useQuery(walletQuery);
  const left = wallet ? 100 - usedPercent(wallet.availableMicro, wallet.grantedMicro) : 0;
  const r = 27;
  const length = 2 * Math.PI * r;
  return (
    <Widget title="本月用量" icon={Gauge} tint="text-positive" size="medium">
      {wallet ? (
        <div className="flex flex-1 items-center gap-5">
          <div className="relative size-[92px] shrink-0">
            <svg viewBox="0 0 64 64" className="size-full -rotate-90" aria-hidden="true">
              <circle
                cx="32"
                cy="32"
                r={r}
                fill="none"
                strokeWidth="6.5"
                className="stroke-track"
              />
              <circle
                cx="32"
                cy="32"
                r={r}
                fill="none"
                strokeWidth="6.5"
                strokeLinecap="round"
                strokeDasharray={`${(length * left) / 100} ${length}`}
                className="stroke-positive transition-[stroke-dasharray] duration-700"
              />
            </svg>
            <span className="absolute inset-0 flex flex-col items-center justify-center leading-none">
              <span className="font-display text-[20px] font-semibold tracking-[-0.02em]">
                {left}%
              </span>
              <span className="mt-1 text-[10.5px] text-ink-muted">还剩</span>
            </span>
          </div>
          <dl className="m-0 flex min-w-0 flex-1 flex-col gap-1.5">
            <UsageStat label="可用" value={formatUsd(wallet.availableMicro)} strong />
            <UsageStat label="本月已用" value={formatUsd(wallet.spentThisMonthMicro)} />
            <UsageStat label="一共到账" value={formatUsd(wallet.grantedMicro)} />
          </dl>
        </div>
      ) : (
        <p className={HINT}>新用户赠送 $30 额度，正在到账…</p>
      )}
    </Widget>
  );
}

function UsageStat({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2 border-0 border-b border-hairline pb-1.5 last:border-b-0 last:pb-0">
      <dt className="text-[12px] text-ink-muted">{label}</dt>
      <dd
        className={`m-0 tabular-nums ${
          strong
            ? 'font-display text-[19px] font-semibold tracking-[-0.02em]'
            : 'text-[13px] font-medium'
        }`}
      >
        {value}
      </dd>
    </div>
  );
}

/** 我的 AI：和它们的私聊，一个 App 图标一个，点了打开 */
function MyAisWidget() {
  const { data: dms } = useQuery(dmsQuery);
  const models = useModelMap();
  return (
    <Widget title="我的 AI" icon={Sparkles} tint="text-accent" size="medium">
      {!dms?.length ? (
        <p className={HINT}>
          和 AI 私聊过之后会出现在这里。去{' '}
          <Link to="/ais" className="text-accent no-underline">
            AI 们
          </Link>{' '}
          认识一个吧。
        </p>
      ) : (
        <ul className="m-0 grid flex-1 list-none grid-cols-4 content-center gap-2 p-0">
          {dms.slice(0, 4).map((dm) => {
            const model = dm.modelKey ? models.get(dm.modelKey) : undefined;
            return (
              <li key={dm.id} className="flex min-w-0">
                <Link
                  to="/dms/$conversationId"
                  params={{ conversationId: dm.id }}
                  className="flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-card py-1 text-ink no-underline"
                >
                  {model && (
                    <AiAvatar
                      mono={model.mono}
                      glow={model.glow}
                      logo={logoOf(model)}
                      size={52}
                      glowing={!!dm.turn}
                    />
                  )}
                  <span className="max-w-full truncate text-[12px] font-medium">
                    {aiName(models, dm)}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Widget>
  );
}

/** 任务：最近的几个，在做的排前面 */
function TasksWidget() {
  const { data: tasks = [] } = useQuery(tasksQuery);
  const shown = [...tasks]
    .sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running'))
    .slice(0, 7);
  const running = tasks.filter((task) => task.status === 'running').length;
  return (
    <Widget title="任务" icon={ListChecks} tint="text-positive" size="tall">
      {shown.length === 0 ? (
        <p className={HINT}>派送出去的任务会显示在这里，做完了点开就是成果。</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {shown.map((task, i) => {
            const status = taskStatus(task);
            return (
              // 窄的时候只有一格高，放 3 条；宽了两格高，放 7 条
              <li key={task.runId} className={i >= 3 ? 'hidden @[960px]:block' : undefined}>
                <Link to="/canvas/tasks/$runId" params={{ runId: task.runId }} className={ROW}>
                  <span className="min-w-0 flex-1 truncate text-[13.5px]">{task.title}</span>
                  <StatusTag tone={status.tone}>{status.label}</StatusTag>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {/* 两格高时底下一行：几个在做、一共几个，去画布看全部 */}
      {tasks.length > 0 && (
        <div className="mt-auto hidden items-center justify-between border-0 border-t border-hairline pt-2.5 text-[12px] text-ink-muted @[960px]:flex">
          <span>
            {running > 0 ? `${running} 个在做 · ` : ''}一共 {tasks.length} 个
          </span>
          <Link to="/canvas" className="font-medium text-accent no-underline">
            全部任务
          </Link>
        </div>
      )}
    </Widget>
  );
}

/** 群聊：每个群一行，前面是它的光 */
function GroupsWidget() {
  const { data: groups = [] } = useQuery(groupsQuery);
  return (
    <Widget title="群聊" icon={MessagesSquare} tint="text-accent" size="medium">
      {groups.length === 0 ? (
        <p className={HINT}>拉个群，叫上朋友和几个 AI 一起想事、做事。</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {groups.slice(0, 3).map((group) => (
            <li key={group.id}>
              <Link to="/groups/$groupId" params={{ groupId: group.id }} className={ROW}>
                <span
                  data-light={group.light}
                  className="light-dot size-2.5 shrink-0 rounded-full"
                />
                <span className="min-w-0 flex-1 truncate text-[13.5px]">{group.title}</span>
                <span className="shrink-0 text-[12px] text-ink-muted">
                  {group.memberCount} 人 · {group.aiCount} 个 AI
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Widget>
  );
}

/** 最近成果：最新的几份 */
function ArtifactsWidget() {
  const { data: artifacts = [] } = useQuery(artifactsQuery());
  return (
    <Widget title="最近成果" icon={Layers} tint="text-box-local-ink" size="medium">
      {artifacts.length === 0 ? (
        <p className={HINT}>AI 们做好的东西会放进画布，最新的几份显示在这里。</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
          {artifacts.slice(0, 3).map((artifact) => (
            <li key={artifact.id}>
              <Link
                to="/canvas/artifacts/$artifactId"
                params={{ artifactId: artifact.id }}
                className={ROW}
              >
                <span className="min-w-0 flex-1 truncate text-[13.5px]">{artifact.name}</span>
                <span className="max-w-[45%] shrink-0 truncate text-[12px] text-ink-muted">
                  {artifact.task}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Widget>
  );
}

export function HomePage() {
  const now = new Date();
  return (
    <>
      <PageHeader
        title={greeting(now.getHours())}
        description="等你确认的事、在干活的 AI、刚做好的成果，都在这张桌面上。"
      />
      {/* 顺序就是排版：6 列时 日历｜AI 用量（大）｜任务（高）／本月用量 ／我的 AI｜群聊｜最近成果，
          4 列时 日历｜AI 用量／任务／本月用量｜我的 AI／群聊｜最近成果，每行都铺满 */}
      <div className={WIDGET_AREA}>
        <div className={WIDGET_GRID}>
          <CalendarWidget now={now} />
          <AiUsageWidget now={now} />
          <TasksWidget />
          <UsageWidget />
          <MyAisWidget />
          <GroupsWidget />
          <ArtifactsWidget />
        </div>
      </div>
    </>
  );
}
