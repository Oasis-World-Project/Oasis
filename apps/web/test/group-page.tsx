// 群页测试共用的：群的样子、打开群页、往推送里送一份群的样子。
import { createMemoryHistory } from '@tanstack/react-router';
import { act, render, waitFor } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { GROUP_HISTORY_NOTICE } from '@oasis/contracts/group';
import { createApp } from '../src/app.tsx';
import { at, friend, id, me, said } from './group-messages.ts';
import { Stream } from './group-stream.ts';

export const group = (patch = {}) => ({
  id,
  title: '周五发布会筹备',
  ownerId: me,
  memberCount: 2,
  aiCount: 1,
  light: 'coral',
  createdAt: at,
  historyNotice: GROUP_HISTORY_NOTICE,
  options: { light: 'coral', speak: 'mention' },
  members: [
    { userId: me, displayName: '我', joinedAt: at },
    { userId: friend, displayName: '阿杰', joinedAt: at },
  ],
  ais: [{ key: 'claude', role: '统筹、长文', runId: null, startedAt: null, callers: [] }],
  messages: [said(1, friend, '场地定在 B 栋天台')],
  ...patch,
});
/** 往推送里送一份群的样子 */
export const push = (stream: Stream, snapshot: unknown) =>
  stream.emit({ type: 'snapshot', snapshot });
export async function open(path: string) {
  vi.stubGlobal('EventSource', Stream);
  const { App, router } = createApp({ history: createMemoryHistory({ initialEntries: [path] }) });
  await act(() => router.load());
  render(<App />);
  return router;
}
/** 打开群页，送进第一份样子；返回推送 */
export async function room(snapshot: unknown = group()) {
  await open(`/groups/${id}`);
  await waitFor(() => expect(Stream.instances).toHaveLength(1));
  act(() => push(Stream.instances[0]!, snapshot));
  return Stream.instances[0]!;
}
/** 每个测试之后：推送、草稿清掉 */
export function reset() {
  vi.unstubAllGlobals();
  Stream.instances = [];
  localStorage.clear();
}
