// 和 AI 的私聊的测试共用的：一个私聊的假后端（消息和正在进行的一轮能在测试里改），拼消息的几个小函数，打开这段私聊。
import type { MessageBody, TurnState } from '@oasis/contracts/conversation';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, render } from '@testing-library/react';
import { createApp } from '../src/app.tsx';
import { installFakeApi, json, type ExtraRoute } from './fake-api.ts';

export const NOW = '2026-11-14T08:00:00.000Z';
export const CONV = '00000000-0000-4000-8000-0000000000c1';
export const RUN = '00000000-0000-4000-8000-0000000000b1';
export const PATH = `/conversation/v1/conversations/${CONV}/messages`;
export const TURN: TurnState = { runId: RUN, startedAt: NOW, confirmations: [] };

const DM = {
  id: CONV,
  kind: 'dm',
  title: 'Claude',
  modelKey: 'claude',
  createdAt: NOW,
  lastMessageAt: NOW,
  turn: null,
};

let seq = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;

export function message(
  kind: MessageBody['kind'],
  data: object,
  role: 'user' | 'assistant' = 'assistant',
  content = '',
  status: MessageBody['status'] = 'complete',
): MessageBody {
  return {
    id: nextId(),
    role,
    content,
    status,
    error: null,
    createdAt: NOW,
    kind,
    data,
  } as MessageBody;
}
export const user = (content: string, data: object = {}) =>
  message('text', { runId: RUN, ...data }, 'user', content);
/** AI 在这一轮里的一段话：按顺序的话、步骤、提示 */
export const ai = (
  parts: object[],
  data: object = {},
  status: MessageBody['status'] = 'complete',
) => message('text', { runId: RUN, parts, ...data }, 'assistant', '', status);
export const say = (text: string) => ({ type: 'text', text });

/** 一个私聊的假后端：消息和正在进行的一轮都能在测试里改；发的话接在后面 */
export function fakeChat(
  initial: MessageBody[],
  options: { turn?: TurnState; extra?: ExtraRoute } = {},
) {
  const chat = { messages: [...initial], turn: options.turn ?? null };
  const api = installFakeApi({
    signedIn: true,
    dms: [DM],
    extra: (method, path, body) => {
      const custom = options.extra?.(method, path, body);
      if (custom) return custom;
      if (method === 'GET' && path === PATH)
        return json(200, { messages: chat.messages, turn: chat.turn });
      if (method === 'POST' && path === PATH) {
        const sent = user((body as { content: string }).content);
        chat.messages = [...chat.messages, sent];
        return json(201, { messages: [sent], turn: chat.turn });
      }
      return undefined;
    },
  });
  return { chat, api };
}

export async function openChat() {
  const { App, router } = createApp({
    history: createMemoryHistory({ initialEntries: [`/dms/${CONV}`] }),
  });
  await act(() => router.load());
  render(<App />);
}
