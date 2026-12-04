// 私聊里的「云端派送」：派送出去的是一个任务，还是私聊这份会话的一轮（不另开会话），这一轮可以租云端机器；
// AI 在做别的时排着，做完接着开；不能作为插话送进别的一轮。在它的任务箱里接着说的那一轮也能租机器。
import { describe, expect, it } from 'vitest';
import type { TaskCard } from '@oasis/contracts/conversation';
import {
  event,
  fake,
  repo,
  dms,
  conversation,
  send,
  until,
  userMessageId,
  OWNER,
} from './support/turn-fixture.ts';

/** 让这一轮说一句、交出这些文件、做完 */
async function finish(runId: string, outputs: string[] = []) {
  fake.events.set(runId, [event(1, 'assistant_text', { text: '做好了' })]);
  Object.assign(fake.runs.get(runId)!, {
    status: 'succeeded',
    finishedAt: new Date().toISOString(),
    outputs: outputs.map((path) => ({ path, size: 10, sha256: 'a'.repeat(64) })),
  });
  await until(() => ![...repo.conversations.values()].some((row) => row.turn?.runId === runId));
}
const cards = () =>
  repo.messages.flatMap((m) => (m.kind === 'task' ? [m.data as unknown as TaskCard] : []));

describe('私聊里的「云端派送」', () => {
  it('私聊这份会话的一轮：在做时排着、不能插话，做完接着开（这一轮能租云端机器）；别的话照常', async () => {
    const home = (await send('聊聊这个季度的计划')).turn!.runId;
    const sent = await send('渲染一段动画', { dispatch: 'cloud' });
    expect(sent.messages[0]).toMatchObject({
      role: 'user',
      data: { dispatch: 'cloud', pending: true },
    });
    expect(fake.starts).toHaveLength(1);
    await expect(
      dms.steer({
        ownerId: OWNER,
        conversationId: conversation.id,
        messageId: userMessageId('渲染一段动画'),
        requestId: 'r',
      }),
    ).rejects.toMatchObject({ statusCode: 409, code: 'task_queued' });
    expect(fake.interjections).toHaveLength(0);

    await finish(home);
    const cloud = await until(() => fake.starts[1]);
    expect(cloud).toMatchObject({
      conversationId: conversation.id,
      continueFrom: home,
      cloud: true,
    });
    expect(String(cloud.prompt)).toContain('渲染一段动画');
    expect(String(cloud.prompt)).toContain('「云端派送」：重活放到租来的云端机器上做');
    await finish(String(cloud.runId), ['动画.mp4']);
    // 任务卡记在私聊上，不单记哪份会话
    expect(cards()).toMatchObject([{ runId: cloud.runId, status: 'done', via: 'cloud' }]);
    expect(cards()[0]).not.toHaveProperty('seat');

    // 不派到云端的话：这一轮不能租机器
    const plain = (await send('再聊聊')).turn!.runId;
    expect(fake.starts.find((start) => start.runId === plain)).toMatchObject({ cloud: false });
    await finish(plain);
    // 在这个云端任务的箱子里接着说：还是这个任务，这一轮也能租机器
    const box = repo.messages.find((m) => m.kind === 'task')!.id;
    const again = (await send('再渲染一版竖屏的', { box })).turn!.runId;
    expect(fake.starts.find((start) => start.runId === again)).toMatchObject({ cloud: true });
  });
});
