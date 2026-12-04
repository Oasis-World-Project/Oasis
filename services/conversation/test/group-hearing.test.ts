// 交给 AI 的群聊：@ 写在话里的照原样；更早的话、让它接着做这类 @ 不在话里的，写在说话人后面；别的 AI 的一段
// 连同它做的步骤、交的文件、算在哪个任务上；分工单写明各项给谁、到哪了。
import { describe, expect, it } from 'vitest';
import type { Heard } from '../src/repo/group-seats.ts';
import { hearingText, type Roster } from '../src/service/group-hearing.ts';

const roster: Roster = {
  title: '周末',
  ownerId: 'u1',
  members: [{ userId: 'u1', displayName: '阿杰' }],
  ais: [
    { key: 'doubao', name: '豆包', role: '' },
    { key: 'kun', name: '坤', role: '' },
  ],
};
const heard = (seq: number, content: string, keys: string[]): Heard => ({
  id: `m${seq}`,
  seq,
  authorKind: 'user',
  authorId: 'u1',
  name: '阿杰',
  content,
  createdAt: new Date('2026-12-02T03:00:00Z'),
  mentions: keys.map((key) => ({ kind: 'ai', key })),
  files: [],
});

describe('交给 AI 的群聊', () => {
  it('@ 写在话里的不再重复；不在话里的写在说话人后面', () => {
    const text = hearingText(
      [
        heard(1, '@豆包 你去做一个表格\n@坤 你去做一个模型', ['doubao', 'kun']),
        heard(2, '继续', ['kun']),
      ],
      roster,
      0,
      '轮到你了',
    );
    expect(text).toContain('阿杰（群主）：@豆包 你去做一个表格\n@坤 你去做一个模型');
    expect(text).toContain('阿杰（群主） @坤：继续');
  });

  it('别的 AI 的一段：说的话、每步一行（没成的写原因）、交了什么、算在哪个任务上、还在不在做；分工单各项给谁', () => {
    const work: Heard = {
      ...heard(3, '图表做到一半', []),
      authorKind: 'ai',
      authorId: 'kun',
      name: '坤',
      work: {
        steps: [
          { label: '读资料.md', status: 'done' },
          { label: '跑 python 画图', status: 'failed', detail: '缺 matplotlib' },
          { label: '装 matplotlib', status: 'running' },
        ],
        delivered: ['out/草稿.md'],
        streaming: true,
        failed: false,
        task: { title: '竞品图表', status: 'running' },
      },
    };
    const sheet: Heard = {
      ...heard(4, '分工单：竞品 A', []),
      authorKind: 'ai',
      authorId: 'doubao',
      name: '豆包',
      assign: {
        runId: '00000000-0000-4000-8000-000000000001',
        title: '竞品 A',
        status: 'open',
        items: [{ id: '1', key: 'kun', task: '做图表', after: [], status: 'running', runId: null }],
      },
    };
    const text = hearingText([work, sheet], roster, 0, '轮到你了');
    expect(text).toContain(
      [
        '坤（AI）：图表做到一半（这一段还在做，下面是到目前为止的）',
        '  做的步骤：',
        '  - 读资料.md',
        '  - 跑 python 画图（没成：缺 matplotlib）',
        '  - 装 matplotlib（在做）',
        '  交了：out/草稿.md',
        '  这一段算在任务「竞品图表」上（任务现在还在做）',
      ].join('\n'),
    );
    expect(text).toContain('豆包（AI）发了分工单「竞品 A」：第 1 项给 坤：做图表（在做）');
  });
});
