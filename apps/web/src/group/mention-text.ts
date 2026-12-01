// @ 就写在话里：输入框里挑一个 AI 或成员，就在光标处写上「@名字 」，发出去时从话里按名字认出 @ 了谁
// （按出现的先后，和后台一个做完下一个接着做的顺序一样）。显示时按名字把「@名字」标亮。
import type { Mention } from '@oasis/contracts/conversation';

/** 一个能 @ 的名字 */
export interface MentionName {
  name: string;
  mention: Mention;
}

/** 话的一段：认出来的 @ 带着它 @ 的是谁 */
interface Piece {
  text: string;
  mention?: Mention;
}

const sameMention = (a: Mention, b: Mention) =>
  a.kind === b.kind &&
  (a.kind === 'all' ||
    (a.kind === 'ai' && b.kind === 'ai' && a.key === b.key) ||
    (a.kind === 'user' && b.kind === 'user' && a.userId === b.userId));

/** 再 @ 一个：已经 @ 过的不重复；@ 了全体 AI 就不用再单独 @ 某个 AI */
function addMention(list: Mention[], mention: Mention): Mention[] {
  if (list.some((item) => sameMention(item, mention))) return list;
  if (mention.kind === 'all') return [...list.filter((item) => item.kind !== 'ai'), mention];
  if (mention.kind === 'ai' && list.some((item) => item.kind === 'all')) return list;
  return [...list, mention];
}

/** 把一段话切开：「@名字」（名字长的优先，「@豆包Pro」不会认成「@豆包」）单独一段 */
export function splitMentions(text: string, names: MentionName[]): Piece[] {
  const longest = [...names].sort((a, b) => b.name.length - a.name.length);
  const pieces: Piece[] = [];
  let plain = 0;
  for (let at = text.indexOf('@'); at >= 0;) {
    const hit = longest.find((item) => item.name && text.startsWith(item.name, at + 1));
    if (!hit) {
      at = text.indexOf('@', at + 1);
      continue;
    }
    if (at > plain) pieces.push({ text: text.slice(plain, at) });
    const end = at + 1 + hit.name.length;
    pieces.push({ text: text.slice(at, end), mention: hit.mention });
    plain = end;
    at = text.indexOf('@', end);
  }
  if (plain < text.length) pieces.push({ text: text.slice(plain) });
  return pieces;
}

/** 话里 @ 了谁（按先后） */
export function mentionsIn(text: string, names: MentionName[]): Mention[] {
  return splitMentions(text, names).reduce<Mention[]>(
    (list, piece) => (piece.mention ? addMention(list, piece.mention) : list),
    [],
  );
}
