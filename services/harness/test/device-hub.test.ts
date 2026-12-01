// 用户电脑上的执行器：那台电脑没连上时报 device_offline，说清是谁的电脑；电脑上的每个 dsh 进程一个号，
// 同一轮收掉重起时，旧进程迟到的「退出了」不会算到新进程头上。
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createDeviceHub } from '../src/executor/device.ts';

/** 假的桌面版连接：记下 harness 发来的，起 dsh 的请求马上答应 */
class FakeDesktop extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  sent: { type: string; id?: string; runId?: string }[] = [];
  send(raw: string) {
    const message = JSON.parse(raw) as { type: string; id?: string; runId?: string };
    this.sent.push(message);
    if (message.type === 'start')
      queueMicrotask(() => this.say({ type: 'reply', id: message.id, ok: true }));
  }
  say(message: Record<string, unknown>) {
    this.emit('message', JSON.stringify(message));
  }
  ping() {}
  terminate() {}
  close() {
    this.emit('close');
  }
}

describe('用户电脑上的执行器', () => {
  const hub = createDeviceHub({ logger: pino({ level: 'silent' }), paths: [] });
  const workplace = { kind: 'device' as const, deviceId: 'pc', folder: 'D:/项目' };

  it('自己的电脑没连上：叫他打开桌面版；群里别人用建群的人的电脑：说是建群的人的电脑', async () => {
    const owner = randomUUID();
    await expect(hub.executor(owner, workplace).check()).rejects.toMatchObject({
      statusCode: 409,
      code: 'device_offline',
      message: expect.stringContaining('你的电脑没连上 Oasis') as string,
    });
    await expect(hub.executor(owner, workplace, true).check()).rejects.toMatchObject({
      code: 'device_offline',
      message: expect.stringContaining('建群的人的电脑') as string,
    });
  });

  it('同一轮收掉重起：旧进程迟到的「退出了」不算到新进程头上；新进程退出时带着退出码', async () => {
    const owner = randomUUID();
    const desktop = new FakeDesktop();
    hub.attach(desktop as unknown as WebSocket, owner, 'pc');
    const executor = hub.executor(owner, workplace);
    const spec = { runId: randomUUID(), workspaceId: 'ws1', env: {}, files: [] };
    // 打开对话时备好的那个，和第一轮用同一个运行号
    const warm = await executor.start(spec);
    await warm.destroy();
    const fresh = await executor.start(spec);
    const [first, second] = desktop.sent.filter((m) => m.type === 'start').map((m) => m.runId);
    expect(first).not.toBe(second);
    expect(desktop.sent.find((m) => m.type === 'stop')?.runId).toBe(first);

    let ended = false;
    fresh.stdout.on('data', () => undefined);
    fresh.stdout.on('end', () => (ended = true));
    let stderr = '';
    fresh.stderr.on('data', (text: string) => (stderr += text));
    desktop.say({ type: 'exit', runId: first, code: null });
    desktop.say({ type: 'stdout', runId: second, data: '{"jsonrpc":"2.0"}\n' });
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toBe(false);
    desktop.say({ type: 'exit', runId: second, code: 1 });
    await new Promise((resolve) => setImmediate(resolve));
    expect(ended).toBe(true);
    expect(stderr).toContain('退出码 1');
    desktop.close();
  });
});
