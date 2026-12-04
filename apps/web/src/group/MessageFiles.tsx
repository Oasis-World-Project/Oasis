// 一句话下面带的东西：随它发的文件、引用的群文件，和「让 AI 改」时带上的成果。
import type { MessageArtifact, MessageAttachment } from '@oasis/contracts/conversation';
import type { GroupMessage } from '@oasis/contracts/group';
import { Link } from '@tanstack/react-router';
import { PencilLine } from 'lucide-react';
import { useState } from 'react';
import { groupAttachmentUrl } from '../api/queries.ts';
import { uploadUrl } from '../api/upload.ts';
import { FileChip } from '../chat/FileChip.tsx';
import { FilePreview, type PreviewFile } from '../chat/FilePreview.tsx';
import { uploadPath, useRoom } from './room.ts';
import { FilePill } from './workbench/files.tsx';

type TextMessage = Extract<GroupMessage, { kind: 'text' }>;

/**
 * 一句话带的文件、引用的群文件。群里发的文件就是群文件，点开在工作台看（看到的是现在最新的那一版）；
 * 私聊里文件只跟着这条消息，点开弹出预览。
 */
export function MessageFiles({ message, mine }: { message: TextMessage; mine: boolean }) {
  const { group } = useRoom();
  const [preview, setPreview] = useState<PreviewFile | null>(null);
  const attachments = message.data.attachments ?? [];
  const refs = message.data.refs ?? [];
  if (!attachments.length && !refs.length) return null;
  // 和好友的私聊里文件跟着这个聊天，和 AI 的私聊里是我自己传的
  const urlOf = (id: string, download?: boolean) =>
    group.kind === 'direct' ? groupAttachmentUrl(group.id, id, download) : uploadUrl(id, download);
  const toPreview = (file: MessageAttachment): PreviewFile => ({
    path: file.name,
    size: file.size,
    url: urlOf(file.id),
    downloadUrl: urlOf(file.id, true),
  });
  return (
    <>
      <ul
        aria-label="带的文件"
        className={`m-0 flex w-full max-w-[320px] list-none flex-col gap-1.5 p-0 ${mine ? 'items-end' : 'items-start'}`}
      >
        {group.kind !== 'group'
          ? attachments.map((file) => (
              <FileChip
                key={file.id}
                file={toPreview(file)}
                onOpen={() => setPreview(toPreview(file))}
              />
            ))
          : [
              ...attachments.map((file) => ({ path: uploadPath(file.name), name: file.name })),
              ...refs,
            ].map((file, index) => (
              <li key={index} className="flex max-w-full">
                <FilePill path={file.path} name={file.name} />
              </li>
            ))}
      </ul>
      {preview && <FilePreview file={preview} onClose={() => setPreview(null)} />}
    </>
  );
}

/** 「让 AI 改」时带上的成果：点开回到画布里的这份成果 */
export function RevisedArtifacts({ artifacts }: { artifacts: MessageArtifact[] }) {
  return (
    <ul aria-label="要改的成果" className="m-0 flex list-none flex-wrap justify-end gap-1.5 p-0">
      {artifacts.map((a) => (
        <li key={a.id}>
          <Link
            to="/canvas/artifacts/$artifactId"
            params={{ artifactId: a.id }}
            className="inline-flex h-8 items-center gap-1.5 rounded-full bg-glass-active px-3 text-[12.5px] text-ink no-underline shadow-edge-strong"
          >
            <PencilLine size={13} aria-hidden="true" />
            要改：{a.name}
          </Link>
        </li>
      ))}
    </ul>
  );
}
