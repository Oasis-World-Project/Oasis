// 聊天里的消息（群、好友、和 AI 的私聊同一套）。照原型 ②：每句话都有头像和名字，别人的在左、我的在右；
// 时间分隔、话带的文件、AI 的话（气泡带它的光色；干活的过程收成一行，点开看）。
// 任务箱（照原型 ㉛）：派送出去的那句话下面跟一个任务箱，这个任务里的话（AI 在箱子里说的做的、用户点开箱子在里面
// 说的）不在聊天里一条条显示，都收在箱子里；AI 在箱子里做着时回了在外面说的话，回的那几句在聊天里也显示一份。
// AI 在做时说的话马上送到它那一轮、它先回（用户 2026-12-05 定）；要单开一轮的（新派的任务、让它改成果）下面写着
// 它手上这件做完接着做。AI 回的不是紧挨着的那句时，名字旁边写着回的是哪句。送不进去还排着的话不在这里（在
// 输入框上面），开新话题的地方有一条分隔。
import type { Mention } from '@oasis/contracts/conversation';
import type { GroupMessage, GroupSnapshot } from '@oasis/contracts/group';
import { Fragment, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { AiBody } from '../chat/AiMessage.tsx';
import { ViaTag } from '../chat/dispatch.tsx';
import { MessageText } from '../chat/MessageText.tsx';
import { splitBlocks } from '../chat/blocks.ts';
import { ChatActionsContext } from '../chat/use-chat-actions.ts';
import { useStickToBottom } from '../chat/use-stick-to-bottom.ts';
import { AiAvatar } from '../ui/Avatar.tsx';
import { logoOf } from '../ui/ai-logos.ts';
import { actionsFor } from './ai-actions.ts';
import { AssignProgress } from './AssignProgress.tsx';
import { MemberAvatar } from './Members.tsx';
import { MessageFiles, RevisedArtifacts } from './MessageFiles.tsx';
import { MessageActions } from './MessageActions.tsx';
import { aiLook, DIVIDER_GAP_MS, dividerText } from './people.ts';
import { splitMentions } from './mention-text.ts';
import { mentionText, useRoom } from './room.ts';
import { FilePill } from './workbench/files.tsx';
import { TaskBox, TaskRef } from './workbench/TaskBox.tsx';
import { tasksOf } from './workbench/tasks.ts';

type TextMessage = Extract<GroupMessage, { kind: 'text' }>;

/** 一句话的排版：头像在上角，旁边一行名字，下面是内容；我的靠右 */
function Row({
  mine = false,
  avatar,
  name,
  note,
  children,
}: {
  mine?: boolean;
  avatar: ReactNode;
  name: string;
  /** 名字旁边的小字（插话、任务） */
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`flex items-start gap-2.5 ${mine ? 'flex-row-reverse' : ''}`}>
      {avatar}
      <div className={`flex min-w-0 flex-1 flex-col gap-1.5 ${mine ? 'items-end' : 'items-start'}`}>
        <span className="flex items-center gap-2 px-1 text-xs text-ink-muted">
          <span className="font-medium text-ink">{name}</span>
          {note}
        </span>
        {children}
      </div>
    </div>
  );
}

/** 这句话排在哪几个 AI 手上那件后面（它们已经回过这句，手上的做完接着单开一轮做） */
const queuedFor = (message: TextMessage, group: GroupSnapshot) =>
  group.queue.filter((item) => item.seq === message.seq).map((item) => item.key);

/** 几秒内的新消息：出现时带一个浮上来的动画 */
const RISE = 'animate-[oasis-rise_420ms_var(--ease-out)]';
const isFresh = (createdAt: string) => Date.now() - Date.parse(createdAt) < 5_000;

/** 回的那句话：开头一段 */
const snippet = (text: string) => (text.length > 24 ? `${text.slice(0, 24)}…` : text);

/**
 * 人说的话：话里的「@谁」标亮。更早的话（@ 不写在话里），和不是从输入框发的（让它接着做、让 AI 改），
 * @ 了谁写在最前面
 */
function SaidText({
  content,
  mentions,
  mine,
}: {
  content: string;
  mentions: Mention[];
  mine: boolean;
}) {
  const room = useRoom();
  const names = mentions.map((mention) => ({ name: mentionText(room, mention), mention }));
  const before = names.filter((item) => !content.includes(`@${item.name}`));
  const tone = mine
    ? 'font-semibold text-on-accent underline decoration-on-accent/50 underline-offset-2'
    : 'rounded-full bg-accent-tint px-1.5 text-accent-ink';
  return (
    <>
      {before.length > 0 && (
        <span className={`font-semibold ${mine ? 'text-on-accent' : 'text-accent-ink'}`}>
          {before.map((item) => `@${item.name}`).join(' ')}{' '}
        </span>
      )}
      <MessageText
        content={content}
        mark={(text) =>
          splitMentions(text, names).map((piece, index) =>
            piece.mention ? (
              <span key={index} className={tone}>
                {piece.text}
              </span>
            ) : (
              piece.text
            ),
          )
        }
      />
    </>
  );
}

function UserMessage({
  message,
  unseen,
  retractable,
}: {
  message: TextMessage;
  unseen: boolean;
  /** 我的最后一句：能编辑、删除 */
  retractable: boolean;
}) {
  const { group, me, models } = useRoom();
  const mine = message.authorId === me;
  const mentions = message.data.mentions ?? [];
  const queued = queuedFor(message, group);
  // 只发了文件、没写字，也没 @ 谁：不画空气泡
  const said = message.content.length > 0 || mentions.length > 0;
  // 派送出去的写明是哪一种；对全体说的话（@ 了全体，或派送时没点名）写明挑了谁先出来负责
  const { dispatch, lead, interjection, pending, artifacts = [] } = message.data;
  const words = [
    lead ? `由 ${aiLook(models, lead).name} 先出来负责` : '',
    // 私聊里的插话：送进去了，AI 做完手上这一步就看到、先回
    interjection ? (unseen ? '插话 · AI 做完手上这一步就回' : '插话') : '',
    // 私聊里要单开一轮的：它回过了，手上这件做完接着做
    interjection && pending ? '它手上这件做完接着做' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const note = (dispatch || words) && (
    <>
      {dispatch && <ViaTag via={dispatch} />}
      {words && <span>{words}</span>}
    </>
  );
  return (
    <Row
      mine={mine}
      name={message.displayName}
      note={note}
      avatar={
        <MemberAvatar
          member={{
            userId: message.authorId,
            displayName: message.displayName,
            avatarVersion:
              group.members.find((member) => member.userId === message.authorId)?.avatarVersion ??
              0,
          }}
          size={30}
        />
      }
    >
      {said && (
        <div
          className={`m-0 max-w-[min(560px,78%)] whitespace-pre-wrap break-words px-4 py-2.5 text-[14.5px] leading-[1.65] ${
            mine ? 'bubble-out bg-accent text-on-accent' : 'bubble-in bg-bubble text-ink'
          }`}
        >
          <SaidText content={message.content} mentions={mentions} mine={mine} />
        </div>
      )}
      {artifacts.length > 0 && <RevisedArtifacts artifacts={artifacts} />}
      <MessageFiles message={message} mine={mine} />
      {message.content.length > 0 && (
        <MessageActions text={message.content} retract={retractable ? message.id : undefined} />
      )}
      {queued.length > 0 && (
        <p className="m-0 px-1 text-xs text-ink-muted">
          {queued.map((key) => aiLook(models, key).name).join('、')} 手上这件做完接着做
        </p>
      )}
    </Row>
  );
}

function AiSays({
  message,
  latest,
  replied,
}: {
  message: TextMessage;
  latest: boolean;
  /** 它这一段回的那句话（不是紧挨着它的那句时才给） */
  replied?: TextMessage;
}) {
  const { models } = useRoom();
  const look = aiLook(models, message.authorId, message.displayName);
  // 复制的是它说的话：问卷、任务单这些卡片和不显示的块不算
  const said = splitBlocks(message.content)
    .flatMap((block) => (block.kind === 'text' ? [block.text] : []))
    .join('\n\n');
  return (
    <Row
      name={look.name}
      note={
        replied && (
          <span>
            回 {replied.displayName}：「{snippet(replied.content)}」
          </span>
        )
      }
      avatar={
        <AiAvatar
          mono={look.mono}
          glow={look.glow}
          logo={logoOf(look)}
          size={30}
          glowing={message.status === 'streaming'}
        />
      }
    >
      <div className="flex min-w-0 max-w-[min(640px,100%)] flex-col gap-2 text-[14.5px] leading-[1.65]">
        <AiBody
          message={message}
          latest={latest}
          bubble={{
            className: 'bubble-in shadow-bubble-edge',
            style: { background: `color-mix(in srgb, ${look.glow} 16%, var(--oasis-bubble))` },
          }}
        />
        {/* 不是任务的一轮交的成果（任务的在任务箱里） */}
        {(message.data.files?.length ?? 0) > 0 && (
          <ul aria-label="交出的文件" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
            {message.data.files?.map((file) => (
              <li key={file.artifactId} className="flex max-w-full">
                <FilePill path={file.path} name={file.name} />
              </li>
            ))}
          </ul>
        )}
        {message.status !== 'streaming' && said && <MessageActions text={said} />}
      </div>
    </Row>
  );
}

/** AI 在箱子里的一段话开头说的那几句（第一步之前的文字） */
const leadText = (message: TextMessage) => {
  const parts = message.data.parts ?? [];
  const end = parts.findIndex((part) => part.type !== 'text');
  return (end < 0 ? parts : parts.slice(0, end)).filter((part) => part.type === 'text');
};

/**
 * AI 在任务箱里做着时回了在箱子外面说的话：回的那几句在箱子里，聊天里也显示一份，下面带着说的是哪个任务
 * （只是看着隔开，上下文是同一份；点那个任务也是打开任务箱）
 */
function AsideReply({ message }: { message: TextMessage }) {
  const { models, bench } = useRoom();
  const look = aiLook(models, message.authorId, message.displayName);
  const task = bench.tasks.find((item) => item.box === message.data.box);
  const reply = { ...message, status: 'complete' as const, data: { parts: leadText(message) } };
  return (
    <Row
      name={look.name}
      avatar={<AiAvatar mono={look.mono} glow={look.glow} logo={logoOf(look)} size={30} />}
    >
      <div className="flex min-w-0 max-w-[min(640px,100%)] flex-col items-start gap-2 text-[14.5px] leading-[1.65]">
        <AiBody
          message={reply}
          latest={false}
          bubble={{
            className: 'bubble-in shadow-bubble-edge',
            style: { background: `color-mix(in srgb, ${look.glow} 16%, var(--oasis-bubble))` },
          }}
        />
        {task && <TaskRef task={task} onOpen={() => bench.openTasks(task.box)} />}
      </div>
    </Row>
  );
}

/** 聊天里的任务箱：和工作台「任务」里是同一个任务，点开弹出它的窗（成果、过程和对话） */
function TaskStrip({ message }: { message: Extract<GroupMessage, { kind: 'task' }> }) {
  const { bench } = useRoom();
  // 已经读到这个任务就用那一条（带着过程）；太早的任务没读到，就按这张卡拼
  const task = useMemo(
    () => bench.tasks.find((item) => item.box === message.id) ?? tasksOf([message])[0],
    [bench.tasks, message],
  );
  return task ? (
    <div className="flex pl-10">
      <TaskBox task={task} onOpen={() => bench.openTasks(message.id)} />
    </div>
  ) : null;
}

export function RoomMessages({ hasOlder, onOlder }: { hasOlder: boolean; onOlder: () => void }) {
  const room = useRoom();
  const { group, busy } = room;
  // 私聊里送不进去、还排着的话不在聊天里（在输入框上面），交给 AI 时才进来；送进去让它回过、排着单开一轮的在
  const all = useMemo(
    () =>
      group.messages.filter((m) => !(m.kind === 'text' && m.data.pending && !m.data.interjection)),
    [group.messages],
  );
  /** AI 的一段回的是哪句：插话时记着（replyTo）；更早的没记，就是紧挨着它的前一句 */
  const askedOf = useMemo(() => {
    const byId = new Map(all.map((m) => [m.id, m]));
    return (m: GroupMessage, index: number): TextMessage | undefined => {
      if (m.kind !== 'text' || m.role !== 'assistant') return undefined;
      const asked = m.data.replyTo ? byId.get(m.data.replyTo) : all[index - 1];
      return asked?.kind === 'text' && asked.role === 'user' ? asked : undefined;
    };
  }, [all]);
  // 箱子里的一段 AI 的话，回的是在箱子外面说的：它开头回的那几句在聊天里也显示一份
  const asides = useMemo(
    () =>
      new Set(
        all.flatMap((m, index) => {
          const asked = askedOf(m, index);
          return m.kind === 'text' &&
            m.data.box &&
            asked &&
            !asked.data.box &&
            !asked.data.dispatch &&
            leadText(m).length > 0
            ? [m.id]
            : [];
        }),
      ),
    [all, askedOf],
  );
  // 任务箱里的话（AI 在箱子里说的做的、用户点开箱子在里面说的）不在聊天里一条条显示
  const messages = useMemo(
    () => all.filter((m) => !(m.kind === 'text' && m.data.box) || asides.has(m.id)),
    [all, asides],
  );
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const toBottom = useStickToBottom(scroller, content);
  // 自己刚发了一句：不管翻到哪都回到底部
  const last = messages.at(-1);
  const mine = last?.role === 'user' && last.authorId === room.me ? last.id : undefined;
  const followed = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!mine || followed.current === mine) return;
    followed.current = mine;
    toBottom();
  }, [mine, toBottom]);
  // 每个 AI 最新的一条话：只有它能答问卷、点「继续」；开了新话题，之前的都不算最新。
  // 和 AI 的私聊里后面有了新的话（我的或它的）就不算：问卷答过了、任务单确认过了
  const latest = useMemo(() => {
    const last = new Map<string, string>();
    for (const message of messages) {
      if (message.kind === 'topic' || (group.kind === 'dm' && message.kind === 'text'))
        last.clear();
      if (message.kind === 'text' && message.role === 'assistant')
        last.set(message.authorId, message.id);
    }
    return new Set(last.values());
  }, [messages, group.kind]);
  const actions = useMemo(
    () => new Map(group.ais.map((ai) => [ai.key, actionsFor(room, ai.key)])),
    [group.ais, room],
  );
  // 和 AI 的私聊里我的最后一句（它没在做）：能编辑、删除
  const lastMine = useMemo(() => {
    const last = messages.findLast((m) => m.role === 'user');
    return group.kind === 'dm' && !group.ais[0]?.runId && last?.kind === 'text'
      ? last.id
      : undefined;
  }, [messages, group.kind, group.ais]);
  /** 这一段回的那句（记着回的是哪句、又不是聊天里紧挨着它的那句时才写出来） */
  const repliedOf = (message: TextMessage, previous: GroupMessage | undefined) => {
    if (!message.data.replyTo) return undefined;
    const asked = askedOf(message, all.indexOf(message));
    return asked && previous?.id !== asked.id ? asked : undefined;
  };
  const now = new Date();
  // 消息区是 relative：消息里绝对定位的东西以它为定位基准，跟着它裁剪和滚动（私聊页同样的处理）
  return (
    <div
      ref={scroller}
      className="fade-top scroll-quiet relative min-h-0 flex-1 overflow-y-auto px-6 pb-2 pt-1"
    >
      <div ref={content} aria-label="消息记录" role="log" className="flex flex-col gap-4 pt-2.5">
        {hasOlder && (
          <button
            type="button"
            disabled={busy}
            onClick={onOlder}
            className="h-8 cursor-pointer self-center rounded-full border-0 bg-well px-4 text-xs text-ink disabled:opacity-45"
          >
            查看更早消息
          </button>
        )}
        {!messages.length && (
          <p className="m-0 pt-10 text-center text-[13px] leading-[1.8] text-ink-muted">
            {group.kind === 'dm' ? (
              <>
                打个招呼，或者直接说要做什么：写文档、做图、做视频、做网页都行。
                <br />
                可以附上文件；它做的时候你说的话马上送到，它做完手上这一步先回你，也可以随时让它停下。
              </>
            ) : group.ais.length ? (
              '说点什么，或者 @ 一个 AI 让它帮忙。'
            ) : (
              '发一句话，开始聊天。'
            )}
          </p>
        )}
        {messages.map((message, index) => {
          const at = new Date(message.createdAt);
          const previous = messages[index - 1];
          const divider =
            !previous || at.getTime() - Date.parse(previous.createdAt) > DIVIDER_GAP_MS;
          return (
            <Fragment key={message.id}>
              {divider && (
                <div className="text-center text-xs text-ink-muted">{dividerText(at, now)}</div>
              )}
              {/* 刚发出、刚收到的话从下面轻轻浮上来（打开聊天时已有的不动） */}
              <div className={isFresh(message.createdAt) ? RISE : undefined}>
                {message.kind === 'topic' ? (
                  <div
                    role="separator"
                    className="flex items-center gap-3 py-1 text-xs text-ink-muted"
                  >
                    <span className="h-px flex-1 bg-hairline" />
                    {/* 「开了新话题」或「换到你的电脑（…）干活，开了新话题」 */}
                    <span className="max-w-[70%] text-center">
                      {message.content} · AI 从这里起不记得之前的事
                    </span>
                    <span className="h-px flex-1 bg-hairline" />
                  </div>
                ) : message.kind === 'task' ? (
                  <TaskStrip message={message} />
                ) : message.kind === 'assign' ? (
                  <AssignProgress
                    card={message.data}
                    authorId={message.authorId}
                    name={message.displayName}
                  />
                ) : message.role === 'user' ? (
                  <UserMessage
                    message={message}
                    retractable={message.id === lastMine}
                    // AI 看到插话才接着写回它的那一段：还没有回它的那一段、前面那段还在写，就是还没看到
                    unseen={
                      !all.some((m) => m.kind === 'text' && m.data.replyTo === message.id) &&
                      all
                        .slice(0, all.indexOf(message))
                        .some((m) => m.role === 'assistant' && m.status === 'streaming') &&
                      !all
                        .slice(all.indexOf(message) + 1)
                        .some((m) => m.role === 'assistant' && m.kind === 'text')
                    }
                  />
                ) : asides.has(message.id) ? (
                  <AsideReply message={message} />
                ) : (
                  <ChatActionsContext.Provider
                    value={actions.get(message.authorId) ?? actionsFor(room, message.authorId)}
                  >
                    <AiSays
                      message={message}
                      latest={latest.has(message.id)}
                      replied={repliedOf(message, previous)}
                    />
                  </ChatActionsContext.Provider>
                )}
              </div>
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}
