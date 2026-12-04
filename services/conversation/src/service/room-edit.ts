// 清空、重命名一个房间（群、两个好友的私聊、和 AI 的私聊），用户 2026-12-04 定。
// 清空（真删除）：聊天记录、AI 的记忆（会话记录和工作目录，群里是每个 AI 的）、工具结果、消息带的文件都删掉，
// 下一轮开新会话；
// 之前做好的成果留在画布里。群只有群主能清空（所有人看到的记录一起没了），好友的私聊两个人都能清空。
import { setTimeout as sleep } from 'node:timers/promises';
import { HttpError } from '@oasis/service-kit';
import { withMessageLock, type ConversationRepo } from '../repo/conversation-repo.ts';
import type { RoomEditRepo } from '../repo/room-edit-repo.ts';
import type { GroupFiles } from './group-files.ts';
import type { Purge } from './purge.ts';

/** 等跟进这一轮的那一头收手，最多等这么久 */
const QUIET_WAIT_MS = 30_000;

export function createRoomEdit(deps: {
  repo: RoomEditRepo;
  store: ConversationRepo;
  purge: Purge;
  files: Pick<GroupFiles, 'purge'>;
  /** 这个房间的消息变了：叫醒开着的推送 */
  changed: (roomId: string) => void;
}) {
  const { repo, purge } = deps;

  /** 等到没有谁还在跟进这一轮（跟进的那一头一直拿着 follow 锁）：之后不会再有它写进来的消息 */
  async function quiet(store: ConversationRepo, id: string) {
    for (const started = Date.now(); ; await sleep(200)) {
      try {
        await store.withLock('follow', id, async () => undefined);
        return;
      } catch (err) {
        if (!(err instanceof HttpError && err.code === 'conversation_busy')) throw err;
        if (Date.now() - started > QUIET_WAIT_MS)
          throw new HttpError(409, 'turn_active', '这一轮还在收尾，请稍后再清空');
      }
    }
  }

  return {
    async clear(userId: string, id: string, requestId: string) {
      const room = await repo.toClear(userId, id);
      await withMessageLock(deps.store, id, async (locked) => {
        // 先把正在做的几轮摘下来再取消：跟进它们的那一头看到没有了就收手，不写结局、不接着开下一轮
        const detached = await repo.detach(id);
        for (const { turn } of detached) await purge.cancelTurn({ turn });
        await quiet(locked, id);
        for (const { id: session } of detached) if (session !== id) await quiet(locked, session);
        for (const child of await repo.children(id))
          await purge.remote(child.id, room.owner_id, requestId, true);
        await purge.remote(id, room.owner_id, requestId, true);
        // 先删文件再删消息：删文件失败时消息还在，再点一次清空即可（都可以重复做）
        await deps.files.purge(id, requestId);
        await repo.wipe(id);
      });
      deps.changed(id);
    },

    async rename(userId: string, id: string, title: string) {
      await repo.rename(userId, id, title);
      deps.changed(id);
    },
  };
}
export type RoomEdit = ReturnType<typeof createRoomEdit>;
