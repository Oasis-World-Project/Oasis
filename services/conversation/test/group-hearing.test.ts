// 交给 AI 的群聊：@ 写在话里的照原样；更早的话、让它接着做这类 @ 不在话里的，写在说话人后面。
import { describe, expect, it } from 'vitest';
import { hearingText, type Heard, type Roster } from '../src/service/group-hearing.ts';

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
});
