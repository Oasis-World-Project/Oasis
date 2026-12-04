// 群的几种行，和几处都要用的查询：群、群里的一个 AI（名单上它那一行，也是它在群里的那份会话）、消息。
import type pg from 'pg';
import type { GroupMessage } from '@oasis/contracts/group';
import type { Permissions, Workplace } from '@oasis/contracts/harness';
import type { Turn } from './schema.ts';

export type GroupRow = {
  id: string;
  /** 群，两个好友的私聊，或和一个 AI 的私聊（读消息和推送是同一套） */
  kind: 'group' | 'direct' | 'dm';
  title: string;
  owner_id: string;
  created_at: Date;
  options: Record<string, unknown>;
  /** 下面几样是和 AI 的私聊这份会话的；群这一行没有（群里每个 AI 一份会话，在它那一行上），在哪干活和权限是群的 */
  model_key: string | null;
  turn: Turn | null;
  heard_seq: string;
  workplace: Workplace | null;
  permissions: Permissions | null;
};
/** 排在一个 AI 手上那件后面的事：因为群里第几条话、谁说的；told：当时已经作为插话送给它看过、回过了 */
export interface Queued {
  seq: number;
  by: string;
  told?: boolean;
}
/** 群里的一个 AI：名单上它那一行，也是它在群里的那份会话（正在做的一轮记在 turn 上） */
export interface SeatRow {
  id: string;
  model_key: string;
  /** AI 的名字（进群时、每次开一轮时记下） */
  title: string;
  /**
   * role：在群里负责什么；removedAt：什么时候被移出的；warmth：判断出来它平时有多爱说话（0 到 1）；
   * assignedSeq：最近一次被派活时群里到第几条了（它的「越聊越低」从那里重新算）；queue：排在它手上那件后面的事
   */
  options: {
    role?: string;
    removedAt?: string;
    warmth?: number;
    assignedSeq?: number;
    queue?: Queued[];
  };
  turn: Turn | null;
}
export type MessageRow = {
  id: string;
  seq: string;
  author_kind: 'user' | 'ai';
  author_id: string;
  content: string;
  status: string;
  error: string | null;
  kind: string;
  data: Record<string, unknown>;
  created_at: Date;
};
export const MESSAGE_COLUMNS =
  'id,seq,author_kind,author_id,content,status,error,kind,data,created_at';
const SEAT_COLUMNS = 'id,model_key,title,options,turn';
/** 还在变的消息：AI 正在写的话、进行中的任务卡、没关上的分工单、排着的话（AI 做完手上那件接着做） */
export const IN_FLUX =
  "(status='streaming' or (kind='task' and data->>'status'='running') or (kind='assign' and data->>'status'='open') or data->>'pending'='true')";

/** 群里的 AI，按进群先后；all：连被移出的也算（它们说过的话还要显示名字） */
export async function seatsOf(db: pg.Pool | pg.PoolClient, groupId: string, all = false) {
  const { rows } = await db.query<SeatRow>(
    `select ${SEAT_COLUMNS} from conversations where parent_id=$1 and kind='seat' order by created_at,id`,
    [groupId],
  );
  return all ? rows : rows.filter((seat) => !seat.options.removedAt);
}

/**
 * 一条消息是谁说的。names：AI 的 key → 名字，还在群里的人的用户 ID → 现在在群里叫什么。
 * 已经不在群里的人，用发这句时的名字。
 */
export const nameOf = (row: MessageRow, names: Map<string, string>) =>
  names.get(row.author_id) ??
  (row.author_kind === 'ai'
    ? row.author_id
    : typeof row.data.displayName === 'string'
      ? row.data.displayName
      : '成员');

/** 库里的一行消息 → 给网页的群消息 */
export const toMessage = (row: MessageRow, names: Map<string, string>): GroupMessage =>
  ({
    id: row.id,
    seq: Number(row.seq),
    authorId: row.author_id,
    displayName: nameOf(row, names),
    role: row.author_kind === 'user' ? 'user' : 'assistant',
    content: row.content,
    status: row.status,
    error: row.error,
    createdAt: row.created_at.toISOString(),
    // data 按 kind 存的就是对应的内容（写入时已经是契约里的形状）
    kind: row.kind,
    data: row.data,
  }) as GroupMessage;

/** 成员在群里叫什么：设了群昵称用群昵称，没设用账号的名字 */
export const MEMBER_NAME = 'coalesce(nickname,display_name)';
/** 成员的先后：群主在前，其余按进群的先后（$2 是群主的用户 ID） */
export const MEMBER_ORDER = '(user_id=$2) desc,joined_at,user_id';
