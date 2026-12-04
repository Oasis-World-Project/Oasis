// 开一轮和提前备好干活的地方给 harness 的是同一份设置（型号、人设、在哪干活、权限、接着哪一轮），在这里
// 只写一遍：两边差一点 harness 就认不出备好的那个地方。prepare：用户打开对话时就让 harness 把沙箱和 dsh
// 起好，第一句话不用等它起；起不来在打开时就报出来。
import { randomUUID } from 'node:crypto';
import { ModelRoute } from '@oasis/contracts/agent';
import {
  defaultPermissions,
  type PrepareSessionBody,
  type Workplace,
} from '@oasis/contracts/harness';
import { HttpError, type ServiceClient } from '@oasis/service-kit';
import {
  accountOf,
  inGroup,
  type Conversation,
  type ConversationRepo,
} from '../repo/conversation-repo.ts';
import type { SeatBrief } from './group-hearing.ts';

/** 接不上原会话（工作目录不在了、会话已有更新的一轮）：开新会话 */
export const SESSION_GONE = new Set([
  'continue_unavailable',
  'session_advanced',
  'workspace_unavailable',
]);

/**
 * 这份会话交给 harness 的设置（除了运行 ID、话和文件）。群里一个 AI 的会话：调用方给的 conversation 是它那一行
 * 带上群在哪干活、权限（见 group-turns 的 seatOf）；工作目录是群的那一个（place）
 */
export function runSettings(
  conversation: Conversation,
  route: ModelRoute,
  brief?: Pick<SeatBrief, 'callers' | 'persona'>,
): Omit<PrepareSessionBody, 'runId'> {
  const workplace: Workplace = conversation.workplace ?? { kind: 'cloud' };
  return {
    payerId: accountOf(conversation),
    // 花金库的钱：记在叫它的那个人头上（没人叫、它自己接的话不记在谁头上）
    ...(brief?.callers[0] ? { actorId: brief.callers[0] } : {}),
    conversationId: conversation.id,
    ...(inGroup(conversation) && conversation.parentId ? { place: conversation.parentId } : {}),
    model: route.providerModel,
    persona: brief ? `${route.systemPrompt}\n\n${brief.persona}`.trim() : route.systemPrompt,
    ...(brief ? { scene: 'group' as const } : {}),
    domesticOnly: route.domesticOnly,
    ...(route.thinking ? { thinking: route.thinking } : {}),
    workplace,
    permissions: conversation.permissions ?? defaultPermissions(workplace),
    ...(conversation.lastRunId ? { continueFrom: conversation.lastRunId } : {}),
  };
}

export function createPrepare(deps: { harness: ServiceClient; agent: ServiceClient }) {
  /**
   * 把这份会话（和 AI 的私聊；群里一个 AI 的，带 brief）干活的地方备好才返回；它正有一轮在做就不用备。
   * 备不成抛错（给用户看的话在 message 里）
   */
  return async function prepare(
    store: ConversationRepo,
    conversation: Conversation,
    requestId: string,
    brief?: Pick<SeatBrief, 'callers' | 'persona'>,
  ): Promise<void> {
    if (conversation.turn || !conversation.modelKey) return;
    const route = await deps.agent.json(
      'GET',
      `/internal/models/${encodeURIComponent(conversation.modelKey)}/route?userId=${conversation.ownerId}`,
      { requestId, schema: ModelRoute },
    );
    // 第一轮会用这个 ID（新会话的 ID 就是它）：现在就定下来，备好的地方记在它名下
    const runId = await store.nextRunId(conversation.id, randomUUID());
    const { continueFrom, ...settings } = runSettings(conversation, route, brief);
    const ask = (body: PrepareSessionBody) =>
      deps.harness.json('POST', '/internal/sessions/prepare', { body, requestId });
    try {
      await ask({ runId, ...settings, ...(continueFrom ? { continueFrom } : {}) });
    } catch (err) {
      if (!(err instanceof HttpError && SESSION_GONE.has(err.code))) throw err;
      // 原来的工作目录不在了：下一轮会开新会话，备新的
      await ask({ runId, ...settings });
    }
  };
}
