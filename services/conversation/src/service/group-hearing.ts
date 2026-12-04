// 群里叫到一个 AI、或有话插进它正在做的一轮时交给它什么。群里每个 AI 一份自己的会话（用户 2026-12-05 定）：
// 它自己说过的话、做过的步骤在它的会话记录里；交给它的是它上次听到之后群里发生的——人说的话（谁、几点、@ 了谁、
// 带了什么文件），别的 AI 的每一段（说的话、做的步骤每步一行、交了什么、算在哪个任务上、还在不在做），发的分工单；
// 最后一行照实写为什么交给它。它的会话刚开始（还没有会话记录）时连同它自己之前说的一起给，让它知道前因后果。
// 人设后面接上群里有谁、每个 AI 负责什么。
import type { Dispatch, Mention } from '@oasis/contracts/conversation';
import type { Heard } from '../repo/group-seats.ts';
import type { handOver } from './hand-over.ts';
import { taskTitle } from './task-title.ts';

/** 拷进工作目录的文件，和接在话后面、告诉 AI 文件在哪的说明 */
type Handed = ReturnType<typeof handOver>;

/** 群里一个 AI 的一轮交给它的东西：那段话、接在人设后面的群说明、任务名、说了叫它的话的人 */
export interface SeatBrief {
  text: string;
  persona: string;
  title: string;
  callers: string[];
  /** 群文件里这个工作目录还没拿到的（人新传的）：拷进工作目录（group-files.ts） */
  files?: Handed;
  /** 原来的工作目录接不上、这一轮从头开始时：全部群文件 */
  allFiles?: Handed;
  /** 这一轮是在改这些成果（任务卡上的「编辑」） */
  revising?: string[];
  /** 叫它的那句是派送出去的（一个任务）：哪种派送、哪句话派的（同一次派送叫的几个 AI 做同一个任务） */
  dispatch?: { via: Dispatch; from: string };
  /** 叫它的那句是在哪个任务箱里说的（任务卡那条消息）：接着做那个任务 */
  box?: string;
}

/** 群里有谁 */
export interface Roster {
  title: string;
  ownerId: string;
  members: { userId: string; displayName: string }[];
  ais: { key: string; name: string; role: string }[];
}

/** 一次最多交给 AI 多少条、多少字；更早的只告诉它还有几条 */
const MAX_HEARD = 40;
const MAX_CHARS = 12_000;
/** 别的 AI 的一段：说的话最多多少字、最多列多少步（更早的只数个数） */
const WORK_CHARS = 3000;
const WORK_STEPS = 12;
const TASK_STATUS = { running: '还在做', done: '做完了', stopped: '停下了', failed: '没做成' };
const ITEM_STATUS = {
  waiting: '还没开工',
  running: '在做',
  done: '交了',
  declined: '没接',
  failed: '没做成',
  stopped: '停下了',
  dropped: '撤掉了',
};

/** 这句话没点名某个 AI、由 lead 出来负责：@ 了全体，或派送时、在任务箱里说话时没点名 */
const toEveryone = (message: Heard) =>
  message.mentions.some((m) => m.kind === 'all') ||
  ((message.dispatch !== undefined || message.box !== undefined) &&
    !message.mentions.some((m) => m.kind === 'ai'));

/** 这句话叫了哪几个 AI（按 @ 的先后；对全体说的是挑中先出来负责的那个） */
export const called = (message: Heard): string[] =>
  message.authorKind !== 'user'
    ? []
    : [
        ...new Set([
          ...message.mentions.flatMap((m) => (m.kind === 'ai' ? [m.key] : [])),
          ...(toEveryone(message) && message.lead ? [message.lead] : []),
        ]),
      ];

const clock = (at: Date) => at.toISOString().slice(5, 16).replace('T', ' ');

function mentionName(mention: Mention, roster: Roster): string {
  if (mention.kind === 'all') return '全体 AI';
  if (mention.kind === 'ai')
    return roster.ais.find((ai) => ai.key === mention.key)?.name ?? mention.key;
  return roster.members.find((m) => m.userId === mention.userId)?.displayName ?? '成员';
}

const aiName = (key: string, roster: Roster) =>
  roster.ais.find((ai) => ai.key === key)?.name ?? key;

/** 别的 AI 的一段：说的话原样（太长的截掉后面），做的步骤每步一行，交了什么，算在哪个任务上 */
function workLines(message: Heard, work: NonNullable<Heard['work']>): string {
  const state = work.streaming
    ? '（这一段还在做，下面是到目前为止的）'
    : work.failed
      ? '（出错停了）'
      : '';
  const said =
    message.content.length > WORK_CHARS
      ? `${message.content.slice(0, WORK_CHARS)}…（后面还有 ${message.content.length - WORK_CHARS} 字）`
      : message.content;
  const shown = work.steps.slice(-WORK_STEPS);
  const steps = shown.map(
    (step) =>
      `  - ${step.label}${step.status === 'running' ? '（在做）' : step.status === 'failed' ? `（没成${step.detail ? `：${step.detail}` : ''}）` : ''}`,
  );
  return [
    `${said || '（没说话）'}${state}`,
    ...(steps.length
      ? [
          `  做的步骤${work.steps.length > shown.length ? `（前面还有 ${work.steps.length - shown.length} 步）` : ''}：`,
          ...steps,
        ]
      : []),
    ...(work.delivered.length ? [`  交了：${work.delivered.join('、')}`] : []),
    ...(work.task
      ? [`  这一段算在任务「${work.task.title}」上（任务现在${TASK_STATUS[work.task.status]}）`]
      : []),
  ].join('\n');
}

function line(message: Heard, roster: Roster): string {
  const who =
    message.authorKind === 'ai'
      ? `${message.name}（AI）`
      : message.authorId === roster.ownerId
        ? `${message.name}（群主）`
        : message.name;
  if (message.assign)
    return `[${clock(message.createdAt)}] ${who}发了分工单「${message.assign.title}」：${message.assign.items
      .map(
        (item) =>
          `第 ${item.id} 项给 ${aiName(item.key, roster)}：${item.task}（${ITEM_STATUS[item.status]}）`,
      )
      .join('；')}`;
  if (message.work)
    return `[${clock(message.createdAt)}] ${who}：${workLines(message, message.work)}`;
  // @ 一般就写在话里；更早的话、不是从输入框发的（让它接着做）没写在话里的，写在前面
  const at = message.mentions
    .map((m) => `@${mentionName(m, roster)}`)
    .filter((name) => !message.content.includes(name))
    .join(' ');
  const files = message.files.length ? `（带了群文件：${message.files.join('、')}）` : '';
  return `[${clock(message.createdAt)}] ${who}${at ? ` ${at}` : ''}：${message.content}${files}`;
}

/** 从最新的往回留，留到条数或字数的上限；返回留下的几行 */
function recent(heard: Heard[], roster: Roster): string[] {
  const lines: string[] = [];
  let size = 0;
  for (const message of heard.slice(-MAX_HEARD).reverse()) {
    const text = line(message, roster);
    if (lines.length && size + text.length > MAX_CHARS) break;
    size += text.length;
    lines.unshift(text);
  }
  return lines;
}

/** 接在人设后面的一节：群名、群里的人、群里的 AI 和各自负责什么、这一轮是谁 */
export function groupPersona(key: string, roster: Roster): string {
  const people = roster.members
    .map((m) => (m.userId === roster.ownerId ? `${m.displayName}（群主）` : m.displayName))
    .join('、');
  const ais = roster.ais
    .map((ai) => {
      const notes = [ai.key === key ? '你' : '', ai.role ? `负责：${ai.role}` : '']
        .filter(Boolean)
        .join('；');
      return notes ? `${ai.name}（${notes}）` : ai.name;
    })
    .join('、');
  return `## 你所在的群\n\n- 群名：${roster.title}\n- 群里的人：${people}\n- 群里的 AI：${ais}`;
}

/** 群里的话连成的一段。skipped：更早还有多少条没取出来；ending：最后一行（为什么轮到它） */
export function hearingText(heard: Heard[], roster: Roster, skipped: number, ending: string) {
  if (!heard.length) return ending;
  const lines = recent(heard, roster);
  const omitted = skipped + heard.length - lines.length;
  return [
    '群里的新消息（时间是 UTC）：',
    ...(omitted > 0 ? [`（更早还有 ${omitted} 条没列出来）`] : []),
    ...lines,
    '',
    ending,
  ].join('\n');
}

/** 交给 key 这个 AI 的一轮：群里的新消息，最后一行是 ending */
export function seatBrief(
  key: string,
  roster: Roster,
  heard: Heard[],
  skipped: number,
  ending: string,
  title = taskTitle([], heard.at(-1)?.content ?? '群里闲聊'),
): SeatBrief {
  return {
    text: hearingText(heard, roster, skipped, ending),
    persona: groupPersona(key, roster),
    title,
    callers: [],
  };
}

/** 任务名里不要「@谁」（@ 写在话里，2026-12-02 起） */
function unmentioned(text: string, roster: Roster): string {
  const names = [
    '全体 AI',
    ...roster.ais.map((ai) => ai.name),
    ...roster.members.map((m) => m.displayName),
  ];
  return names
    .sort((a, b) => b.length - a.length)
    .reduce((rest, name) => rest.replaceAll(`@${name} `, '').replaceAll(`@${name}`, ''), text)
    .trim();
}

/**
 * 有人叫 key 这个 AI 时交给它的一轮：最后一行写明谁叫的它、怎么叫的；这些话里没有叫它的返回 undefined。
 * heard：群里的新消息，按先后；skipped：更早还有多少条没取出来；focus：按第几条话开这一轮（排在它后面的那件，
 * 不给就是叫它的最后一句）；note：接在最后一行后面的一句。
 */
export function calledBrief(
  key: string,
  roster: Roster,
  heard: Heard[],
  skipped: number,
  focus?: number,
  note = '',
): SeatBrief | undefined {
  const mine = heard.filter((message) => called(message).includes(key));
  const last = mine.find((message) => message.seq === focus) ?? mine.at(-1);
  if (!last) return undefined;
  const names = [...new Set(mine.map((message) => message.name))].join('、');
  const byName = last.mentions.some((m) => m.kind === 'ai' && m.key === key);
  const sent = last.dispatch ? (last.dispatch === 'cloud' ? '云端派送' : '本地派送') : '';
  const how = last.revising?.length
    ? '让你改这个任务的成果'
    : last.box
      ? '在任务箱里接着说这个任务的事'
      : byName
        ? `@ 了你${sent ? `，这件事是用「${sent}」派出来的一个任务` : ''}`
        : `${sent ? `用「${sent}」派出一个任务` : '@ 了全体 AI'}，判断下来你最对口，由你先出来负责`;
  return {
    ...seatBrief(
      key,
      roster,
      heard,
      skipped,
      `轮到你了：${names} ${how}。${note}`,
      taskTitle([], unmentioned(last.content, roster) || last.content),
    ),
    callers: [...new Set(mine.map((message) => message.authorId))],
    ...(last.revising?.length ? { revising: last.revising } : {}),
    ...(last.dispatch ? { dispatch: { via: last.dispatch, from: last.id } } : {}),
    ...(last.box ? { box: last.box } : {}),
  };
}
