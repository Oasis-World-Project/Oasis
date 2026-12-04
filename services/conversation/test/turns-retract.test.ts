// 删掉我的最后一句（编辑也是先删）：这句话、AI 对它的回复、随它发的文件真删除，AI 的记忆退回这句话之前
//（harness 撤回那一轮），之后接着它之前的那一轮；任务卡和成果留着。不是最后一句、一轮还在做、
// 之前的记忆没存下来的删不了。派到云端的也是这份会话的一轮，一样能删。
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  conversation,
  deletedUploads,
  event,
  fake,
  remove,
  repo,
  run,
  send,
  until,
} from './support/turn-fixture.ts';

/** 说一句、等 AI 回完这一轮 */
async function turn(text: string, reply: string, extra: Parameters<typeof send>[1] = {}) {
  const runId = (await send(text, extra)).turn!.runId;
  fake.events.set(runId, [event(1, 'assistant_text', { text: reply })]);
  fake.runs.set(
    runId,
    run(runId, {
      conversationId: conversation.id,
      status: 'succeeded',
      finishedAt: new Date().toISOString(),
    }),
  );
  await until(async () => ((await repo.find(conversation.id))?.turn ? undefined : true));
  return runId;
}
const said = () => repo.messages.map((m) => m.content);

describe('删掉我的最后一句', () => {
  it('这句话、AI 的回复、随它发的文件一起删；撤回那一轮，下一句接着它之前的那一轮', async () => {
    const first = await turn('暗号是青柠', '记住了');
    const photo = randomUUID();
    const second = await turn('把暗号写进文件', '写好了', { attachments: [photo] });
    expect((await repo.find(conversation.id))?.lastRunId).toBe(second);

    fake.undoTo = first;
    await remove('把暗号写进文件');
    expect(fake.undone).toEqual([second]);
    expect(said()).toEqual(['暗号是青柠', '记住了']);
    expect(deletedUploads).toEqual([[photo]]);
    expect((await repo.find(conversation.id))?.lastRunId).toBe(first);

    await send('暗号是什么');
    expect(fake.starts.at(-1)).toMatchObject({ continueFrom: first });
  });

  it('删的是这份会话的第一句：下一句开新会话', async () => {
    await turn('做个网页', '做好了');
    await remove('做个网页');
    expect(said()).toEqual([]);
    expect((await repo.find(conversation.id))?.lastRunId).toBeNull();
    await send('重新说');
    expect(fake.starts.at(-1)).not.toHaveProperty('continueFrom');
  });

  it('删不了的：不是最后一句、派到云端的、之前的记忆没存下来的——什么都不动', async () => {
    await turn('第一句', '好');
    const second = await turn('第二句', '好的');
    await expect(remove('第一句')).rejects.toMatchObject({ statusCode: 409, code: 'not_last' });

    fake.undoError = { status: 409, code: 'session_version_gone', message: '没存下来' };
    await expect(remove('第二句')).rejects.toMatchObject({
      statusCode: 409,
      code: 'session_version_gone',
    });
    expect(said()).toEqual(['第一句', '好', '第二句', '好的']);
    expect((await repo.find(conversation.id))?.lastRunId).toBe(second);

    fake.undoError = undefined;
    // 派送出去的也是这份会话的一轮：一样撤回，它的任务箱跟着这句话一起删
    const cloud = await turn('渲染一段动画', '渲染好了', { dispatch: 'cloud' });
    expect(repo.messages.some((m) => m.kind === 'task')).toBe(true);
    fake.undoTo = second;
    await remove('渲染一段动画');
    expect(fake.undone).toContain(cloud);
    expect(repo.messages.some((m) => m.kind === 'task')).toBe(false);
    expect(said()).toEqual(['第一句', '好', '第二句', '好的']);
  });

  it('早先的云端任务（2026-12-02 前另开的会话）说的话不算 AI 对这句话的回复：留着', async () => {
    const first = await turn('第一句', '好');
    const second = await turn('第二句', '好的');
    // 那份会话挂在私聊下面，它说的话写在私聊里
    const old = randomUUID();
    const task = randomUUID();
    repo.conversations.set(task, {
      ...structuredClone(repo.conversations.get(conversation.id)!),
      id: task,
      kind: 'task',
      parentId: conversation.id,
      turn: null,
      lastRunId: old,
    });
    await repo.insertMessage({
      conversationId: conversation.id,
      authorKind: 'ai',
      authorId: 'deepseek',
      content: '海报在做了',
      status: 'complete',
      kind: 'text',
      data: { runId: old },
    });
    fake.undoTo = first;
    await remove('第二句');
    expect(fake.undone).toContain(second);
    expect(said()).toEqual(['第一句', '好', '海报在做了']);
  });
});
