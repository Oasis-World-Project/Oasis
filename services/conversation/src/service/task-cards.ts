// 任务卡和成果：这一轮交了成果、用了生图视频这类工具、动手做了（写了文件、列了待办），或在用户电脑上改了
// 项目里的文件，就是一个任务，出任务卡（任务名、状态、花费、成果）；只聊天、只看了看的不是（用户 2026-12-02
// 定）。做好的文件一个个登记进画布（做好一个进一个），写到任务卡上；结束时按产出清单再登记一遍。用户电脑上
// 项目里改了的文件：能直接看的也进画布，全部列在卡上。一轮算在哪个任务上见 task-identity.ts。
import { isDeepStrictEqual } from 'node:util';
import { ArtifactBody, type RegisterRunArtifactsBody } from '@oasis/contracts/canvas';
import { OASIS_HEADERS } from '@oasis/contracts/common';
import type { TaskCard, TaskFile } from '@oasis/contracts/conversation';
import type { RunBody } from '@oasis/contracts/harness';
import { GENERATION_TOOLS, RunActivity } from '@oasis/contracts/model-gateway';
import type { Logger, ServiceClient } from '@oasis/service-kit';
import { z } from 'zod';
import {
  accountOf,
  inGroup,
  roomOf,
  type Conversation,
  type ConversationRepo,
} from '../repo/conversation-repo.ts';
import type { Turn } from '../repo/schema.ts';
import { attachTo, claimTask, followTask } from './task-identity.ts';
import { deliverOf, mainOf } from './turn-parts.ts';

const RegisteredArtifacts = z.object({ artifacts: z.array(ArtifactBody) });
/** 用户电脑上项目里改了的文件里，能直接看的（文档、表格、图片、音视频、3D）：进画布；代码这类只列在卡上 */
const VIEWABLE =
  /\.(pdf|docx?|pptx?|xlsx?|png|jpe?g|gif|webp|svg|mp3|wav|m4a|ogg|flac|mp4|mov|webm|glb|gltf)$/i;
/** 一轮最多把多少个项目里的文件登记进画布 */
const VIEWABLE_MAX = 50;
/** 做东西的工具用过没有（生图、视频这类） */
const generated = (spend: Pick<RunActivity, 'tools'>) =>
  spend.tools.some((tool) => GENERATION_TOOLS.includes(tool));

export function createTaskCards(deps: {
  canvas: ServiceClient;
  modelGateway: ServiceClient;
  logger: Logger;
}) {
  const { logger } = deps;

  /** 这一轮在 model-gateway 那边的情况：花费、用过的工具、在等用户点的确认卡 */
  const activityOf = (account: string, runId: string) =>
    deps.modelGateway.json('GET', `/internal/v1/runs/${runId}`, {
      headers: { [OASIS_HEADERS.payerId]: account },
      schema: RunActivity,
    });

  /**
   * 要改的成果是哪个任务交的：找到了，这一轮就算在那个任务上（那张卡回到进行中，做完原地换新），
   * 返回要记在这一轮上的东西；没找到（成果不是任务交的）就是一轮新的。
   */
  async function revised(
    store: ConversationRepo,
    conversation: Conversation,
    artifactIds: string[],
  ): Promise<Pick<Turn, 'cardId' | 'revises'> | undefined> {
    const card = await store.findTaskCard(roomOf(conversation), artifactIds);
    // 群里只认这个 AI 自己交的任务
    if (!card || (inGroup(conversation) && card.authorId !== conversation.modelKey))
      return undefined;
    if ((card.data as TaskCard).status === 'running') return undefined;
    return attachTo(card, 'revise');
  }

  /** 任务卡：有就更新，没有就建。改一个任务的那一轮：接在那个任务原来的名字、成果和花费上 */
  async function save(
    store: ConversationRepo,
    conversation: Conversation,
    turn: Turn,
    card: TaskCard,
  ) {
    const content = card.status === 'running' ? '任务进行中' : '任务结束';
    const before = turn.revises;
    // 群里的卡记着是群这份会话做的（成果在画布里记在它名下）；私聊自己做的不记
    const made = { ...card, ...(inGroup(conversation) ? { seat: conversation.id } : {}) };
    const changed = [...new Set([...(before?.changed ?? []), ...(card.changed ?? [])])];
    const data: TaskCard = before
      ? {
          ...made,
          ...(before.title ? { title: before.title } : {}),
          runs: [...before.runs, card.runId],
          ...(before.revision ? { revision: before.revision } : {}),
          spentMicro: before.spentMicro + card.spentMicro,
          ...(changed.length ? { changed: changed.slice(-200) } : {}),
          // 改过的成果在画布里是原地换新、编号不变：原来的顺序留着，新交的排在后面
          // 这一轮没再写明主成果：还是原来那个
          ...(!card.main && before.main ? { main: before.main } : {}),
          files: [
            ...before.files.map(
              (old) => card.files.find((file) => file.artifactId === old.artifactId) ?? old,
            ),
            ...card.files.filter(
              (file) => !before.files.some((old) => old.artifactId === file.artifactId),
            ),
          ],
        }
      : made;
    // 主成果排在最前面：任务卡、任务窗、画布里都照这个顺序
    data.files = [
      ...data.files.filter((file) => file.path === data.main),
      ...data.files.filter((file) => file.path !== data.main),
    ];
    if (turn.cardId && (await store.updateMessage(turn.cardId, { content, data }))) return;
    const created = await store.insertMessage({
      conversationId: roomOf(conversation),
      authorKind: 'ai',
      authorId: conversation.modelKey ?? 'unknown',
      content,
      status: 'complete',
      kind: 'task',
      data,
    });
    await store.updateTurn(conversation.id, turn.runId, { cardId: created.id });
    turn.cardId = created.id;
  }

  /** 这一轮 out/ 里的文件登记进画布（任务名给电脑上的文件夹起名），返回这一轮的全部成果 */
  async function register(
    conversation: Conversation,
    turn: Turn,
    run: Pick<RunBody, 'id' | 'sessionId' | 'model'>,
    outputs: RegisterRunArtifactsBody['outputs'],
  ): Promise<TaskFile[]> {
    const { artifacts } = await deps.canvas.json('POST', '/internal/artifacts/runs', {
      body: {
        ownerId: conversation.ownerId,
        conversationId: conversation.id,
        sessionId: run.sessionId,
        runId: run.id,
        task: turn.title ?? conversation.title,
        models: [run.model],
        outputs,
      },
      schema: RegisteredArtifacts,
    });
    return artifacts.map((a) => ({
      artifactId: a.id,
      name: a.name,
      path: a.path,
      size: a.size,
      category: a.category,
    }));
  }

  /**
   * 做好了的文件登记进画布：一个读不到（挪走了、删掉了）不挡别的，登记不上的不再试（结束时按产出清单
   * 再登记一遍）。登记过的从这一轮里划掉；返回这一轮的全部成果
   */
  async function deliver(
    store: ConversationRepo,
    conversation: Conversation,
    turn: Turn,
    run: RunBody,
  ): Promise<TaskFile[]> {
    const paths = turn.delivering ?? [];
    let files = turn.files ?? [];
    if (!paths.length) return files;
    const outputs = paths.map((path) => ({ path: path.slice('out/'.length) }));
    try {
      files = await register(conversation, turn, run, outputs);
    } catch {
      for (const output of outputs) {
        try {
          files = await register(conversation, turn, run, [output]);
        } catch (err) {
          logger.warn(
            { err, runId: turn.runId, path: output.path },
            '做好的文件没能登记进画布，结束时再登记',
          );
        }
      }
    }
    await store.withLock('message', conversation.id, async (locked) => {
      const latest = (await locked.find(conversation.id))?.turn;
      if (latest?.runId !== turn.runId) return;
      await locked.updateTurn(conversation.id, turn.runId, {
        delivering: (latest.delivering ?? []).filter((path) => !paths.includes(path)),
        files,
      });
    });
    return files;
  }

  /**
   * 进行中看一眼：在等用户点的确认卡放进这一轮（网页上出卡片）；做好的文件登记进画布；这一轮是任务了（交了
   * 文件、用了做东西的工具、动手做了）就出任务卡（开这一轮时上一个任务没做完的，接着算在它上面），花费和
   * 成果跟着更新
   */
  async function live(
    store: ConversationRepo,
    conversation: Conversation,
    turn: Turn,
    run: RunBody,
  ) {
    const spend = await activityOf(accountOf(conversation), turn.runId);
    if (!isDeepStrictEqual(spend.confirmations, turn.confirmations ?? []))
      await store.updateTurn(conversation.id, turn.runId, { confirmations: spend.confirmations });
    const files = await deliver(store, conversation, turn, run);
    if (!turn.cardId && !files.length && !generated(spend) && !turn.worked) return;
    await followTask(store, conversation, turn);
    await save(store, conversation, turn, {
      runId: turn.runId,
      ...(turn.title ? { title: turn.title } : {}),
      ...(spend.confirmations.length ? { asking: true } : {}),
      status: 'running',
      startedAt: turn.startedAt,
      finishedAt: null,
      spentMicro: spend.spentMicro,
      files,
    });
  }

  /** 一轮结束时要登记进画布的：out/ 里的产出，和用户电脑上项目里改了的、能直接看的文件 */
  const outputsOf = (run: RunBody): RegisterRunArtifactsBody['outputs'] => [
    ...run.outputs,
    ...run.changes
      .filter((file) => VIEWABLE.test(file.path))
      .slice(0, VIEWABLE_MAX)
      .map((file) => ({ path: file.path, size: file.size, root: 'project' as const })),
  ];

  /**
   * 一轮结束：是任务的（有卡、交了文件、用了做东西的工具、动手做了、在用户电脑上改了文件）写上结局和全部成果；
   * 开这一轮时上一个任务没做完的接着算在它上面；AI 在 oasis-deliver 里写明了是哪个任务的按它的
   */
  async function close(
    store: ConversationRepo,
    conversation: Conversation,
    turn: Turn,
    end: {
      run: RunBody | undefined;
      status: RunBody['status'];
      said: string;
      files: TaskFile[];
      spend: Pick<RunActivity, 'spentMicro' | 'tools'>;
    },
  ) {
    const { run, status, said, files, spend } = end;
    const changed = (run?.changes ?? []).map((file) => file.path).slice(0, 200);
    if (!turn.cardId && !files.length && !generated(spend) && !turn.worked && !changed.length)
      return;
    await followTask(store, conversation, turn);
    const { task } = deliverOf(said);
    if (task) await claimTask(store, conversation, turn, task);
    const main = mainOf(said, files);
    await save(store, conversation, turn, {
      runId: turn.runId,
      ...(turn.title ? { title: turn.title } : {}),
      status: status === 'succeeded' ? 'done' : status === 'failed' ? 'failed' : 'stopped',
      startedAt: turn.startedAt,
      finishedAt: run?.finishedAt ?? new Date().toISOString(),
      spentMicro: spend.spentMicro,
      files,
      // 主成果：AI 收尾时自己写明的那个文件
      ...(main ? { main } : {}),
      ...(changed.length ? { changed } : {}),
    });
  }

  return { activityOf, revised, save, register, live, outputsOf, close };
}
