// 群里的 AI（名单）和每个 AI 听到什么。群里每个 AI 一份自己的会话（用户 2026-12-05 定）：名单上它那一行就是它的
// 会话，记着它听到群里第几条、它正在做的一轮、排在它手上那件后面的事。叫到它、或有话插进它正在做的一轮时，把它上次
// 听到之后群里发生的交给它（group-hearing.ts 写成一段话）。
import type pg from 'pg';
import type { AssignCard, Dispatch, Mention, MessagePart } from '@oasis/contracts/conversation';
import {
  MEMBER_NAME,
  MEMBER_ORDER,
  MESSAGE_COLUMNS,
  nameOf,
  seatsOf,
  type MessageRow,
  type Queued,
} from './group-rows.ts';

/** 群里的一句话里 AI 听的那部分 */
export interface Heard {
  /** 这条消息的 ID */
  id: string;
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
  /** 这句是派送出去的（一个任务） */
  dispatch?: Dispatch;
  /** 这句是在哪个任务箱里说的 */
  box?: string;
  /** 没点名时由谁出来负责：@ 了全体、派送时没点名的是挑中的那个 AI；任务箱里说的是最近做这个任务的那个 AI */
  lead?: string;
  /** 这句话要改的成果（任务卡上的「编辑」） */
  revising?: string[];
  /** 别的 AI 的一段：做的步骤（按先后）、交了的文件、这一段还在不在写、出没出错、算在哪个任务上 */
  work?: {
    steps: { label: string; status: 'running' | 'done' | 'failed'; detail?: string }[];
    delivered: string[];
    streaming: boolean;
    failed: boolean;
    task?: { title: string; status: 'running' | 'done' | 'stopped' | 'failed' };
  };
  /** 一个 AI 发的分工单 */
  assign?: AssignCard;
}

/** 一句话带的文件、引用的群文件叫什么 */
const fileNames = (data: Record<string, unknown>): string[] =>
  [data.attachments, data.refs].flatMap((list) =>
    Array.isArray(list)
      ? list.flatMap((item: { name?: unknown }) =>
          typeof item.name === 'string' ? [item.name] : [],
        )
      : [],
  );
/** 一句话要改的成果（任务卡上的「编辑」）的 ID */
const revisingOf = (data: Record<string, unknown>): string[] =>
  Array.isArray(data.artifacts)
    ? data.artifacts.flatMap((item: { id?: unknown }) =>
        typeof item.id === 'string' ? [item.id] : [],
      )
    : [];

/** 交给 AI 听的消息：人说的话（只带文件的也算）、AI 的一段（只做了步骤的也算）、分工单 */
const AUDIBLE = `((m.kind='text' and (m.content<>'' or m.data ? 'attachments' or m.data ? 'refs' or (m.author_kind='ai' and m.data ? 'parts'))) or m.kind='assign')`;
/** AI 的一段算在哪个任务上：它在的任务箱，或记着这一轮的任务卡 */
const TASK_OF = `(select jsonb_build_object('title', coalesce(t.data->>'title', t.content), 'status', t.data->>'status')
    from messages t where t.conversation_id=m.conversation_id and t.kind='task' and m.author_kind='ai'
     and (t.id::text = m.data->>'box' or t.data->>'runId' = m.data->>'runId'
          or coalesce(t.data->'runs','[]'::jsonb) ? (m.data->>'runId')) limit 1) as task`;
const COLUMNS = MESSAGE_COLUMNS.split(',')
  .map((column) => `m.${column}`)
  .join(',');

type HeardRow = MessageRow & {
  task: { title: string; status: NonNullable<NonNullable<Heard['work']>['task']>['status'] } | null;
};

/** 库里的一条消息 → AI 听的样子 */
function heardOf(row: HeardRow, names: Map<string, string>): Heard {
  const revising = revisingOf(row.data);
  const base: Heard = {
    id: row.id,
    seq: Number(row.seq),
    authorKind: row.author_kind,
    authorId: row.author_id,
    name: nameOf(row, names),
    content: row.content,
    createdAt: row.created_at,
    mentions: (Array.isArray(row.data.mentions) ? row.data.mentions : []) as Mention[],
    files: fileNames(row.data),
    ...(row.data.dispatch === 'local' || row.data.dispatch === 'cloud'
      ? { dispatch: row.data.dispatch as Dispatch }
      : {}),
    ...(typeof row.data.box === 'string' ? { box: row.data.box } : {}),
    ...(typeof row.data.lead === 'string' ? { lead: row.data.lead } : {}),
    ...(revising.length ? { revising } : {}),
  };
  if (row.kind === 'assign') return { ...base, assign: row.data as unknown as AssignCard };
  if (row.author_kind !== 'ai') return base;
  const parts = (Array.isArray(row.data.parts) ? row.data.parts : []) as MessagePart[];
  const steps = parts.flatMap((part) => (part.type === 'step' ? [part] : []));
  const saved = steps.flatMap((step) =>
    step.status === 'done' ? (step.files ?? []).filter((path) => path.startsWith('out/')) : [],
  );
  const listed = Array.isArray(row.data.files)
    ? row.data.files.flatMap((file: { path?: unknown }) =>
        typeof file.path === 'string' ? [`out/${file.path}`] : [],
      )
    : [];
  return {
    ...base,
    work: {
      steps: steps.map((step) => ({
        label: step.label,
        status: step.status,
        ...(step.detail ? { detail: step.detail } : {}),
      })),
      delivered: [...new Set([...saved, ...listed])],
      streaming: row.status === 'streaming',
      failed: row.status === 'failed',
      ...(row.task ? { task: row.task } : {}),
    },
  };
}

export function createGroupSeats(pool: pg.Pool) {
  /** 群里有谁：群名、群主、成员、AI（没被移出的），和人、AI 的名字（退群的人、被移出的 AI 也算） */
  async function rosterOf(groupId: string) {
    const group = (
      await pool.query<{ id: string; title: string; owner_id: string }>(
        "select id,title,owner_id from conversations where id=$1 and kind='group'",
        [groupId],
      )
    ).rows[0];
    if (!group) return undefined;
    const members = (
      await pool.query<{ userId: string; displayName: string }>(
        `select user_id as "userId",${MEMBER_NAME} as "displayName" from group_members where conversation_id=$1 and left_at is null order by ${MEMBER_ORDER}`,
        [group.id, group.owner_id],
      )
    ).rows;
    const allSeats = await seatsOf(pool, group.id, true);
    const names = new Map([
      ...allSeats.map((item) => [item.model_key, item.title] as const),
      ...members.map((member) => [member.userId, member.displayName] as const),
    ]);
    return {
      names,
      roster: {
        title: group.title,
        ownerId: group.owner_id,
        members,
        ais: allSeats
          .filter((item) => !item.options.removedAt)
          .map((item) => ({
            key: item.model_key,
            name: item.title,
            role: item.options.role ?? '',
          })),
      },
    };
  }

  return {
    /** 群里的 AI（没被移出的），按进群先后 */
    list: (groupId: string) => seatsOf(pool, groupId),
    /** 群里的这个 AI（没被移出的）；不在群里返回 undefined */
    async seat(groupId: string, key: string) {
      return (await seatsOf(pool, groupId)).find((seat) => seat.model_key === key);
    },

    /**
     * 交给 seatId 这个 AI 的：群里有谁，它上次听到之后群里发生的（按先后，最多 limit 条，更早的只数个数）。
     * 它自己说的、做的不给（在它的会话记录里）；它的会话还没开始时连它自己之前说的也给。上次听到时还在做的
     * 别的 AI 的那几段，做完了再给一次。include：这一条听过了也带上（排在它后面的那件，当时已经插话给过它）。
     * upTo：听到了第几条；partial：这次给的里面还在做的几段（做完再给）。
     */
    async hearing(groupId: string, seatId: string, limit: number, include?: number) {
      const seat = (
        await pool.query<{
          model_key: string;
          heard_seq: string;
          fresh: boolean;
          options: { partial?: string[] };
        }>(
          "select model_key,heard_seq,(last_run_id is null and turn is null) as fresh,options from conversations where id=$1 and parent_id=$2 and kind='seat'",
          [seatId, groupId],
        )
      ).rows[0];
      const who = seat && (await rosterOf(groupId));
      if (!seat || !who) return undefined;
      const mine = seat.fresh ? '' : " and not (m.author_kind='ai' and m.author_id=$4)";
      const unheard = `m.conversation_id=$1 and (m.seq>$2 or m.seq=$3) and ${AUDIBLE}${mine}`;
      const args = [
        groupId,
        seat.heard_seq,
        include ?? -1,
        ...(seat.fresh ? [] : [seat.model_key]),
      ];
      const rows = (
        await pool.query<HeardRow>(
          `select ${COLUMNS},${TASK_OF} from messages m where ${unheard} order by m.seq desc limit ${Math.trunc(limit)}`,
          args,
        )
      ).rows.reverse();
      const total = (
        await pool.query<{ n: number }>(
          `select count(*)::int n from messages m where ${unheard}`,
          args,
        )
      ).rows[0]!.n;
      // 上次还在做、现在做完了的别的 AI 的那几段：再给一次；还在做的接着等
      const earlier = (
        await pool.query<HeardRow>(
          `select ${COLUMNS},${TASK_OF} from messages m where m.conversation_id=$1 and m.id = any($2::uuid[]) order by m.seq`,
          [groupId, seat.options.partial ?? []],
        )
      ).rows.filter((row) => !rows.some((other) => other.id === row.id));
      const settled = earlier.filter((row) => row.status !== 'streaming');
      const heard = [...settled, ...rows].map((row) => heardOf(row, who.names));
      return {
        roster: who.roster,
        heard,
        skipped: total - rows.length,
        upTo: rows.reduce((max, row) => Math.max(max, Number(row.seq)), Number(seat.heard_seq)),
        partial: [
          ...earlier.filter((row) => row.status === 'streaming'),
          ...rows.filter((row) => row.author_kind === 'ai' && row.status === 'streaming'),
        ].map((row) => row.id),
      };
    },

    /** 群里第 seq 条话（人说的）听起来是什么样：一句话进群时据此决定交给谁；不在了返回 undefined */
    async message(groupId: string, seq: number): Promise<Heard | undefined> {
      const who = await rosterOf(groupId);
      const row = (
        await pool.query<HeardRow>(
          `select ${COLUMNS}, null as task from messages m where m.conversation_id=$1 and m.seq=$2 and m.kind='text'`,
          [groupId, seq],
        )
      ).rows[0];
      return row && who ? heardOf(row, who.names) : undefined;
    },

    /** 这个 AI 听到了群里第几条（只往后挪），和听到时还在做、做完要再给它的那几段 */
    async setHeard(seatId: string, seq: number, partial: string[]) {
      await pool.query(
        "update conversations set heard_seq=greatest(heard_seq,$2), options=options || jsonb_build_object('partial',$3::jsonb) where id=$1",
        [seatId, seq, JSON.stringify(partial)],
      );
    },

    /**
     * 排在这个 AI 手上那件后面（它正忙时派给它的新任务、让它改成果、另一个任务箱里的事，或送不进它这一轮的话）：
     * 记下第几条、谁说的，它做完按先后接着做。同一条只排一次。
     */
    async enqueue(seatId: string, item: Queued) {
      await pool.query(
        `update conversations c set options = c.options || jsonb_build_object('queue',
           coalesce(c.options->'queue','[]'::jsonb) || $2::jsonb)
         where id=$1 and not exists (
           select 1 from jsonb_array_elements(coalesce(c.options->'queue','[]'::jsonb)) q where (q->>'seq')::bigint = $3)`,
        [seatId, JSON.stringify([item]), item.seq],
      );
    },
    /** 取出排在它后面最前面的那件（没有返回 undefined） */
    async dequeue(seatId: string): Promise<Queued | undefined> {
      const row = (
        await pool.query<{ first: Queued | null }>(
          `with old as (select options->'queue'->0 as first from conversations where id=$1 for update)
           update conversations c set options = c.options || jsonb_build_object('queue',
             coalesce((select jsonb_agg(q) from jsonb_array_elements(c.options->'queue') with ordinality t(q,n) where n>1),'[]'::jsonb))
           from old where c.id=$1 returning old.first`,
          [seatId],
        )
      ).rows[0];
      return row?.first ?? undefined;
    },
    /** 这个 AI 不在群里了：排在它后面的都不做了 */
    async unqueue(seatId: string) {
      await pool.query("update conversations set options=options - 'queue' where id=$1", [seatId]);
    },
    /** 记下最近开工的是哪个 AI：打开群时按它的设定提前备好干活的地方 */
    async setLast(groupId: string, key: string) {
      await pool.query(
        "update conversations set options=options || jsonb_build_object('lastKey',$2::text) where id=$1",
        [groupId, key],
      );
    },
  };
}
export type GroupSeats = ReturnType<typeof createGroupSeats>;
