// 任务箱（用户 2026-12-04）：是不是任务由用户定——用「本地派送」「云端派送」发出去的才是。聊天里一个任务一个箱子，
// 这个任务里的话（AI 在箱子里说的做的、用户点开箱子在里面说的）都收在里面，点开是完整的弹窗；箱子在做着时在外面
// 说的话，AI 接着回的那一句在聊天里也显示一份，带着说的是哪个任务。
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ai, fakeChat, message, NOW, openChat, PATH, RUN, say, TURN, user } from './dm-chat.tsx';

afterEach(() => {
  vi.unstubAllGlobals();
});

const step = (id: string, label: string, status = 'done') => ({
  type: 'step',
  id,
  tool: 'bash',
  label,
  status,
});

/** 一个云端派送的任务，正在做：箱子里问过一句、箱子外面插过一句 */
function videoTask() {
  const sent = user('做一段宣传视频', { dispatch: 'cloud' });
  const card = message('task', {
    runId: RUN,
    title: '宣传视频',
    status: 'running',
    via: 'cloud',
    from: sent.id,
    startedAt: NOW,
    finishedAt: null,
    spentMicro: 310_000,
    files: [],
  });
  const box = card.id;
  return {
    box,
    messages: [
      sent,
      card,
      ai([say('先读一下图片'), step('c1', '读了 4 张图')], { box }),
      user('配音用女声', { box, interjection: true }),
      ai([say('好，用女声')], { box }),
      user('别用第三张图', { interjection: true }),
      ai([say('好，第三张不用了'), step('c2', '接成视频', 'running')], { box }, 'streaming'),
    ],
  };
}

describe('任务箱', () => {
  it('聊天里：派送的那句话带着哪种派送，下面是任务箱；箱子里的话不在聊天里，箱子外面说的话和它回的那一句在', async () => {
    const { messages } = videoTask();
    fakeChat(messages, { turn: TURN });
    await openChat();
    const log = await screen.findByRole('log', { name: '消息记录' });
    expect(await within(log).findByText('做一段宣传视频')).toBeTruthy();
    expect(within(log).getByText('云端派送')).toBeTruthy();
    const box = within(log).getByRole('button', { name: /云端派送的任务：宣传视频/ });
    expect(box.getAttribute('aria-label')).toContain('进行中');
    expect(box.textContent).toContain('接成视频');
    expect(box.textContent).toContain('云端 · $0.3100');
    // 箱子里的话：聊天里没有
    for (const hidden of ['先读一下图片', '配音用女声', '好，用女声'])
      expect(within(log).queryByText(hidden)).toBeNull();
    // 箱子外面说的话在，AI 回它的那一句也在（步骤不在），下面带着这个任务
    expect(within(log).getByText('别用第三张图')).toBeTruthy();
    expect(within(log).getByText('好，第三张不用了')).toBeTruthy();
    expect(within(log).queryByText('接成视频', { selector: 'li *' })).toBeNull();
    fireEvent.click(within(log).getByRole('button', { name: '打开任务 宣传视频，进行中' }));
    expect(screen.getByRole('dialog', { name: '宣传视频' })).toBeTruthy();
  });

  it('点开是完整的弹窗：每一句标着在哪说的，过程直接列着；在里面说的话带着任务箱发出去', async () => {
    const { box, messages } = videoTask();
    const { api } = fakeChat(messages, { turn: TURN });
    await openChat();
    fireEvent.click(await screen.findByRole('button', { name: /云端派送的任务：宣传视频/ }));
    const dialog = screen.getByRole('dialog', { name: '宣传视频' });
    const thread = within(dialog).getByRole('log', { name: '过程和对话' });
    for (const where of ['派送时说的', '在这个任务里说的', '在聊天里说的'])
      expect(within(thread).getByText(where)).toBeTruthy();
    for (const text of ['先读一下图片', '读了 4 张图', '配音用女声', '好，用女声', '接成视频'])
      expect(within(thread).getByText(text)).toBeTruthy();
    expect(within(dialog).getByText('云端派送')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: '停下' })).toBeTruthy();
    fireEvent.change(within(dialog).getByRole('textbox', { name: '在这个任务里说一句' }), {
      target: { value: '结尾加上二维码' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: '发送' }));
    await waitFor(() =>
      expect(api.bodies.find((sent) => sent.path === PATH)?.body).toEqual({
        content: '结尾加上二维码',
        attachments: [],
        box,
      }),
    );
  });

  it('做完的任务：在箱子里再说一句就接着做；「＋」里有本地派送、云端派送，选了发出去的话带着它', async () => {
    const sent = user('聊聊首页还缺什么', { dispatch: 'local' });
    const card = message('task', {
      runId: RUN,
      title: '首页还缺什么',
      status: 'done',
      via: 'local',
      from: sent.id,
      startedAt: NOW,
      finishedAt: NOW,
      spentMicro: 10_000,
      files: [],
    });
    const { api } = fakeChat([sent, card, ai([say('缺客户评价')], { box: card.id })]);
    await openChat();
    const box = await screen.findByRole('button', { name: /本地派送的任务：首页还缺什么/ });
    expect(box.getAttribute('aria-label')).toContain('已完成');
    fireEvent.click(box);
    const dialog = screen.getByRole('dialog', { name: '首页还缺什么' });
    expect(
      within(dialog).getByPlaceholderText('做完了。再说一句，它就在这个任务里接着做'),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭' }));
    fireEvent.click(screen.getByRole('button', { name: '更多' }));
    const menu = screen.getByRole('menu', { name: '更多' });
    expect(within(menu).getByRole('menuitemcheckbox', { name: /云端派送/ })).toBeTruthy();
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: /本地派送/ }));
    fireEvent.change(screen.getByRole('textbox', { name: '消息' }), {
      target: { value: '把登录页改一下' },
    });
    fireEvent.click(screen.getByRole('button', { name: '派送' }));
    await waitFor(() =>
      expect(api.bodies.find((item) => item.path === PATH)?.body).toEqual({
        content: '把登录页改一下',
        attachments: [],
        dispatch: 'local',
      }),
    );
  });
});
