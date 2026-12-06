// AI 们（照原型 AiLibrary）：按类分页签。大语言模型能私聊、能进设置页换档位、起名字、定人格；
// 其他几类是 AI 们干活时调用的工具型号，只能看（写着哪个工具用它、排第几）。都来自型号清单。
// 「只用国内模型」开关也在这页。
import type { ModelEntry } from '@oasis/contracts/agent';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { MessageCircle, Pin, PinOff, Plus, Search, Settings2 } from 'lucide-react';
import { useState } from 'react';
import { ApiError } from '../api/client.ts';
import { createDm, dmsQuery, modelsQuery } from '../api/queries.ts';
import { AiAvatar } from '../ui/Avatar.tsx';
import { logoOf } from '../ui/ai-logos.ts';
import { ModelScopeToggle } from '../ui/ModelScopeToggle.tsx';
import { EmptyHint } from '../ui/Panel.tsx';
import { DOCK_DRAG_TYPE, useDock } from '../layout/use-dock.ts';

type Category = ModelEntry['category'];

const CATEGORIES: { id: Category; label: string; note: string }[] = [
  { id: 'llm', label: '大语言模型', note: '能私聊、能单独设置。设定会带进你和它的每一次对话。' },
  {
    id: 'image',
    label: '图像生成',
    note: '只能查看。AI 们干活要出图、改图时调用它们：先用第一个，用不了换下一个。',
  },
  {
    id: 'vision',
    label: '视觉理解',
    note: '只能查看。AI 们看截图、图表、视频和听录音时调用它们。',
  },
  { id: 'video', label: '视频生成', note: '只能查看。文生视频、图生视频时由 AI 们调用。' },
  { id: 'audio', label: '音频', note: '只能查看。配音、语音转文字、生成音乐时调用。' },
  {
    id: 'embedding',
    label: '向量',
    note: '只能查看。知识库开放后，检索资料靠它们；现在还没有接入。',
  },
  { id: '3d', label: '3D', note: '只能查看。把图片变成 3D 模型时调用。' },
  { id: 'other', label: '其他模型', note: '只能查看。决策模型 Jev 在幕后帮 AI 们做判断。' },
];

const chip = 'rounded-full bg-well px-2 py-0.5 text-[11.5px] text-ink-muted';
/** 照 App Store 的「获取」：浅灰底上的蓝字胶囊 */
const GET =
  'inline-flex h-[30px] shrink-0 items-center gap-1 rounded-full border-0 bg-well px-3.5 text-[13px] font-semibold text-accent no-underline hover:bg-nav-here disabled:cursor-not-allowed disabled:text-ink-muted';
const ICON_BUTTON =
  'flex size-[30px] shrink-0 items-center justify-center rounded-full bg-well text-ink-muted no-underline hover:bg-nav-here hover:text-ink';

/** 一个 AI 的一行：左边 App 图标，中间名字、厂商、特点，右边「私聊」和设置 */
function ChatCard({
  model,
  onChat,
  busy,
  docked,
  onDock,
}: {
  model: ModelEntry;
  onChat: () => void;
  busy: boolean;
  docked: boolean;
  onDock: () => void;
}) {
  const named = model.profile.name;
  return (
    <article
      // 能聊的 AI 可以直接拖进底部的程序坞
      draggable={model.available}
      onDragStart={(event) => {
        event.dataTransfer.setData(DOCK_DRAG_TYPE, model.key);
        event.dataTransfer.effectAllowed = 'copyMove';
      }}
      className={`glass lift flex items-center gap-3.5 rounded-card p-3.5 ${model.available ? 'cursor-grab active:cursor-grabbing' : ''}`}
    >
      <AiAvatar
        mono={model.mono}
        glow={model.glow}
        logo={logoOf(model)}
        size={60}
        glowing={!!named}
      />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h3 className="m-0 truncate text-[15px] font-semibold tracking-[-0.01em]">{model.name}</h3>
        <span className="truncate text-[12.5px] text-ink-muted">
          {model.vendor} ·{' '}
          {model.available ? named ? `你叫它${named}` : model.versionLabel : <span>即将接入</span>}
        </span>
        <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
          {model.tags.map((tag) => (
            <li key={tag} className={chip}>
              {tag}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        <button
          type="button"
          onClick={onChat}
          disabled={!model.available || busy}
          aria-label={`和 ${named ?? model.name} 私聊`}
          className={GET}
        >
          <MessageCircle size={13} strokeWidth={2.4} aria-hidden="true" />
          私聊
        </button>
        {model.available && (
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={onDock}
              aria-label={docked ? `把 ${model.name} 从程序坞移除` : `把 ${model.name} 放进程序坞`}
              title={docked ? '从程序坞移除' : '放进程序坞（也可以把卡片拖到底部的程序坞）'}
              className={`${ICON_BUTTON} border-0 ${docked ? 'text-accent' : ''}`}
            >
              {docked ? (
                <PinOff size={14} aria-hidden="true" />
              ) : (
                <Pin size={14} aria-hidden="true" />
              )}
            </button>
            <Link
              to="/ais/$key"
              params={{ key: model.key }}
              aria-label={`${model.name} 的设置`}
              title="设置"
              className={ICON_BUTTON}
            >
              <Settings2 size={15} aria-hidden="true" />
            </Link>
          </div>
        )}
      </div>
    </article>
  );
}

function ToolCard({ model }: { model: ModelEntry }) {
  return (
    <article className="glass lift flex items-center gap-3.5 rounded-card p-3.5">
      <AiAvatar mono={model.mono} glow={model.glow} logo={logoOf(model)} size={60} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h3 className="m-0 truncate text-[15px] font-semibold tracking-[-0.01em]">{model.name}</h3>
        <span className="truncate text-[12.5px] text-ink-muted">{model.vendor}</span>
        <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
          {model.tags.map((tag) => (
            <li key={tag} className={chip}>
              {tag}
            </li>
          ))}
        </ul>
        {model.usage && <p className="m-0 text-[12px] text-ink-muted">{model.usage}</p>}
      </div>
    </article>
  );
}

/** 推荐横幅上的一格数字：上面小字，下面大字 */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 px-4 first:pl-0">
      <span className="text-[11px] font-semibold uppercase tracking-[0.06em] opacity-70">
        {label}
      </span>
      <span className="truncate text-[15px] font-semibold tracking-[-0.01em]">{value}</span>
    </div>
  );
}

const HERO_GLASS =
  'inline-flex h-9 items-center gap-1.5 rounded-full border-0 bg-on-accent/18 px-4 text-[13.5px] font-semibold text-on-accent no-underline shadow-[inset_0_1px_0_color-mix(in_srgb,var(--oasis-on-accent)_35%,transparent)] backdrop-blur-xl hover:bg-on-accent/28';

/**
 * 推荐横幅（照 App Store「今日」页的大卡片）：挑一个能聊的 AI，铺它自己光色的深渐变，背后一个放大、淡淡的它家标志，
 * 左边是名字、一句话、几格数字（几档可选、最低单价、聊过没有），右边是浮起来的大图标。起过名字的 AI 优先（你常用的）
 */
function Featured({
  model,
  chatted,
  docked,
  onChat,
  onDock,
  busy,
}: {
  model: ModelEntry;
  chatted: boolean;
  docked: boolean;
  onChat: () => void;
  onDock: () => void;
  busy: boolean;
}) {
  const name = model.profile.name ?? model.name;
  const logo = logoOf(model);
  const cheapest = Math.min(...model.options.map((option) => option.inputPrice));
  return (
    <section
      aria-label="推荐"
      className="relative isolate flex min-h-[236px] items-center gap-10 overflow-hidden rounded-[30px] px-10 py-8 text-on-accent shadow-[var(--oasis-glass-edge),var(--oasis-shadow-lift)]"
      style={{
        background: `radial-gradient(90% 120% at 85% 15%, color-mix(in srgb, ${model.glow} 85%, var(--oasis-on-accent)), transparent 55%), radial-gradient(70% 90% at 0% 100%, color-mix(in srgb, ${model.glow} 45%, var(--oasis-icon-deepen)), transparent 70%), linear-gradient(135deg, color-mix(in srgb, ${model.glow} 70%, var(--oasis-icon-deepen)), color-mix(in srgb, ${model.glow} 40%, var(--oasis-icon-deepen)))`,
      }}
    >
      {/* 背后放大、转一点角度、很淡的它家标志 */}
      {logo && (
        <span
          aria-hidden="true"
          className="absolute -right-10 -top-16 -z-10 size-[360px] rotate-[-12deg] bg-on-accent opacity-[0.09]"
          style={{
            maskImage: `url("${logo}")`,
            maskSize: 'contain',
            maskRepeat: 'no-repeat',
          }}
        />
      )}
      {/* 顶上一道高光，像一块玻璃 */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] [background:var(--oasis-lg-sheen)] opacity-60"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <span className="text-[12px] font-semibold uppercase tracking-[0.1em] opacity-80">
          今日推荐 · {model.vendor}
        </span>
        <div className="flex flex-col gap-1.5">
          <h2 className="m-0 text-[40px] font-bold leading-[1.05] tracking-[-0.035em]">{name}</h2>
          <p className="m-0 max-w-[480px] text-[14.5px] leading-relaxed opacity-90">
            擅长{model.tags.join('、')}。和它私聊，你给它定的名字、人格会带进每一次对话。
          </p>
        </div>
        <div className="flex divide-x divide-on-accent/20 pt-1">
          <Stat label="档位" value={`${model.options.length} 档可选`} />
          <Stat label="现在用" value={model.versionLabel ?? '默认'} />
          {Number.isFinite(cheapest) && <Stat label="最低" value={`$${cheapest} / 百万 token`} />}
          <Stat label="你们" value={chatted ? '聊过' : '还没聊过'} />
        </div>
        <div className="mt-1 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onChat}
            disabled={busy}
            aria-label={`推荐：和 ${name} 私聊`}
            className="inline-flex h-9 items-center gap-1.5 rounded-full border-0 bg-on-accent px-5 text-[14px] font-semibold text-accent shadow-raised"
          >
            <MessageCircle size={15} strokeWidth={2.2} aria-hidden="true" />
            {chatted ? '继续私聊' : '开始私聊'}
          </button>
          <Link
            to="/ais/$key"
            params={{ key: model.key }}
            aria-label={`推荐：${model.name} 的设置`}
            className={HERO_GLASS}
          >
            <Settings2 size={15} aria-hidden="true" />
            设置
          </Link>
          <button type="button" onClick={onDock} className={HERO_GLASS}>
            {docked ? (
              <PinOff size={15} aria-hidden="true" />
            ) : (
              <Pin size={15} aria-hidden="true" />
            )}
            {docked ? '从程序坞移除' : '放进程序坞'}
          </button>
        </div>
      </div>
      {/* 浮起来的大图标，下面一圈它自己颜色的光 */}
      <span className="relative mr-4 shrink-0">
        <span
          aria-hidden="true"
          className="absolute inset-x-2 -bottom-4 h-8 rounded-full opacity-60 blur-xl"
          style={{ background: model.glow }}
        />
        <span className="relative block -rotate-6 drop-shadow-[0_22px_32px_var(--oasis-scrim)]">
          <AiAvatar mono={model.mono} glow={model.glow} logo={logo} size={140} />
        </span>
      </span>
    </section>
  );
}

export function AisPage() {
  const { data: models, isPending, error } = useQuery(modelsQuery);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [category, setCategory] = useState<Category>('llm');
  const [search, setSearch] = useState('');
  const start = useMutation({
    mutationFn: createDm,
    onSuccess: async (conversation) => {
      await queryClient.invalidateQueries({ queryKey: dmsQuery.queryKey });
      await navigate({ to: '/dms/$conversationId', params: { conversationId: conversation.id } });
    },
  });
  const keyword = search.trim().toLowerCase();
  const all = models ?? [];
  const chattable = all.filter((m) => m.category === 'llm' && m.available);
  const featured = chattable.find((m) => m.profile.name) ?? chattable[0];
  const dock = useDock(chattable.map((m) => m.key));
  const { data: dms = [] } = useQuery(dmsQuery);
  const dmOf = (key: string) => dms.find((dm) => dm.modelKey === key);
  const chat = (key: string) => {
    const dm = dmOf(key);
    if (dm) void navigate({ to: '/dms/$conversationId', params: { conversationId: dm.id } });
    else start.mutate(key);
  };
  const current = CATEGORIES.find((c) => c.id === category) ?? CATEGORIES[0]!;
  const shown = all.filter(
    (m) =>
      m.category === category &&
      (!keyword ||
        [m.name, m.vendor, m.profile.name ?? '', m.usage ?? '', ...m.tags].some((text) =>
          text.toLowerCase().includes(keyword),
        )),
  );

  return (
    <>
      <header className="flex flex-wrap items-end gap-3.5 px-1.5 pt-1">
        <div className="min-w-0 flex-[1_1_420px]">
          <h1 className="m-0 text-[34px] font-bold leading-[1.15] tracking-[-0.028em]">AI 们</h1>
          <p className="mb-0 mt-2 max-w-[640px] text-sm text-ink-muted">
            大语言模型能私聊，你可以给它们换档位、改名字、定人格，设定会带进每一次对话。其他几类模型是它们的工具，干活时由它们调用。
          </p>
        </div>
        <label className="flex h-9 w-[240px] max-w-full items-center gap-2 rounded-item bg-glass-active px-3 shadow-edge-strong focus-within:outline-3 focus-within:outline-accent/50">
          <Search size={16} aria-hidden="true" className="shrink-0 text-ink-muted" />
          <input
            type="search"
            aria-label="搜模型"
            placeholder="搜模型或特点"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-w-0 flex-1 border-0 bg-transparent text-[14px] text-ink outline-none placeholder:text-ink-muted"
          />
        </label>
        <button
          type="button"
          disabled
          title="即将开放"
          className="inline-flex h-9 items-center gap-1.5 rounded-full border-0 bg-well px-4 text-[13.5px] font-semibold text-accent disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Plus size={16} aria-hidden="true" />
          接入自己的模型（即将开放）
        </button>
      </header>
      {featured && !keyword && (
        <Featured
          model={featured}
          busy={start.isPending}
          chatted={!!dmOf(featured.key)}
          docked={dock.has(featured.key)}
          onChat={() => chat(featured.key)}
          onDock={() =>
            dock.has(featured.key) ? dock.remove(featured.key) : dock.put(featured.key)
          }
        />
      )}
      <ModelScopeToggle />

      <div
        role="tablist"
        aria-label="模型类别"
        className="flex max-w-full gap-0.5 self-start overflow-x-auto rounded-item bg-well p-[3px]"
      >
        {CATEGORIES.map((c) => {
          const on = c.id === category;
          return (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setCategory(c.id)}
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[7px] border-0 px-3.5 text-[13px] text-ink ${
                on
                  ? 'bg-glass-active font-semibold shadow-raised'
                  : 'bg-transparent hover:bg-nav-on'
              }`}
            >
              {c.label}
              <span className="font-display text-[11px] text-ink-muted">
                {all.filter((m) => m.category === c.id).length}
              </span>
            </button>
          );
        })}
      </div>
      <p className="m-0 px-2 text-[13px] text-ink-muted">{current.note}</p>

      {isPending && <EmptyHint>正在加载模型目录…</EmptyHint>}
      {error && (
        <EmptyHint>
          模型目录加载失败：{error instanceof ApiError ? error.message : '请刷新重试'}
        </EmptyHint>
      )}
      {start.error && (
        <p role="alert" className="m-0 px-1 text-sm text-danger">
          {start.error instanceof ApiError ? start.error.message : '没能开始私聊，请重试'}
        </p>
      )}
      {models && shown.length === 0 && (
        <EmptyHint>{keyword ? '没有匹配的模型。' : '这一类还没有接入的模型。'}</EmptyHint>
      )}
      <div
        role="tabpanel"
        aria-label={current.label}
        className="grid grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-3.5"
      >
        {shown.map((model) =>
          model.category === 'llm' ? (
            <ChatCard
              key={model.key}
              model={model}
              busy={start.isPending}
              onChat={() => start.mutate(model.key)}
              docked={dock.has(model.key)}
              onDock={() => (dock.has(model.key) ? dock.remove(model.key) : dock.put(model.key))}
            />
          ) : (
            <ToolCard key={model.key} model={model} />
          ),
        )}
      </div>
    </>
  );
}
