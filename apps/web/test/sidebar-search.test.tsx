// 侧栏的搜索：输入就列出找到的群聊、私聊、AI 和页面，点了打开；Esc 清空；侧栏顶上有「发起群聊」。
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.tsx';
import { installFakeApi, json, profileOf } from './fake-api.ts';

const NOW = '2026-12-04T00:00:00.000Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function renderAt(path: string) {
  const { App, router } = createApp({ history: createMemoryHistory({ initialEntries: [path] }) });
  await act(() => router.load());
  render(<App />);
  return router;
}
const mainNav = () => screen.getByRole('navigation', { name: '主导航' });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('侧栏的搜索', () => {
  const install = () =>
    installFakeApi({
      signedIn: true,
      dms: [
        {
          id: uuid(11),
          kind: 'dm',
          title: 'Claude',
          modelKey: 'claude',
          createdAt: NOW,
          lastMessageAt: NOW,
          turn: null,
        },
      ],
      friends: {
        friends: [{ profile: profileOf(uuid(9), '阿杰'), since: NOW, chatId: uuid(31) }],
        incoming: [],
        outgoing: [],
      },
      extra: (method, path) => {
        if (method === 'GET' && path === '/conversation/v1/groups')
          return json(200, {
            groups: [
              {
                id: uuid(21),
                title: '读书会',
                ownerId: uuid(9),
                memberCount: 2,
                aiCount: 1,
                light: 'mint',
                createdAt: NOW,
              },
            ],
          });
        return undefined;
      },
    });

  it('输入群名就列出这个群，点了进群，搜索框清空', async () => {
    install();
    const router = await renderAt('/');
    const box = within(mainNav()).getByRole('searchbox', { name: '搜索' });
    fireEvent.change(box, { target: { value: '读书' } });
    const hit = await within(mainNav()).findByRole('button', { name: /读书会/ });
    fireEvent.click(hit);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/groups/${uuid(21)}`));
    expect((box as HTMLInputElement).value).toBe('');
  });

  it('按好友名找到和他的私聊；找不到时写明；Esc 清空', async () => {
    install();
    await renderAt('/');
    const box = within(mainNav()).getByRole('searchbox', { name: '搜索' });
    fireEvent.change(box, { target: { value: '阿杰' } });
    expect(await within(mainNav()).findByRole('button', { name: /阿杰/ })).toBeTruthy();
    fireEvent.change(box, { target: { value: '没有这个东西' } });
    expect(await within(mainNav()).findByText('没有找到「没有这个东西」')).toBeTruthy();
    fireEvent.keyDown(box, { key: 'Escape' });
    expect((box as HTMLInputElement).value).toBe('');
    expect(within(mainNav()).getByRole('link', { name: '首页' })).toBeTruthy();
  });

  it('顶上的「发起群聊」打开拉群', async () => {
    install();
    const router = await renderAt('/');
    fireEvent.click(within(mainNav()).getByRole('link', { name: '发起群聊' }));
    await waitFor(() => expect(router.state.location.hash).toBe('create-group'));
  });
});
