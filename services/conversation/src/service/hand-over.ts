// 开一轮时交给 AI 的文件：用户随消息发的文件、「让 AI 改」的画布成果，
// 以及接在用户的话后面、告诉 AI 文件在哪的说明。
import type { ArtifactBody, ArtifactLookupResult } from '@oasis/contracts/canvas';
import type { Dispatch, MessageArtifact, MessageAttachment } from '@oasis/contracts/conversation';
import type { StartRunBody } from '@oasis/contracts/harness';

const sizeText = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** 之前话题做的成果拷进 materials/ 下的这个目录，再按话题文件夹分开 */
const CANVAS_DIR = 'canvas';

/**
 * 用户发的文件放进 materials/（同名加序号）。「让 AI 改」的成果是在这一轮的工作目录（workspaceId：画布里成果的
 * sessionId 记的就是它在哪个工作目录做的）里做的，就在 out/ 里直接改；别处做的，连同它用到的文件拷进
 * materials/canvas/<话题文件夹>/。
 */
export function handOver(
  attachments: MessageAttachment[],
  revising: ArtifactLookupResult | undefined,
  workspaceId: string | undefined,
): { materials: Required<StartRunBody>['materials']; note: string } {
  const used = new Set([CANVAS_DIR]);
  const uploads = attachments.map((file) => {
    let name = file.name;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${n}-${file.name}`;
    used.add(name.toLowerCase());
    return { uploadId: file.id, path: `materials/${name}`, size: file.size };
  });
  const copyOf = (a: ArtifactBody, path = a.path) =>
    `materials/${CANVAS_DIR}/${a.syncPath.split('/')[0]}/${path}`;
  // 应用说它的目录
  const shown = (a: ArtifactBody) => (a.application ? `${a.application.root}/` : a.path);
  const here = revising?.artifacts.filter((a) => a.sessionId === workspaceId) ?? [];
  const away = revising?.artifacts.filter((a) => a.sessionId !== workspaceId) ?? [];
  const notes = [
    uploads.length
      ? `随消息发来的文件，在工作目录里：${uploads.map((m) => `${m.path}（${sizeText(m.size)}）`).join('、')}`
      : '',
    here.length
      ? `要改的成果就在工作目录里，直接改：${here.map((a) => `out/${shown(a)}`).join('、')}`
      : '',
    away.length
      ? `要改的成果是之前的话题做的，已经连同它用到的文件拷进工作目录：${away.map((a) => copyOf(a, shown(a))).join('、')}；改好的放进 out/`
      : '',
  ].filter(Boolean);
  return {
    materials: [
      ...uploads.map(({ uploadId, path }) => ({ uploadId, path })),
      ...(revising?.files ?? [])
        .filter((file) => file.sessionId !== workspaceId)
        .map((file) => ({ artifactId: file.id, path: copyOf(file) })),
    ],
    note: notes.map((text) => `（${text}）`).join('\n'),
  };
}

/** AI 正在做时用户说的、要单开一轮来做的几种：送进这一轮让它先回时，话后面接的一句（只写事实） */
export const LATER_NOTE = {
  dispatch: '（用户把这句派成了一个新任务：要单开一轮来做，等你手上这件做完接着做。）',
  box: '（这句是用户点开另一个任务、在那个任务箱里说的：要单开一轮接着做那个任务，等你手上这件做完接着做。）',
  revise:
    '（用户要你改画布里的成果：要单开一轮来改，要改的文件那时交给你，等你手上这件做完接着做。）',
  files:
    '（用户随这句发了文件，现在放不进你正在做的这一轮：要单开一轮把文件交给你，等你手上这件做完接着做。）',
} as const;
export type Later = keyof typeof LATER_NOTE;

/**
 * AI 正在做（这一轮 turn）时用户说的这句要不要单开一轮：派送的新任务、让它改成果、在别的任务箱里说的（接着做
 * 那个任务）。别的话插一句就完
 */
export function laterOf(
  data: Record<string, unknown>,
  turn: { cardId?: string },
): Later | undefined {
  if (data.dispatch) return 'dispatch';
  if (Array.isArray(data.artifacts) && data.artifacts.length) return 'revise';
  if (typeof data.box === 'string' && data.box !== turn.cardId) return 'box';
  return undefined;
}

/**
 * AI 正在做时用户随一句话发的文件：放进这一轮的工作目录 materials/<这句话的编号>/ 下（和已有的文件不重名），
 * 接在话后面的说明写明在哪
 */
export function midTurnFiles(attachments: MessageAttachment[], messageId: string) {
  const dir = `materials/${messageId.slice(0, 8)}`;
  const used = new Set<string>();
  const files = attachments.map((file) => {
    let name = file.name;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${n}-${file.name}`;
    used.add(name.toLowerCase());
    return { uploadId: file.id, path: `${dir}/${name}`, size: file.size };
  });
  return {
    materials: files.map(({ uploadId, path }) => ({ uploadId, path })),
    note: `（随这句发来的文件已经放进工作目录：${files.map((f) => `${f.path}（${sizeText(f.size)}）`).join('、')}）`,
  };
}

/** 上一轮做的时候已经送进去过的话，单开一轮时前面接的一句 */
const HEARD_BEFORE =
  '（下面这句是你上一轮做的时候用户说的，当时已经交给过你；现在单开这一轮来做它。）';

/** 「云端派送」的那一轮，交给 AI 的话后面接的一句（做法在技能 cloud 里） */
export const CLOUD_NOTE =
  '（这件事用户选了「云端派送」：重活放到租来的云端机器上做，用 oasis-tool cloud，按这件事挑大小，做法见技能 cloud。）';

/**
 * 这一轮用户说的话（几句连起来）、带的文件、要改的画布成果；是不是派送出去的（哪一种、哪句话派的），
 * 是不是在哪个任务箱里说的
 */
export function gather(messages: { id: string; content: string; data: Record<string, unknown> }[]) {
  const sent = messages.find((m) => m.data.dispatch === 'local' || m.data.dispatch === 'cloud');
  const inBox = messages.find((m) => typeof m.data.box === 'string');
  return {
    // 上一轮做的时候已经作为插话交给过它（它回过了）、现在为它单开一轮的：写明，免得它当成新说的再回一遍
    text: messages
      .map((m) => (m.data.interjection ? `${HEARD_BEFORE}\n${m.content}` : m.content))
      .join('\n\n'),
    dispatch: sent ? { via: sent.data.dispatch as Dispatch, from: sent.id } : undefined,
    box: inBox ? (inBox.data.box as string) : undefined,
    attachments: messages.flatMap(
      (m) => (m.data as { attachments?: MessageAttachment[] }).attachments ?? [],
    ),
    revisingIds: [
      ...new Set(
        messages.flatMap((m) =>
          ((m.data as { artifacts?: MessageArtifact[] }).artifacts ?? []).map((a) => a.id),
        ),
      ),
    ],
  };
}

/**
 * 排着队的话里下一轮带走哪几句：派送的一句单开一轮（它是一个新任务）；别的从头数到「换了地方」为止——
 * 在同一个任务箱里说的连着的几句、或聊天里连着的几句一起交给 AI，剩下的等再下一轮
 */
export function nextBatch<M extends { data: Record<string, unknown> }>(pending: M[]): M[] {
  const [first] = pending;
  if (!first || first.data.dispatch) return pending.slice(0, 1);
  const end = pending.findIndex((m) => m.data.dispatch || m.data.box !== first.data.box);
  return end < 0 ? pending : pending.slice(0, end);
}

/** 用户的话后面接上说明 */
export const withNote = (text: string, note: string) => (note ? `${text}\n\n${note}` : text);
