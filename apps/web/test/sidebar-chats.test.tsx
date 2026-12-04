// 侧栏里的群聊、私聊列表：两段各自收起；每行「⋯」里的重命名、清空、删除（解散、退出），都先弹确认弹窗。
import type { MessageBody } from '@oasis/contracts/conversation';
import { GROUP_HISTORY_NOTICE } from '@oasis/contracts/group';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.tsx';
import { installFakeApi, json, profileOf, USER, type ExtraRoute } from './fake-api.ts';

const NOW = '2026-12-04T00:00:00.000Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const CONV = uuid(11);

async function renderAt(path: string) {
  const { App, router } = createApp({ history: createMemoryHistory({ initialEntries: [path] }) });
  await act(() => router.load());
  render(<App />);
  return router;
}
const mainNav = () => screen.getByRole('navigation', { name: '主导航' });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('侧栏里的群聊、私聊列表', () => {
  const dm = (n: number, modelKey: string, title: string) => ({
    id: uuid(n),
    kind: 'dm',
    title,
    modelKey,
    createdAt: NOW,
    lastMessageAt: NOW,
    turn: null,
  });
  const group = (n: number, title: string, ownerId: string) => ({
    id: uuid(n),
    title,
    ownerId,
    memberCount: 2,
    aiCount: 1,
    light: 'mint',
    createdAt: NOW,
  });
  const MINE = group(21, '我建的群', USER.id);
  const THEIRS = group(22, '别人的群', uuid(9));
  const FRIEND_CHAT = uuid(31);
  /** 两个群（一个我是群主）、一段和 AI 的私聊、一段和好友的私聊 */
  const install = () =>
    installFakeApi({
      signedIn: true,
      dms: [dm(11, 'claude', 'Claude')],
      friends: {
        friends: [{ profile: profileOf(uuid(9), '阿杰'), since: NOW, chatId: FRIEND_CHAT }],
        incoming: [],
        outgoing: [],
      },
      extra: (method, path) => {
        if (method === 'GET' && path === '/conversation/v1/groups')
          return json(200, { groups: [MINE, THEIRS] });
        if (method === 'DELETE') return new Response(null, { status: 204 });
        // 清空、重命名回这段聊天现在的样子（这里的测试不看里面的内容）
        const room = /\/groups\/([0-9a-f-]{36})\/(clear|title)$/.exec(path);
        if (room)
          return json(200, {
            ...group(0, '聊天', USER.id),
            id: room[1],
            historyNotice: GROUP_HISTORY_NOTICE,
            options: { light: 'mint', speak: 'mention' },
            members: [],
            ais: [],
            messages: [],
          });
        return undefined;
      },
    });
  /** 侧栏里这段聊天的菜单里有哪几项 */
  const menuOf = async (name: string) => {
    fireEvent.click(await within(mainNav()).findByRole('button', { name: `${name}：更多` }));
    return screen.getByRole('menu', { name: `${name}：更多` });
  };
  const items = (menu: HTMLElement) =>
    within(menu)
      .getAllByRole('menuitem')
      .map((item) => item.textContent);

  it('两段各自能收起，刷新后还收着；侧栏收成一条时都列出来', async () => {
    install();
    await renderAt('/');
    const nav = mainNav();
    expect(await within(nav).findByRole('link', { name: '我建的群' })).toBeTruthy();
    expect(await within(nav).findByRole('link', { name: 'Claude' })).toBeTruthy();
    fireEvent.click(within(nav).getByRole('button', { name: '收起群聊列表' }));
    expect(within(nav).queryByRole('link', { name: '我建的群' })).toBeNull();
    // 只收群聊这一段：私聊的还在，「群聊」入口也还在
    expect(within(nav).getByRole('link', { name: 'Claude' })).toBeTruthy();
    expect(within(nav).getByRole('link', { name: '群聊' })).toBeTruthy();
    cleanup();

    await renderAt('/');
    expect(await within(mainNav()).findByRole('link', { name: 'Claude' })).toBeTruthy();
    expect(within(mainNav()).queryByRole('link', { name: '我建的群' })).toBeNull();
    fireEvent.click(within(mainNav()).getByRole('button', { name: '收起侧栏' }));
    expect(await within(mainNav()).findByRole('link', { name: '我建的群' })).toBeTruthy();
    fireEvent.click(within(mainNav()).getByRole('button', { name: '展开侧栏' }));
    fireEvent.click(within(mainNav()).getByRole('button', { name: '展开群聊列表' }));
    expect(within(mainNav()).getByRole('link', { name: '我建的群' })).toBeTruthy();
  });

  it('每行的「⋯」：和 AI 的私聊、群主是重命名、清空、删除；群成员只有退出群；好友的私聊只有清空', async () => {
    install();
    await renderAt('/');
    expect(items(await menuOf('Claude'))).toEqual(['重命名', '清空', '删除']);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(items(await menuOf('我建的群'))).toEqual(['重命名', '清空', '删除']);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(items(await menuOf('别人的群'))).toEqual(['退出群']);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(items(await menuOf('阿杰'))).toEqual(['清空']);
  });

  it('群主：删除就是解散，弹窗确认；重命名不能改成空的。成员：退出群。好友的私聊：清空', async () => {
    const api = install();
    await renderAt('/');
    fireEvent.click(within(await menuOf('我建的群')).getByRole('menuitem', { name: '重命名' }));
    const rename = screen.getByRole('dialog', { name: '重命名' });
    const input = within(rename).getByRole('textbox', { name: '名字' }) as HTMLInputElement;
    expect(input.value).toBe('我建的群');
    fireEvent.change(input, { target: { value: '  ' } });
    expect(within(rename).getByRole('button', { name: '保存' })).toHaveProperty('disabled', true);
    fireEvent.change(input, { target: { value: '周末爬山' } });
    fireEvent.click(within(rename).getByRole('button', { name: '保存' }));
    await waitFor(() =>
      expect(api.bodies.find((b) => b.path.endsWith('/title'))?.body).toEqual({
        title: '周末爬山',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(within(await menuOf('我建的群')).getByRole('menuitem', { name: '删除' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '解散这个群？' })).getByRole('button', {
        name: '删除',
      }),
    );
    await waitFor(() =>
      expect(api.requests).toContain(`DELETE /conversation/v1/groups/${MINE.id}`),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(within(await menuOf('别人的群')).getByRole('menuitem', { name: '退出群' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '退出这个群？' })).getByRole('button', {
        name: '退出群',
      }),
    );
    await waitFor(() =>
      expect(api.requests).toContain(
        `DELETE /conversation/v1/groups/${THEIRS.id}/members/${USER.id}`,
      ),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    fireEvent.click(within(await menuOf('阿杰')).getByRole('menuitem', { name: '清空' }));
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '清空聊天记录？' })).getByRole('button', {
        name: '清空',
      }),
    );
    await waitFor(() =>
      expect(api.requests).toContain(`POST /conversation/v1/groups/${FRIEND_CHAT}/clear`),
    );
  });
});

describe('侧栏列表里一段和 AI 的私聊的「⋯」：重命名、清空、删除', () => {
  const ROOM = `/conversation/v1/groups/${CONV}`;
  const PATH = `/conversation/v1/conversations/${CONV}/messages`;
  let seq = 100;
  const said = (role: 'user' | 'assistant', content: string): MessageBody =>
    ({
      id: uuid(++seq),
      role,
      content,
      status: 'complete',
      error: null,
      createdAt: NOW,
      kind: 'text',
      data: role === 'user' ? {} : { parts: [{ type: 'text', text: content }] },
    }) as MessageBody;
  /** 一段和 Claude 的私聊的假后端：消息、标题、清到第几条都能在测试里改 */
  function fakeChat(initial: MessageBody[], extra?: ExtraRoute) {
    const chat = { messages: [...initial] };
    const dm: Record<string, unknown> = {
      id: CONV,
      kind: 'dm',
      title: 'Claude',
      modelKey: 'claude',
      createdAt: NOW,
      lastMessageAt: NOW,
      turn: null,
    };
    const api = installFakeApi({
      signedIn: true,
      dms: [dm],
      extra: (method, path, body) =>
        extra?.(method, path, body) ??
        (method === 'GET' && path === PATH
          ? json(200, { messages: chat.messages, turn: null })
          : undefined),
    });
    return { chat, api, dm };
  }
  const openChat = () => renderAt(`/dms/${CONV}`);
  /** 点开侧栏里这段私聊的菜单，点其中一项 */
  const pick = async (item: string) => {
    fireEvent.click(await screen.findByRole('button', { name: 'Claude：更多' }));
    fireEvent.click(
      within(screen.getByRole('menu', { name: 'Claude：更多' })).getByRole('menuitem', {
        name: item,
      }),
    );
  };
  /** 假后端做完一件事，回这段私聊现在的样子 */
  const snapshot = () => fetch(`/api${ROOM}`);

  it('页头只有名字和在哪干活：没有「开新话题」「删除私聊」', async () => {
    fakeChat([said('user', '你好'), said('assistant', '你好！')]);
    await openChat();
    await screen.findByText('你好！');
    const chat = screen.getByRole('region', { name: '聊天' });
    expect(within(chat).queryByRole('button', { name: '开新话题' })).toBeNull();
    expect(within(chat).queryByRole('button', { name: '删除私聊' })).toBeNull();
  });

  it('清空：先弹确认弹窗，取消什么都不做；确认后聊天记录没了，还留在这段私聊里', async () => {
    const { api, chat, dm } = fakeChat(
      [said('user', '你好'), said('assistant', '你好！')],
      (method, path) => {
        if (method !== 'POST' || path !== `${ROOM}/clear`) return undefined;
        chat.messages = [];
        dm.clearedSeq = 2;
        return snapshot();
      },
    );
    await openChat();
    await screen.findByText('你好！');
    await pick('清空');
    const ask = screen.getByRole('dialog', { name: '清空这段私聊？' });
    fireEvent.click(within(ask).getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.requests).not.toContain(`POST ${ROOM}/clear`);
    await pick('清空');
    fireEvent.click(
      within(screen.getByRole('dialog', { name: '清空这段私聊？' })).getByRole('button', {
        name: '清空',
      }),
    );
    await waitFor(() => expect(screen.queryByText('你好！')).toBeNull());
    expect(api.requests).toContain(`POST ${ROOM}/clear`);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('region', { name: '聊天' })).toBeTruthy();
  });

  it('清空没做成：原因写在弹窗里，弹窗不关', async () => {
    fakeChat([said('user', '你好')], (method, path) =>
      method === 'POST' && path === `${ROOM}/clear`
        ? json(409, {
            error: {
              code: 'turn_active',
              message: '这一轮还在收尾，请稍后再清空',
              requestId: 'r',
            },
          })
        : undefined,
    );
    await openChat();
    await pick('清空');
    const ask = screen.getByRole('dialog', { name: '清空这段私聊？' });
    fireEvent.click(within(ask).getByRole('button', { name: '清空' }));
    expect((await within(ask).findByRole('alert')).textContent).toBe(
      '这一轮还在收尾，请稍后再清空',
    );
  });

  it('重命名：只改这段私聊的标题，列表和页头跟着变；改成空的又是 AI 的名字', async () => {
    const { api, dm } = fakeChat([said('user', '你好')], (method, path, body) => {
      if (method !== 'PUT' || path !== `${ROOM}/title`) return undefined;
      const { title } = body as { title: string };
      if (title) dm.customTitle = title;
      else delete dm.customTitle;
      return snapshot();
    });
    await openChat();
    await pick('重命名');
    const dialog = screen.getByRole('dialog', { name: '重命名' });
    const input = within(dialog).getByRole('textbox', { name: '名字' }) as HTMLInputElement;
    // 没起过标题：框是空的，底下垫着 AI 的名字
    expect([input.value, input.placeholder]).toEqual(['', 'Claude']);
    fireEvent.change(input, { target: { value: ' 写作助手 ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '保存' }));
    expect(await screen.findByRole('heading', { name: '写作助手' })).toBeTruthy();
    expect(api.bodies.find((b) => b.path === `${ROOM}/title`)?.body).toEqual({ title: '写作助手' });
    expect(await screen.findByRole('button', { name: '写作助手：更多' })).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('删除：弹窗确认后删掉，回到私聊列表', async () => {
    const { api } = fakeChat([said('user', '在吗')], (method, path) =>
      method === 'DELETE' && path === `/conversation/v1/conversations/${CONV}`
        ? new Response(null, { status: 204 })
        : undefined,
    );
    await openChat();
    await pick('删除');
    const ask = screen.getByRole('dialog', { name: '删除这段私聊？' });
    expect(api.requests.some((request) => request.startsWith('DELETE'))).toBe(false);
    fireEvent.click(within(ask).getByRole('button', { name: '删除' }));
    await waitFor(() =>
      expect(api.requests).toContain(`DELETE /conversation/v1/conversations/${CONV}`),
    );
    await waitFor(() => expect(screen.queryByRole('region', { name: '聊天' })).toBeNull());
  });
});
