// 用户电脑上的执行器：那台电脑没连上时报 device_offline，说清是谁的电脑。
import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { createDeviceHub } from '../src/executor/device.ts';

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
});
