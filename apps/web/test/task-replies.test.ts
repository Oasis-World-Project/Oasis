// 任务箱里说的话，AI 正在做别的事时先回的那一段：也放进这个任务的「过程和对话」里（标着在别处回的），
// 它手上那件事的过程不算进这个任务（用户 2026-12-05 定：AI 先回再接着做）。
import { describe, expect, it } from 'vitest';
import type { GroupMessage } from '@oasis/contracts/group';
import { tasksOf } from '../src/group/workbench/tasks.ts';
import { aiSays, card, friend, id, oldRun, run, said, step } from './group-messages.ts';

describe('在别处回的话', () => {
  it('在任务箱里说的话，AI 正在做别的事时先回的那一段：也放进这个任务里（标着在别处回的），不算这个任务的过程', () => {
    const asked = said(3, friend, '标题再大一点', { box: id });
    const reply = aiSays(4, run, [{ type: 'text', text: '收到，手上这件做完就改' }, step('9')], {
      data: { runId: run, replyTo: asked.id, parts: [{ type: 'text', text: '收到' }, step('9')] },
    });
    const tasks = tasksOf([
      { ...card(1, oldRun), id } as GroupMessage,
      aiSays(2, oldRun, [step('1')]),
      asked,
      reply,
    ]);
    const boxed = tasks.find((task) => task.box === id)!;
    expect(boxed.thread.map((entry) => [entry.message.id, entry.where, entry.elsewhere])).toEqual([
      [tasks[0]!.thread[0]!.message.id, undefined, undefined],
      [asked.id, 'box', undefined],
      [reply.id, undefined, true],
    ]);
    // 它手上那件事的步骤不算进这个任务
    expect(boxed.parts).toHaveLength(1);
  });
});
