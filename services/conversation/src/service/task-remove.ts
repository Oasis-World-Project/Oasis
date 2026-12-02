// 删掉一个任务（用户 2026-12-03 定：画布里的成果、群里的任务都要能删）。工作台上的一条任务是两种东西之一：
// 一张任务卡（某一轮做的事），或分工单里没有自己那张卡的一项（没接的、没做成的、撤掉的）。两种都从这里删：
//   - 给一轮的 ID：任务卡，和它每一轮交的成果（canvas 里记在这个人名下的）真删除；分工单里是它的那一项记成
//     删掉了（不然卡没了那一项又会单独列出来）。卡已经不在了（群解散后留下的成果）也能删。
//   - 给「分工单消息 ID:第几项」：这一项记成删掉了；它有自己那一轮的话，那一轮照上一条删。
// 聊天记录（分工单那条消息也在）、工作目录里的文件留着。私聊里的自己删，群里的只有群主，还在做、还没开工的不能删。
// 可以重复调用。
import type { AssignCard, TaskCard } from '@oasis/contracts/conversation';
import { HttpError, type ServiceClient } from '@oasis/service-kit';
import type { ConversationRepo } from '../repo/conversation-repo.ts';
import type { GroupFilesRepo } from '../repo/group-files-repo.ts';

const notOwner = () => new HttpError(403, 'task_delete_not_allowed', '只有群主可以删任务');
const running = () => new HttpError(409, 'task_running', '它还在做这个任务，先停下再删');

export function createTaskRemove(deps: {
  store: Pick<
    ConversationRepo,
    'taskCardOfRun' | 'deleteMessage' | 'activeTurns' | 'assignOf' | 'hideAssignItems'
  >;
  groupFiles: Pick<GroupFilesRepo, 'forgetTask'>;
  canvas: ServiceClient;
  /** 群里有变化时叫醒在看的人 */
  changed?: (conversationId: string) => void;
}) {
  const { store } = deps;

  async function removeRun(userId: string, runId: string, requestId: string) {
    const found = await store.taskCardOfRun(runId);
    if (found && found.conversation.ownerId !== userId) throw notOwner();
    const data = found?.card.data as TaskCard | undefined;
    const runs = data ? [...new Set([data.runId, ...(data.runs ?? [])])] : [runId];
    // 还在做的：卡上写着在做，或者（还没出卡）哪段对话正在进行的就是这一轮
    const live = (await store.activeTurns()).some((item) => runs.includes(item.turn!.runId));
    if (data?.status === 'running' || live) throw running();
    // 先删 canvas 里的再删这边的：中途失败重来一遍就行
    for (const run of runs)
      await deps.canvas.json('POST', `/internal/runs/${run}/purge`, {
        body: { ownerId: userId },
        requestId,
      });
    if (!found || !data) return;
    const { conversation } = found;
    if (conversation.kind === 'group') {
      await deps.groupFiles.forgetTask(
        conversation.id,
        runs,
        data.files.map((file) => file.artifactId),
      );
      await store.hideAssignItems(conversation.id, { runs });
    }
    await store.deleteMessage(found.card.id);
    deps.changed?.(conversation.id);
  }

  /** taskId：一轮的 ID，或「分工单消息 ID:第几项」 */
  return async function removeTask(userId: string, taskId: string, requestId: string) {
    const [head = '', itemId] = taskId.split(':');
    if (itemId === undefined) return removeRun(userId, head, requestId);
    const found = await store.assignOf(head);
    if (!found) return;
    if (found.conversation.ownerId !== userId) throw notOwner();
    const item = (found.sheet.data as AssignCard).items.find((entry) => entry.id === itemId);
    if (!item) return;
    if (item.status === 'running') throw running();
    if (item.status === 'waiting')
      throw new HttpError(409, 'task_waiting', '这一项还没开工：在分工单里撤掉它');
    if (item.runId) await removeRun(userId, item.runId, requestId);
    await store.hideAssignItems(found.conversation.id, { messageId: head, itemId });
    deps.changed?.(found.conversation.id);
  };
}
export type TaskRemove = ReturnType<typeof createTaskRemove>;
