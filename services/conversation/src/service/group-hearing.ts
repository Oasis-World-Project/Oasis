// 群里轮到一个 AI 时交给它什么。一个群就是一份会话：AI 说过的话、做过的步骤都在会话记录里，交给它的是群里
// 人新说的话（谁说的、几点、@ 了谁），最后写明为什么轮到它；这份会话刚开始（还没有会话记录）时连同之前
// AI 说的话一起给，让它知道前因后果。人设后面接上群里有谁、每个 AI 负责什么。
import type { Mention } from '@oasis/contracts/conversation';
import type { handOver } from './hand-over.ts';
import { taskTitle } from './task-title.ts';

/** 拷进工作目录的文件，和接在话后面、告诉 AI 文件在哪的说明 */
type Handed = ReturnType<typeof handOver>;

/** 群里的一轮交给 AI 的东西：哪个 AI 做、那段话、接在人设后面的群说明、任务名、说了叫它的话的人 */
export interface SeatBrief {
  /** 做这一轮的 AI */
  key: string;
  text: string;
  persona: string;
  title: string;
  callers: string[];
  /** 群文件里这份会话还没拿到的（人新传的）：拷进工作目录（group-files.ts） */
  files?: Handed;
  /** 原来的工作目录接不上、这一轮从头开始时：全部群文件 */
  allFiles?: Handed;
  /** 这一轮是在改这些成果（任务卡上的「编辑」） */
  revising?: string[];
  /** 叫它的那句是打开「云端派送」发的：这一轮可以租云端机器 */
  cloud?: boolean;
}

/** 群里的一句话里 AI 听的那部分 */
export interface Heard {
  seq: number;
  authorKind: 'user' | 'ai';
  /** 用户 ID，或 AI 的 key */
  authorId: string;
  /** 群内名，或 AI 的名字 */
  name: string;
  content: string;
  createdAt: Date;
  mentions: Mention[];
  /** 这句话带的文件、引用的群文件（文件名） */
  files: string[];
  /** 这句是打开「云端派送」发的 */
  cloud?: boolean;
  /** @ 了全体或派到云端又没点名时，挑中先出来负责的那个 AI */
  lead?: string;
  /** 这句话要改的成果（任务卡上的「编辑」） */
  revising?: string[];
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

/** 这句话是对全体 AI 说的：@ 了全体，或派到云端又没点名某个 AI */
const toEveryone = (message: Heard) =>
  message.mentions.some((m) => m.kind === 'all') ||
  (message.cloud === true && !message.mentions.some((m) => m.kind === 'ai'));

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

function line(message: Heard, roster: Roster): string {
  const who =
    message.authorKind === 'ai'
      ? `${message.name}（AI）`
      : message.authorId === roster.ownerId
        ? `${message.name}（群主）`
        : message.name;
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
    key,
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
 * heard：群里的新消息，按先后；skipped：更早还有多少条没取出来。
 */
export function calledBrief(
  key: string,
  roster: Roster,
  heard: Heard[],
  skipped: number,
): SeatBrief | undefined {
  const mine = heard.filter((message) => called(message).includes(key));
  const last = mine.at(-1);
  if (!last) return undefined;
  const names = [...new Set(mine.map((message) => message.name))].join('、');
  const byName = last.mentions.some((m) => m.kind === 'ai' && m.key === key);
  const how = last.revising?.length
    ? '让你改你做的这个任务'
    : byName
      ? `@ 了你${last.cloud ? '，这件事派到云端做，由你负责' : ''}`
      : `${last.cloud ? '把一件事派到云端做' : '@ 了全体 AI'}，判断下来你最对口，由你先出来负责`;
  return {
    ...seatBrief(
      key,
      roster,
      heard,
      skipped,
      `轮到你了：${names} ${how}。`,
      taskTitle([], unmentioned(last.content, roster) || last.content),
    ),
    callers: [...new Set(mine.map((message) => message.authorId))],
    ...(last.revising?.length ? { revising: last.revising } : {}),
    ...(last.cloud ? { cloud: true } : {}),
  };
}
