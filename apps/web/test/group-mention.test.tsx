// 群里的 @ 写在话里：挑谁就在光标处写上「@谁 」并标亮，换行、删字和别的字一样；发出去时按先后认出 @ 了谁。
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { installFakeApi, json } from './fake-api.ts';
import { group, reset, room } from './group-page.tsx';

afterEach(reset);

describe('群里的 @', () => {
  it('@ 写在话里：打一个 @ 挑谁就在那里写上「@谁 」并标亮，换行接着写、再 @ 一个；按先后认出 @ 了谁', async () => {
    const state = installFakeApi({
      signedIn: true,
      extra: (method, path) =>
        method === 'POST' && path.endsWith('/messages') ? json(200, group()) : undefined,
    });
    await room(
      group({
        aiCount: 2,
        ais: [
          { key: 'claude', role: '', runId: null, startedAt: null, callers: [] },
          { key: 'ernie', role: '', runId: null, startedAt: null, callers: [] },
        ],
      }),
    );
    const input = screen.getByRole('textbox', { name: '消息' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: '@' } });
    fireEvent.click(
      within(screen.getByRole('listbox', { name: '召唤谁' })).getByRole('option', {
        name: /文心/,
      }),
    );
    expect(input.value).toBe('@文心 ');
    fireEvent.change(input, { target: { value: '@文心 你去做一个表格\n' } });
    // 中文输入法打出来的全角 ＠ 也算
    fireEvent.change(input, { target: { value: '@文心 你去做一个表格\n＠' } });
    fireEvent.click(
      within(screen.getByRole('listbox', { name: '召唤谁' })).getByRole('option', {
        name: /Claude/,
      }),
    );
    expect(input.value).toBe('@文心 你去做一个表格\n@Claude ');
    fireEvent.change(input, { target: { value: '@文心 你去做一个表格\n@Claude 你去做一个模型' } });
    // 认出来的 @ 在输入框里标亮，没有单独的胶囊
    expect(screen.getAllByText(/^@(文心|Claude)$/).map((node) => node.textContent)).toEqual([
      '@文心',
      '@Claude',
    ]);
    expect(screen.queryByRole('button', { name: /取消 @/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '发送' }));
    await waitFor(() =>
      expect(state.bodies.find((b) => b.path.endsWith('/messages'))?.body).toMatchObject({
        content: '@文心 你去做一个表格\n@Claude 你去做一个模型',
        mentions: [
          { kind: 'ai', key: 'ernie' },
          { kind: 'ai', key: 'claude' },
        ],
      }),
    );
  });
});
