// 任务卡和成果。是不是任务由用户定（用户 2026-12-04）：派送出去的那一轮一开始就有任务卡（任务名、状态、
// 花费、成果；聊天里画成任务箱），没派送的轮不出卡。做好的文件一个个登记进画布（做好一个进一个），是任务的
// 写到任务卡上；结束时按产出清单再登记一遍。用户电脑上项目里改了的文件：能直接看的也进画布，全部列在卡上。
// 一轮算在哪个任务上见 task-identity.ts。
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { ArtifactBody, type RegisterRunArtifactsBody } from '@oasis/contracts/canvas';
import { OASIS_HEADERS } from '@oasis/contracts/common';
import type { Dispatch, TaskCard, TaskFile } from '@oasis/contracts/conversation';
import type { RunBody } from '@oasis/contracts/harness';
import { RunActivity } from '@oasis/contracts/model-gateway';
import { HttpError, type Logger, type ServiceClient } from '@oasis/service-kit';
import { z } from 'zod';
import {
  accountOf,
  inGroup,
  roomOf,
  type Conversation,
  type ConversationRepo,
} from '../repo/conversation-repo.ts';
import type { Turn } from '../repo/schema.ts';
import { attachTo, claimTask } from './task-identity.ts';
import { deliverOf, mainOf } from './turn-parts.ts';

const RegisteredArtifacts = z.object({ artifacts: z.array(ArtifactBody) });
/** 用户电脑上项目里改了的文件里，能直接看的（文档、表格、图片、音视频、3D）：进画布；代码这类只列在卡上 */
const VIEWABLE =
  /\.(pdf|docx?|pptx?|xlsx?|png|jpe?g|gif|webp|svg|mp3|wav|m4a|ogg|flac|mp4|mov|webm|glb|gltf)$/i;
/** 一轮最多把多少个项目里的文件登记进画布 */
const VIEWABLE_MAX = 50;
/** 这一轮结束时 AI 问了用户、给了任务单：等用户答，任务还没完 */
const OPEN_BLOCK = /```oasis-(questions|plan)\b/;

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
   * 要改的成果是哪个任务交的：找到了，这一轮就算在那个任务上（那张卡到修改中，做完原地换新），
   * 返回要记在这一轮上的东西；没找到（成果不是任务交的）就是普通的一轮。
   */
  async function revised(
    store: ConversationRepo,
    conversation: Conversation,
    artifactIds: string[],
  ): Promise<Pick<Turn, 'cardId' | 'revises'> | undefined> {
    const card = await store.findTaskCard(roomOf(conversation), artifactIds);
    if (!card || (card.data as TaskCard).status === 'running') return undefined;
    return attachTo(card, 'revise');
  }

  /**
   * 这一轮接着做一个已有的任务：用户在它的箱子里说的（box 是任务卡那条消息），或群里同一次派送叫的另一个
   * AI（from 是派送的那句话）。别的 AI 正在做着也接上（几个 AI 可以同时做一个任务）；任务不在了就不接
   */
  async function joined(
    store: ConversationRepo,
    conversation: Conversation,
    where: { box?: string; from?: string },
  ): Promise<Pick<Turn, 'cardId' | 'revises'> | undefined> {
    const card = where.box
      ? await store.findMessage(roomOf(conversation), where.box)
      : where.from
        ? await store.findDispatchCard(roomOf(conversation), where.from)
        : undefined;
    if (card?.kind !== 'task') return undefined;
    return attachTo(card, 'continue');
  }

  /**
   * 开一轮时定下它算在哪个任务上：画布里让改的、箱子里说的、同一次派送的另一个 AI 接在已有的卡上；新派送的
   * 现在就建卡（opened）。turn 是要记在这一轮上的；boxed：在箱子里做的一轮（派送开的、箱子里说话开的）；
   * cloud：这是云端派送的任务（新派的，或接着做的那个本来就是），这一轮可以租云端机器
   */
  async function place(
    store: ConversationRepo,
    conversation: Conversation,
    start: {
      runId: string;
      title?: string;
      startedAt: string;
      revisingIds: string[];
      dispatch?: { via: Dispatch; from: string };
      box?: string;
    },
  ): Promise<{
    turn: Pick<Turn, 'cardId' | 'revises' | 'dispatch' | 'boxed'>;
    opened?: string;
    cloud: boolean;
  }> {
    const { dispatch, box } = start;
    const attached =
      (await revised(store, conversation, start.revisingIds)) ??
      (await joined(store, conversation, box ? { box } : { from: dispatch?.from }));
    const opened =
      dispatch && !attached
        ? await open(store, conversation, { ...start, ...dispatch })
        : undefined;
    const boxed = Boolean((attached || opened) && (dispatch || box));
    return {
      turn: {
        ...attached,
        ...(opened && dispatch ? { cardId: opened, dispatch } : {}),
        ...(boxed ? { boxed: true } : {}),
      },
      ...(opened ? { opened } : {}),
      cloud: (attached?.revises?.via ?? dispatch?.via) === 'cloud',
    };
  }

  /** 派送开的一轮：现在就建卡（聊天里马上出现任务箱），返回卡的消息 ID */
  async function open(
    store: ConversationRepo,
    conversation: Conversation,
    task: { runId: string; title?: string; startedAt: string; via: Dispatch; from: string },
  ): Promise<string> {
    const data: TaskCard = {
      runId: task.runId,
      ...(task.title ? { title: task.title } : {}),
      ...(inGroup(conversation) ? { seat: conversation.id } : {}),
      via: task.via,
      from: task.from,
      status: 'running',
      startedAt: task.startedAt,
      finishedAt: null,
      spentMicro: 0,
      files: [],
    };
    const created = await store.insertMessage({
      conversationId: roomOf(conversation),
      authorKind: 'ai',
      authorId: conversation.modelKey ?? 'unknown',
      content: '任务进行中',
      status: 'complete',
      kind: 'task',
      data,
    });
    return created.id;
  }

  /**
   * 更新这一轮的任务卡：拿着这张卡的锁，按库里现在的样子接上这一轮的那一份——群里几个 AI 可以同时做一个任务
   * （同一次派送叫了几个、在箱子里叫了另一个），几轮、谁做的、花费、成果合在一起，各写各的互不覆盖；还有别的轮
   * 在做，卡就还在进行中。接在一个已有任务上的那一轮：名字、修改第几版跟着那个任务。
   */
  async function save(
    store: ConversationRepo,
    conversation: Conversation,
    turn: Turn,
    card: TaskCard,
  ) {
    const cardId = turn.cardId;
    if (!cardId) return;
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await store.withLock('task', cardId, (locked) =>
          merge(locked, conversation, turn, cardId, card),
        );
      } catch (err) {
        if (!(err instanceof HttpError && err.code === 'conversation_busy') || attempt >= 50)
          throw err;
        await sleep(100);
      }
    }
  }

  async function merge(
    store: ConversationRepo,
    conversation: Conversation,
    turn: Turn,
    cardId: string,
    card: TaskCard,
  ) {
    const message = await store.findMessage(roomOf(conversation), cardId);
    if (message?.kind !== 'task') return;
    const now = message.data as TaskCard;
    const before = turn.revises;
    // 还在做这个任务的别的轮
    const others = (await store.runsOnCard(cardId)).filter((runId) => runId !== card.runId);
    const going = card.status === 'running' || others.length > 0;
    const runs = [...new Set([...(now.runs ?? [now.runId]), card.runId])];
    const ais = [
      ...new Set([...(now.ais ?? [message.authorId]), conversation.modelKey ?? 'unknown']),
    ];
    const changed = [...new Set([...(now.changed ?? []), ...(card.changed ?? [])])];
    // 成果在画布里是原地换新、编号不变：原来的顺序留着，新交的排在后面
    const files = [
      ...now.files.map(
        (old) => card.files.find((file) => file.artifactId === old.artifactId) ?? old,
      ),
      ...card.files.filter((file) => !now.files.some((old) => old.artifactId === file.artifactId)),
    ];
    const main = card.main ?? now.main;
    const data: TaskCard = {
      ...card,
      // 卡上的那一轮：这一轮还在做、或没有别的轮在做时是它，不然是还在做的那一轮
      runId: card.status === 'running' || !others.length ? card.runId : others.at(-1)!,
      ...(runs.length > 1 ? { runs } : {}),
      // 开这张卡的那一轮可以给它改名（AI 收尾时写明的名字）；接着做的跟着那个任务原来的名字
      ...((before ? (now.title ?? before.title) : (card.title ?? now.title))
        ? { title: before ? (now.title ?? before.title) : (card.title ?? now.title) }
        : {}),
      ...((before?.revision ?? now.revision) ? { revision: before?.revision ?? now.revision } : {}),
      ...((now.via ?? card.via) ? { via: now.via ?? card.via } : {}),
      ...((now.from ?? card.from) ? { from: now.from ?? card.from } : {}),
      ...((now.seat ?? (inGroup(conversation) ? conversation.id : undefined))
        ? { seat: now.seat ?? conversation.id }
        : {}),
      ...(ais.length > 1 ? { ais } : {}),
      status: going ? 'running' : card.status,
      // 别的轮还在做时这个任务没结束：开始时间是它的，没有结束时间
      startedAt: others.length ? now.startedAt : card.startedAt,
      finishedAt: going ? null : card.finishedAt,
      // 修改中：从箱子外面要求改的一轮正在做（箱子里接着说的回到进行中）
      ...((card.status === 'running' && before && !before.continues) ||
      (now.fixing && others.length)
        ? { fixing: true }
        : {}),
      spentMicro: Math.max(0, now.spentMicro - (turn.cardSpent ?? 0) + card.spentMicro),
      ...(changed.length ? { changed: changed.slice(-200) } : {}),
      ...(main ? { main } : {}),
      // 主成果排在最前面：任务卡、任务窗、画布里都照这个顺序
      files: [
        ...files.filter((file) => file.path === main),
        ...files.filter((file) => file.path !== main),
      ],
    };
    if (!going) delete data.fixing;
    await store.updateMessage(cardId, {
      content: data.status === 'running' ? '任务进行中' : '任务结束',
      data,
    });
    // 记下这一轮写进卡上的花费，下次接着它算
    if (card.spentMicro !== (turn.cardSpent ?? 0)) {
      turn.cardSpent = card.spentMicro;
      await store.updateTurn(conversation.id, turn.runId, { cardSpent: card.spentMicro });
    }
  }

  /** 这一轮 out/ 里的文件登记进画布（任务名给电脑上的文件夹起名），返回这一轮的全部成果 */
  async function register(
    conversation: Conversation,
    turn: Turn,
    run: Pick<RunBody, 'id' | 'workspaceId' | 'model'>,
    outputs: RegisterRunArtifactsBody['outputs'],
  ): Promise<TaskFile[]> {
    const { artifacts } = await deps.canvas.json('POST', '/internal/artifacts/runs', {
      body: {
        ownerId: conversation.ownerId,
        // 成果记在人看得到的那段对话上（群里是群，不是哪个 AI 的那一行）
        conversationId: roomOf(conversation),
        // 画布按工作目录认同一个文件（群里几个 AI 共用一个工作目录，同一个路径只有一份成果）
        sessionId: run.workspaceId,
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

  /** 这一轮的任务卡在做着时的样子（派送的种类跟着卡走） */
  const running = (turn: Turn): TaskCard => ({
    runId: turn.runId,
    ...(turn.title ? { title: turn.title } : {}),
    ...(turn.dispatch ? { via: turn.dispatch.via, from: turn.dispatch.from } : {}),
    status: 'running',
    startedAt: turn.startedAt,
    finishedAt: null,
    spentMicro: 0,
    files: turn.files ?? [],
  });

  /** 一轮接上一个已有的任务时：卡马上回到进行中（修改的到修改中），不等下一次看进展 */
  const resume = (store: ConversationRepo, conversation: Conversation, turn: Turn) =>
    save(store, conversation, turn, running(turn));

  /**
   * 进行中看一眼：在等用户点的确认卡放进这一轮（网页上出卡片）；做好的文件登记进画布；这一轮是任务的，
   * 任务卡上的花费和成果跟着更新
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
    if (!turn.cardId) return;
    await save(store, conversation, turn, {
      ...running(turn),
      ...(spend.confirmations.length ? { asking: true } : {}),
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
   * 一轮结束：是任务的写上结局和全部成果；AI 在 oasis-deliver 里写明了是哪个已有任务的，这时接上去。
   * 返回这一轮是不是任务（不是的，交的文件由调用方写在 AI 的话上）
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
      spend: Pick<RunActivity, 'spentMicro'>;
    },
  ): Promise<boolean> {
    const { run, status, said, files, spend } = end;
    const changed = (run?.changes ?? []).map((file) => file.path).slice(0, 200);
    const { task } = deliverOf(said);
    if (task) await claimTask(store, conversation, turn, task);
    if (!turn.cardId) return false;
    const main = mainOf(said, files);
    await save(store, conversation, turn, {
      ...running(turn),
      status: status === 'succeeded' ? 'done' : status === 'failed' ? 'failed' : 'stopped',
      // 做完了但 AI 在等用户回答：还没完，留在进行中
      ...(status === 'succeeded' && OPEN_BLOCK.test(said) ? { open: true } : {}),
      finishedAt: run?.finishedAt ?? new Date().toISOString(),
      spentMicro: spend.spentMicro,
      files,
      // 主成果：AI 收尾时自己写明的那个文件
      ...(main ? { main } : {}),
      ...(changed.length ? { changed } : {}),
    });
    return true;
  }

  /** 这一轮没开成（harness 明确说不行）：它的任务卡跟着收尾 */
  const refused = (store: ConversationRepo, conversation: Conversation, turn: Turn) =>
    close(store, conversation, turn, {
      run: undefined,
      status: 'failed',
      said: '',
      files: [],
      spend: { spentMicro: 0 },
    });

  return { activityOf, place, resume, refused, register, live, outputsOf, close };
}
