// 群在哪干活（用户 2026-12-01 定）：建群的人定——他电脑上给这个群选的文件夹，或云端；群里所有人叫 AI 都在
// 这里做，那台电脑不在线时 AI 不干活。只有群主能改（还有动手前问不问）。正在做的一轮在等人点的确认卡也是群主点：
// 在他的电脑上做的事由他决定。
import { isDeepStrictEqual } from 'node:util';
import type { SetupBody } from '@oasis/contracts/conversation';
import { defaultPermissions } from '@oasis/contracts/harness';
import type { ConfirmDecision } from '@oasis/contracts/model-gateway';
import { HttpError, type Logger } from '@oasis/service-kit';
import { withMessageLock, type ConversationRepo } from '../repo/conversation-repo.ts';
import type { GroupRepo } from '../repo/group-repo.ts';
import type { Confirmations } from './confirmations.ts';

/** 只核对是不是群成员时用的游标：不取消息 */
const NO_MESSAGES = { after: Number.MAX_SAFE_INTEGER };

export function createGroupPlace(deps: {
  repo: GroupRepo;
  store: ConversationRepo;
  confirmations: Confirmations;
  logger: Logger;
}) {
  const { repo, store } = deps;
  /** 群主才能改：不是群、不是成员 404，不是群主 403 */
  async function owned(userId: string, id: string) {
    const group = await repo.get(userId, id, NO_MESSAGES);
    if (group.kind !== 'group')
      throw new HttpError(404, 'group_not_found', '没有这个群，或你已不在群里');
    if (group.ownerId !== userId)
      throw new HttpError(403, 'owner_required', '只有群主可以改群在哪干活');
    return group;
  }

  return {
    /**
     * 改群在哪干活、动手前问不问，下一轮起生效。在他电脑上的文件夹记着是他的电脑（谁叫 AI 都在那台电脑上做）。
     * 换了地方 AI 的会话记录在原来那边接不上：下一轮从头开始（聊天记录还在）；有一轮在做时不能换地方。
     */
    async setHome(userId: string, id: string, body: SetupBody) {
      await owned(userId, id);
      const workplace =
        body.workplace.kind === 'device' ? { ...body.workplace, userId } : body.workplace;
      await withMessageLock(store, id, async (locked) => {
        const group = await locked.find(id);
        if (!group) return;
        const moved = !isDeepStrictEqual(group.workplace ?? { kind: 'cloud' }, workplace);
        if (moved && group.turn)
          throw new HttpError(409, 'turn_active', 'AI 还在做，先停下再换群干活的地方');
        await locked.saveSetup(id, { workplace, permissions: body.permissions });
        if (moved && group.lastRunId) await locked.resumeFrom(id, null);
      });
      deps.logger.info({ groupId: id, workplace: workplace.kind }, '改了群在哪干活');
    },

    /** 点确认卡：群主点。「以后都允许」记进群的权限，下一轮起不再问 */
    async confirm(input: {
      userId: string;
      groupId: string;
      confirmationId: string;
      decision: ConfirmDecision;
      requestId: string;
    }) {
      await owned(input.userId, input.groupId);
      const group = await store.find(input.groupId);
      if (!group?.turn) throw new HttpError(409, 'turn_not_active', '这一轮已经结束，不用再确认了');
      return deps.confirmations.decide(group, input, async (locked, kind) => {
        const latest = await locked.find(input.groupId);
        if (!latest) return;
        const workplace = latest.workplace ?? { kind: 'cloud' as const };
        const permissions = latest.permissions ?? defaultPermissions(workplace);
        await locked.saveSetup(input.groupId, {
          workplace,
          permissions: {
            ...permissions,
            always: [...new Set([...(permissions.always ?? []), kind])],
          },
        });
      });
    },
  };
}
export type GroupPlace = ReturnType<typeof createGroupPlace>;
