// 程序坞里拖 AI：拿起来时原来那格收起（不会一边一个），放回程序坞是换位置，拖出去松手是拿走。
import { createMemoryHistory } from '@tanstack/react-router';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.tsx';
import { installFakeApi, json, MODELS } from './fake-api.ts';

async function renderAt(path: string) {
  const { App, router } = createApp({ history: createMemoryHistory({ initialEntries: [path] }) });
  await act(() => router.load());
  render(<App />);
  return router;
}
const dock = () => screen.getByRole('navigation', { name: '程序坞' });
/** 程序坞里现在看得见的 AI，按顺序 */
const names = () =>
  [...dock().querySelectorAll('[data-dock-ai] button')].map(
    (button) => button.getAttribute('aria-label')?.split('：')[0] ?? '',
  );
function transfer() {
  const data = new Map<string, string>();
  return {
    data,
    dataTransfer: {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      get types() {
        return [...data.keys()];
      },
      setDragImage: () => undefined,
      effectAllowed: 'all',
      dropEffect: 'none',
    },
  };
}
const frame = () => act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(null))));

/** 三个能聊的 AI，程序坞里默认都放着 */
const install = () =>
  installFakeApi({
    signedIn: true,
    extra: (method, path) =>
      method === 'GET' && path === '/agent/v1/models'
        ? json(200, {
            models: [
              ...MODELS,
              { ...MODELS[0], key: 'gpt', name: 'GPT', vendor: 'OpenAI', mono: 'GP' },
              { ...MODELS[0], key: 'kimi', name: 'Kimi', vendor: '月之暗面', mono: 'Ki' },
            ],
          })
        : undefined,
  });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('程序坞里拖 AI', () => {
  it('拿起第一个：原来那格不见了；放到最后：换了位置', async () => {
    install();
    await renderAt('/');
    await waitFor(() => expect(names().length).toBeGreaterThan(1));
    const before = names();
    const first = dock().querySelector<HTMLElement>('[data-dock-ai]')!;
    const { dataTransfer } = transfer();
    fireEvent.dragStart(first, { dataTransfer });
    await frame();
    expect(names()).toEqual(before.slice(1));
    const list = within(dock()).getAllByRole('list')[0]!;
    fireEvent.dragOver(list, { dataTransfer, clientX: 9999 });
    fireEvent.drop(list, { dataTransfer, clientX: 9999 });
    fireEvent.dragEnd(first, { dataTransfer });
    await waitFor(() => expect(names()).toEqual([...before.slice(1), before[0]]));
  });

  it('拖出程序坞松手：拿走', async () => {
    install();
    await renderAt('/');
    await waitFor(() => expect(names().length).toBeGreaterThan(1));
    const before = names();
    const first = dock().querySelector<HTMLElement>('[data-dock-ai]')!;
    const { dataTransfer } = transfer();
    fireEvent.dragStart(first, { dataTransfer });
    await frame();
    fireEvent.dragEnd(first, { dataTransfer });
    await waitFor(() => expect(names()).toEqual(before.slice(1)));
  });
});
