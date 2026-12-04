// 桌面版的更新：下好了才弹窗；「现在更新」交给桌面版装（有任务在做时它不装，弹窗里写明）；「下次再说」同一个
// 版本不再弹；浏览器里、旧版桌面版什么也不做。
import type { DesktopUpdate, OasisDesktop } from '@oasis/contracts/desktop';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { DesktopUpdatePrompt } from '../src/desktop/DesktopUpdate.tsx';

/** 假的桌面版：现在的更新情况由测试改；记着点没点「现在更新」 */
function fakeDesktop(initial: DesktopUpdate, installs = true) {
  const state = { update: initial, installed: 0 };
  (globalThis as { oasisDesktop?: Partial<OasisDesktop> }).oasisDesktop = {
    update: async () => ({ ...state.update }),
    installUpdate: async () => {
      if (!installs || state.update.status !== 'ready') return false;
      state.installed += 1;
      return true;
    },
  };
  return state;
}

afterEach(() => {
  cleanup();
  delete (globalThis as { oasisDesktop?: unknown }).oasisDesktop;
  localStorage.clear();
});

describe('桌面版的更新', () => {
  it('还在下：不弹；下好了弹窗，点「现在更新」交给桌面版装', async () => {
    const desktop = fakeDesktop({ version: '0.1.7', status: 'downloading', next: '0.1.9' });
    render(<DesktopUpdatePrompt pollMs={20} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
    desktop.update = { version: '0.1.7', status: 'ready', next: '0.1.9' };
    const dialog = await screen.findByRole('dialog', { name: '桌面版有新版本' });
    expect(dialog.textContent).toContain('桌面版 0.1.9 已经下好（现在是 0.1.7）');
    fireEvent.click(screen.getByRole('button', { name: '现在更新' }));
    await waitFor(() => expect(desktop.installed).toBe(1));
  });

  it('有任务在做：写明做完再更新，「现在更新」点不了；「下次再说」同一个版本不再弹，新的版本再弹', async () => {
    const desktop = fakeDesktop({ version: '0.1.7', status: 'busy', next: '0.1.9' });
    render(<DesktopUpdatePrompt pollMs={20} />);
    expect(await screen.findByText('这台电脑上有任务在做，做完再更新。')).toBeTruthy();
    expect((screen.getByRole('button', { name: '现在更新' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    fireEvent.click(screen.getByRole('button', { name: '下次再说' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    desktop.update = { version: '0.1.7', status: 'ready', next: '0.1.9' };
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(screen.queryByRole('dialog')).toBeNull();
    desktop.update = { version: '0.1.7', status: 'ready', next: '0.1.10' };
    expect(await screen.findByRole('dialog', { name: '桌面版有新版本' })).toBeTruthy();
  });

  it('浏览器里、旧版桌面版（没有更新的能力）：什么也不做', async () => {
    (globalThis as { oasisDesktop?: Partial<OasisDesktop> }).oasisDesktop = {};
    render(<DesktopUpdatePrompt pollMs={20} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
