// 清空、重命名一个房间（群、两个好友的私聊、和 AI 的私聊）要读写的那几样：谁能做、清空时删哪些行。
// 清空是真删除（AGENTS.md B.14）：消息、群文件的记录、早先挂在它下面的会话都删掉；别的服务里的东西由
// service/room-edit.ts 先清掉。
import type pg from 'pg';
import { HttpError } from '@oasis/service-kit';
import type { Turn } from './schema.ts';
import { inTransaction } from './tx.ts';

export interface EditableRoom {
  id: string;
  kind: 'group' | 'direct' | 'dm';
  owner_id: string;
  turn: Turn | null;
}

const missing = () => new HttpError(404, 'room_not_found', '没有这段聊天，或你已不在里面');

export function createRoomEditRepo(pool: pg.Pool) {
  /**
   * 核对这个人能对它做这件事：和 AI 的私聊是它的主人；群要是群主；两个好友的私聊两个人都行
   * （friends：这件事好友的私聊能不能做）
   */
  async function claim(
    db: pg.Pool | pg.PoolClient,
    userId: string,
    id: string,
    what: string,
    friends: boolean,
  ): Promise<EditableRoom> {
    const row = (
      await db.query<EditableRoom>(
        "select id,kind,owner_id,turn from conversations where id=$1 and kind in ('group','direct','dm')",
        [id],
      )
    ).rows[0];
    if (!row || (row.kind === 'direct' && !friends)) throw missing();
    if (row.kind === 'dm') {
      if (row.owner_id !== userId) throw missing();
      return row;
    }
    const member = await db.query(
      'select 1 from group_members where conversation_id=$1 and user_id=$2 and left_at is null',
      [id, userId],
    );
    if (!member.rowCount) throw missing();
    if (row.kind === 'group' && row.owner_id !== userId)
      throw new HttpError(403, 'owner_required', `只有群主可以${what}`);
    return row;
  }

  return {
    /** 清空之前：核对这个人能清空它 */
    toClear: (userId: string, id: string) => claim(pool, userId, id, '清空群', true),

    /**
     * 正在做的一轮、排着的事从这段聊天上摘下来（群里是每个 AI 的）：跟进这一轮的那一头看到没有了就收手，不接着开
     * 下一轮。返回摘下来的那几轮（由调用方取消）和它们记在哪一行上
     */
    async detach(id: string): Promise<{ id: string; turn: Turn }[]> {
      const { rows } = await pool.query<{ id: string; turn: Turn | null }>(
        `with old as (select id, turn from conversations
                       where (id=$1 or (parent_id=$1 and kind='seat')) for update)
         update conversations c set turn=null, options=c.options - 'queue'
           from old where c.id=old.id returning old.id, old.turn`,
        [id],
      );
      return rows.flatMap((row) => (row.turn ? [{ id: row.id, turn: row.turn }] : []));
    },

    /** 挂在它下面的每一行（群里 AI 的名单；早先的席位会话、成员的家、云端任务）：它们在别的服务里的东西要一起清 */
    async children(id: string) {
      return (
        await pool.query<{ id: string }>('select id from conversations where parent_id=$1', [id])
      ).rows;
    },

    /**
     * 清空：消息、群文件的记录、早先挂在它下面的会话（云端任务、成员的家）都删掉，群里每个 AI 下一轮开新会话；
     * 群里的人和 AI、群的设置、金库不动。记下清到第几条，开着的网页据此把手上的消息去掉
     */
    wipe(id: string) {
      return inTransaction(pool, async (db) => {
        await db.query('select 1 from conversations where id=$1 for update', [id]);
        await db.query('delete from messages where conversation_id=$1', [id]);
        await db.query('delete from group_files where group_id=$1', [id]);
        await db.query("delete from conversations where parent_id=$1 and kind in ('task','home')", [
          id,
        ]);
        await db.query(
          `update conversations
              set turn=null, last_run_id=null,
                  options=(options - 'queue' - 'filesSeen') || jsonb_build_object(
                    'clearedSeq', next_message_seq,
                    'filesRev', nextval('group_files_rev'))
            where id=$1`,
          [id],
        );
        await db.query(
          `update conversations set turn=null, last_run_id=null, heard_seq=0,
                  options=options - 'queue' - 'partial'
            where parent_id=$1 and kind='seat'`,
          [id],
        );
      });
    },

    /**
     * 重命名：群是群主改群名；和 AI 的私聊是主人给这段私聊起标题（空的就是不要标题）。
     * 两个好友的私聊没有名字可改
     */
    rename(userId: string, id: string, title: string) {
      return inTransaction(pool, async (db) => {
        const room = await claim(db, userId, id, '改群名', false);
        if (room.kind === 'group') {
          if (!title) throw new HttpError(400, 'title_required', '群名不能是空的');
          await db.query('update conversations set title=$2 where id=$1', [id, title]);
        } else if (title) {
          await db.query(
            "update conversations set options=options || jsonb_build_object('customTitle', $2::text) where id=$1",
            [id, title],
          );
        } else {
          await db.query("update conversations set options=options - 'customTitle' where id=$1", [
            id,
          ]);
        }
      });
    },
  };
}
export type RoomEditRepo = ReturnType<typeof createRoomEditRepo>;
