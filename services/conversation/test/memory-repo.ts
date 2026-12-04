// 测试用的内存版私聊仓库，行为和 SQL 版一致（锁：同名同对话拿着时 409）。
import { randomUUID } from 'node:crypto';
import { HttpError } from '@oasis/service-kit';
import type { Conversation, ConversationRepo, Message } from '../src/repo/conversation-repo.ts';

export function memoryRepo(): ConversationRepo & {
  conversations: Map<string, Conversation>;
  messages: Message[];
  locks: Set<string>;
} {
  const conversations = new Map<string, Conversation>();
  const messages: Message[] = [];
  const locks = new Set<string>();
  let seq = 0;
  const repo: ReturnType<typeof memoryRepo> = {
    conversations,
    messages,
    locks,
    async withLock(name, conversationId, work) {
      const key = `${name}:${conversationId}`;
      if (locks.has(key)) throw new HttpError(409, 'conversation_busy', '正在处理这段对话');
      locks.add(key);
      try {
        return await work(repo);
      } finally {
        locks.delete(key);
      }
    },
    async upsertDm(ownerId, modelKey, title) {
      const found = [...conversations.values()].find(
        (c) => c.ownerId === ownerId && c.modelKey === modelKey && c.kind === 'dm',
      );
      if (found) return found;
      const row: Conversation = {
        id: randomUUID(),
        kind: 'dm',
        ownerId,
        modelKey,
        title,
        createdAt: new Date(),
        lastMessageAt: null,
        nextMessageSeq: 0,
        turn: null,
        lastRunId: null,
        workplace: null,
        permissions: null,
        parentId: null,
        heardSeq: 0,
        options: {},
      };
      conversations.set(row.id, row);
      return row;
    },
    listDms: async (ownerId) => [...conversations.values()].filter((c) => c.ownerId === ownerId),
    findOwned: async (id, ownerId) => {
      const row = conversations.get(id);
      return row?.ownerId === ownerId && row.kind === 'dm' ? structuredClone(row) : undefined;
    },
    find: async (id) => {
      const row = conversations.get(id);
      return row ? structuredClone(row) : undefined;
    },
    tasksOf: async (roomId) =>
      [...conversations.values()].filter((row) => row.kind === 'task' && row.parentId === roomId),
    async insertMessage(message) {
      const row: Message = {
        id: randomUUID(),
        seq: ++seq,
        error: null,
        kind: 'text',
        data: {},
        createdAt: new Date(),
        ...message,
      } as Message;
      messages.push(row);
      return structuredClone(row);
    },
    async updateMessage(id, patch) {
      const row = messages.find((m) => m.id === id);
      if (!row) return undefined;
      Object.assign(row, patch);
      return structuredClone(row);
    },
    async deleteMessage(id) {
      const index = messages.findIndex((m) => m.id === id);
      if (index >= 0) messages.splice(index, 1);
    },
    async assignOf(messageId) {
      const sheet = messages.find((m) => m.id === messageId && m.kind === 'assign');
      const conversation = sheet && conversations.get(sheet.conversationId);
      return sheet && conversation ? structuredClone({ sheet, conversation }) : undefined;
    },
    async hideAssignItems(conversationId, which) {
      for (const m of messages)
        if (m.conversationId === conversationId && m.kind === 'assign')
          for (const item of m.data.items as {
            id: string;
            runId: string | null;
            removed?: boolean;
          }[])
            if (
              'runs' in which
                ? which.runs.includes(item.runId ?? '')
                : m.id === which.messageId && item.id === which.itemId
            )
              item.removed = true;
    },
    async taskCardOfRun(runId) {
      const card = messages.find(
        (m) =>
          m.kind === 'task' &&
          (m.data.runId === runId || ((m.data.runs as string[] | undefined) ?? []).includes(runId)),
      );
      const conversation = card && conversations.get(card.conversationId);
      return card && conversation ? structuredClone({ card, conversation }) : undefined;
    },
    async touchConversation(id) {
      const row = conversations.get(id);
      if (row) row.lastMessageAt = new Date();
    },
    listMessages: async (conversationId, limit) =>
      structuredClone(
        messages
          .filter((m) => m.conversationId === conversationId)
          .sort((a, b) => a.seq - b.seq)
          .slice(-limit),
      ),
    listTasks: async (ownerId, limit) =>
      structuredClone(
        messages
          .filter(
            (m) =>
              m.kind === 'task' &&
              conversations.get(m.conversationId)?.ownerId === ownerId &&
              conversations.get(m.conversationId)?.kind === 'dm',
          )
          .sort((a, b) => b.seq - a.seq)
          .slice(0, limit)
          .map((message) => ({ message })),
      ),
    findMessage: async (conversationId, id) => {
      const row = messages.find((m) => m.id === id && m.conversationId === conversationId);
      return row ? structuredClone(row) : undefined;
    },
    findTaskCard: async (conversationId, artifactIds) => {
      const row = messages.findLast(
        (m) =>
          m.conversationId === conversationId &&
          m.kind === 'task' &&
          ((m.data.files ?? []) as { artifactId: string }[]).some((file) =>
            artifactIds.includes(file.artifactId),
          ),
      );
      return row ? structuredClone(row) : undefined;
    },
    findDispatchCard: async (conversationId, from) => {
      const row = messages.find(
        (m) => m.conversationId === conversationId && m.kind === 'task' && m.data.from === from,
      );
      return row ? structuredClone(row) : undefined;
    },
    runsOnCard: async (cardId) =>
      [...conversations.values()].flatMap((row) =>
        row.turn?.cardId === cardId ? [row.turn.runId] : [],
      ),
    recentTaskCards: async (conversationId, limit) => {
      // 在做的（没有结束时间）在前，其余按结束时间从新到旧
      const at = (m: Message) => String(m.data.finishedAt ?? '9999');
      return structuredClone(
        messages
          .filter((m) => m.conversationId === conversationId && m.kind === 'task')
          .sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : b.seq - a.seq))
          .slice(0, limit),
      );
    },
    pendingMessages: async (conversationId) =>
      structuredClone(
        messages.filter(
          (m) => m.conversationId === conversationId && m.authorKind === 'user' && m.data.pending,
        ),
      ),
    async moveToEnd(conversationId, id) {
      const index = messages.findIndex((m) => m.id === id && m.conversationId === conversationId);
      if (index < 0) return undefined;
      // 数组也按序号排，测试直接看 messages 的先后
      const [row] = messages.splice(index, 1);
      row!.seq = ++seq;
      messages.push(row!);
      return structuredClone(row);
    },
    attachmentIds: async (conversationId) => [
      ...new Set(
        messages
          .filter((m) => m.conversationId === conversationId)
          .flatMap((m) =>
            ((m.data.attachments as { id: string }[] | undefined) ?? []).map((a) => a.id),
          ),
      ),
    ],
    async deleteConversation(id) {
      conversations.delete(id);
      for (let i = messages.length - 1; i >= 0; i -= 1)
        if (messages[i]!.conversationId === id) messages.splice(i, 1);
    },
    async nextRunId(id, fresh) {
      const row = conversations.get(id);
      if (!row) return fresh;
      row.options = { nextRunId: fresh, ...row.options };
      return String(row.options.nextRunId);
    },
    async takeRunId(id) {
      const row = conversations.get(id);
      const { nextRunId, ...rest } = row?.options ?? {};
      if (row) row.options = rest;
      return typeof nextRunId === 'string' ? nextRunId : undefined;
    },
    async startTurn(id, turn) {
      const row = conversations.get(id);
      if (!row || row.turn) return false;
      row.turn = { ...turn };
      return true;
    },
    async updateTurn(id, runId, patch) {
      const row = conversations.get(id);
      if (row?.turn?.runId !== runId) return false;
      row.turn = { ...row.turn, ...patch };
      return true;
    },
    async endTurn(id, runId, lastRunId) {
      const row = conversations.get(id);
      if (row?.turn?.runId !== runId) return;
      row.turn = null;
      row.lastRunId = lastRunId;
    },
    activeTurns: async () => [...conversations.values()].filter((c) => c.turn),
    async resumeFrom(id, lastRunId) {
      const row = conversations.get(id);
      if (row) row.lastRunId = lastRunId;
    },
    async saveSetup(id, setup) {
      const row = conversations.get(id);
      if (row) Object.assign(row, structuredClone(setup));
    },
  };
  return repo;
}
