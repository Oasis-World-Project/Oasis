// 群里的 AI（名单）和群这份会话听到什么：轮到一个 AI 时，群里有谁、群里人新说的话。
import type pg from 'pg';
import type { Dispatch, Mention } from '@oasis/contracts/conversation';
import {
  MEMBER_NAME,
  MEMBER_ORDER,
  MESSAGE_COLUMNS,
  nameOf,
  seatsOf,
  type GroupRow,
  type MessageRow,
} from './group-rows.ts';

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

export function createGroupSeats(pool: pg.Pool) {
  return {
    /** 群里的 AI（没被移出的），按进群先后 */
    list: (groupId: string) => seatsOf(pool, groupId),
    /** 群里的这个 AI（没被移出的）；不在群里返回 undefined */
    async seat(groupId: string, key: string) {
      return (await seatsOf(pool, groupId)).find((seat) => seat.model_key === key);
    },
    /**
     * 轮到一个 AI 时要交给它的：群里有谁，群这份会话还没听过的话（按先后，最多 limit 条，更早的只数个数）。
     * 只有人说的话：AI 说的话本来就在会话记录里；会话还没开始（没有会话记录）时连 AI 说过的也给。
     * include：这一条听过了也带上（排着的 AI 被叫的那句，插话时已经交给过前一个 AI）。
     */
    async hearing(groupId: string, limit: number, include?: number) {
      const group = (
        await pool.query<GroupRow & { last_run_id: string | null }>(
          "select * from conversations where id=$1 and kind='group'",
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
      // 只带文件、没写字的话也算
      const unheard = `conversation_id=$1 and (seq>$2 or seq=$3) and kind='text' and (content<>'' or data ? 'attachments' or data ? 'refs')${group.last_run_id ? " and author_kind='user'" : ''}`;
      const args = [group.id, group.heard_seq, include ?? -1];
      const rows = (
        await pool.query<MessageRow>(
          `select ${MESSAGE_COLUMNS} from messages where ${unheard} order by seq desc limit ${Math.trunc(limit)}`,
          args,
        )
      ).rows.reverse();
      const total = (
        await pool.query<{ n: number }>(
          `select count(*)::int n from messages where ${unheard}`,
          args,
        )
      ).rows[0]!.n;
      return {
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
        heard: rows.map((row) => {
          const revising = revisingOf(row.data);
          return {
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
        }),
        skipped: total - rows.length,
      };
    },
    /** 群这份会话听到了第几条（只往后挪） */
    async setHeard(groupId: string, seq: number) {
      await pool.query('update conversations set heard_seq=greatest(heard_seq,$2) where id=$1', [
        groupId,
        seq,
      ]);
    },
    /**
     * 排着等做的 AI（群里一次只有一轮）：有一轮在做时 @ 了别的 AI 的、一句话 @ 了几个 AI 的，记下是哪个 AI、
     * 第几条叫的它、谁叫的，这一轮做完按先后接着做。同一个 AI 只排一次。
     */
    async enqueue(groupId: string, items: { key: string; seq: number; by: string }[]) {
      if (!items.length) return;
      await pool.query(
        `update conversations c set options = c.options || jsonb_build_object('queue',
           coalesce(c.options->'queue','[]'::jsonb) || coalesce((
             select jsonb_agg(item) from jsonb_array_elements($2::jsonb) item
              where not exists (select 1 from jsonb_array_elements(coalesce(c.options->'queue','[]'::jsonb)) q
                                 where q->>'key' = item->>'key')),'[]'::jsonb))
         where id=$1`,
        [groupId, JSON.stringify(items)],
      );
    },
    /** 取出排在最前面的那个（没有返回 undefined） */
    async dequeue(groupId: string): Promise<{ key: string; seq: number; by: string } | undefined> {
      const row = (
        await pool.query<{ first: { key: string; seq: number; by: string } | null }>(
          `with old as (select options->'queue'->0 as first from conversations where id=$1 for update)
           update conversations c set options = c.options || jsonb_build_object('queue',
             coalesce((select jsonb_agg(q) from jsonb_array_elements(c.options->'queue') with ordinality t(q,n) where n>1),'[]'::jsonb))
           from old where c.id=$1 returning old.first`,
          [groupId],
        )
      ).rows[0];
      return row?.first ?? undefined;
    },
    /** 记下这一轮是哪个 AI 做的：打开群时按它的设定提前备好干活的地方 */
    async setLast(groupId: string, key: string) {
      await pool.query(
        "update conversations set options=options || jsonb_build_object('lastKey',$2::text) where id=$1",
        [groupId, key],
      );
    },
    /** 这个 AI 不在群里了：不再排着 */
    async unqueue(groupId: string, key: string) {
      await pool.query(
        `update conversations set options = options || jsonb_build_object('queue',
           coalesce((select jsonb_agg(q) from jsonb_array_elements(coalesce(options->'queue','[]'::jsonb)) q
                      where q->>'key' <> $2),'[]'::jsonb))
         where id=$1`,
        [groupId, key],
      );
    },
  };
}
export type GroupSeats = ReturnType<typeof createGroupSeats>;
