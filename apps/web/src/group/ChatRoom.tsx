// 聊天页：群、和一个好友的私聊、和一个 AI 的私聊是同一页。左边聊天窗（页头、消息、输入框）；群的右边还有
// 工作台（收起、展开、拉宽），私聊没有工作台。整屏是这个群的光。点开一个任务弹出它的窗；和 AI 的私聊里点
// 任务交的文件弹出预览。照原型 ②。
import type { Mention } from '@oasis/contracts/conversation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useContext, useMemo, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { meQuery } from '../api/queries.ts';
import { useModelMap } from '../api/use-model-map.ts';
import { FilePreview } from '../chat/FilePreview.tsx';
import { useAttachments } from '../chat/use-attachments.ts';
import { BackdropContext } from '../ui/backdrop.ts';
import { ChatActionsContext } from '../chat/use-chat-actions.ts';
import { actionsFor } from './ai-actions.ts';
import { RoomComposer, type ComposerHandle } from './RoomComposer.tsx';
import { RoomHeader } from './RoomHeader.tsx';
import { RoomMessages } from './RoomMessages.tsx';
import { RoomContext, type Bench, type Room } from './room.ts';
import { Stage } from './Stage.tsx';
import { useGroupRoom } from './use-group-room.ts';
import { useVault, VaultDialog } from './Vault.tsx';
import { previewOf } from './workbench/files.tsx';
import { TaskDialog } from './workbench/TaskDialog.tsx';
import { useWorkbench } from './workbench/use-workbench.ts';
import { useWorkplace } from './use-workplace.ts';
import { Workbench } from './workbench/Workbench.tsx';

const WINDOW = 'glass-window box-border flex min-w-0 flex-col rounded-window';
/** 聊天窗的宽度跟着工作台变：收起时最宽，拉宽工作台时收窄（照原型的三种比例） */
const CHAT_WIDTH = {
  collapsed: 'flex-[1_1_560px]',
  open: 'flex-[1.1_1_480px]',
  wide: 'max-w-[500px] flex-[1_1_380px]',
};

type Kind = 'group' | 'direct' | 'dm';
/** 这个房间不在了时写在页面上的话 */
const GONE: Record<Kind, string> = {
  group: '这个群已解散，或你已不在群里。',
  direct: '这个聊天不在了：你们已经不是好友。',
  dm: '这段私聊已经删掉了。',
};

export function ChatRoom({
  id,
  kind = 'group',
  task,
}: {
  id: string;
  /** 从哪个入口进来的：还没连上时页面上的话按它写 */
  kind?: Kind;
  /** 进来就弹出这个任务的窗（从画布的「看过程」来） */
  task?: string;
}) {
  const state = useGroupRoom(id, GONE[kind]);
  const { group, error } = state;
  const me = useQuery(meQuery);
  const models = useModelMap();
  const queryClient = useQueryClient();
  /** 输入框里引用着的群文件（路径） */
  const [refs, setRefs] = useState<string[]>([]);
  const workbench = useWorkbench(group, task);
  const { files, tasks, openFile, openTasks } = workbench;
  const bench = useMemo<Bench>(
    () => ({
      files,
      tasks,
      openFile,
      openTasks,
      quote: (path) => setRefs((list) => (list.includes(path) ? list : [...list, path])),
    }),
    [files, tasks, openFile, openTasks],
  );
  // 点开的那个任务：按任务箱找，也认它做过的任何一轮（在箱子里接着说会多出新的一轮，弹窗不能因此关掉）
  const opened = workbench.focus;
  const focused =
    opened === undefined
      ? undefined
      : tasks.find(
          (item) => item.box === opened || item.runId === opened || item.runs?.includes(opened),
        );
  /** 和 AI 的私聊里点开的文件：弹出预览 */
  const popup = workbench.current;
  const { vault, ...vaultWindow } = useVault(group);
  const backdrop = useContext(BackdropContext);
  const myId = me.data?.id;
  const { online, busy, sending, act, send } = state;
  const input = useRef<HTMLTextAreaElement>(null);
  /** 卡片要求的提示（如「说说要改哪里」）：显示在输入框里，发出去后清掉 */
  const [hint, setHint] = useState<string | null>(null);
  const focus = useCallback((next?: string) => {
    setHint(next ?? null);
    input.current?.focus();
  }, []);
  /** 输入框给出来的手柄：把一段话放回去 */
  const composer = useRef<ComposerHandle>(null);
  const putBack = useCallback((text: string) => composer.current?.putBack(text), []);
  /** 舞台卡片上的「@ 它」、让它接着做：在输入框光标处写上「@它 」 */
  const mention = useCallback((next: Mention) => composer.current?.mention(next), []);
  /** 重新读一遍；私聊的列表、额度跟着变（发了话、开了新话题、换了地方） */
  const { refresh: reload } = state;
  const refresh = useCallback(async () => {
    // 读不回来不要紧：推送还连着，下一份照样会到
    await reload().catch(() => undefined);
    void queryClient.invalidateQueries({ queryKey: ['dms'] });
    void queryClient.invalidateQueries({ queryKey: ['wallet'] });
  }, [reload, queryClient]);
  const room = useMemo<Room | null>(
    () =>
      group && myId
        ? {
            group,
            me: myId,
            owner: group.ownerId === myId,
            models,
            online,
            busy,
            sending,
            act,
            refresh,
            send,
            mention,
            refill: putBack,
            focus,
            bench,
            vault,
          }
        : null,
    [
      group,
      myId,
      models,
      online,
      busy,
      sending,
      act,
      refresh,
      send,
      mention,
      putBack,
      focus,
      bench,
      vault,
    ],
  );
  const scene = group?.kind ?? kind;
  const roomKind = group?.kind;
  const roomId = group?.id;
  const workplace = useWorkplace(
    roomId && (roomKind === 'dm' || roomKind === 'group')
      ? { kind: roomKind, id: roomId }
      : undefined,
  );
  // 和 AI 的私聊只有它一个 AI：输入框上面排着的话、问卷的回答、「继续」都是对它说
  const dmActions = useMemo(
    () =>
      room && room.group.kind === 'dm' ? actionsFor(room, room.group.ais[0]?.key ?? '') : null,
    [room],
  );

  // 文件拖进聊天窗就加到要发的文件里
  const attachments = useAttachments();
  const [dragging, setDragging] = useState(false);
  const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  const dropProps = {
    onDragOver: (event: DragEvent) => {
      if (!hasFiles(event) || sending) return;
      event.preventDefault();
      setDragging(true);
    },
    onDragLeave: (event: DragEvent) => {
      if (event.currentTarget === event.target) setDragging(false);
    },
    onDrop: (event: DragEvent) => {
      if (!hasFiles(event) || sending) return;
      event.preventDefault();
      setDragging(false);
      attachments.add(event.dataTransfer.files);
    },
  };

  const chat = room && (
    <section
      aria-label="聊天"
      className={`${WINDOW} relative ${CHAT_WIDTH[scene === 'group' ? workbench.mode : 'collapsed']} ${
        dragging ? 'outline-2 -outline-offset-8 outline-dashed outline-accent' : ''
      }`}
      {...dropProps}
    >
      <RoomHeader>{scene === 'group' && <Stage />}</RoomHeader>
      {error && (
        <p role="alert" className="m-0 px-7 pb-1 text-[13px] text-danger">
          {error}
        </p>
      )}
      <RoomMessages hasOlder={state.hasOlder} onOlder={() => void state.loadOlder()} />
      {workplace.state.status === 'preparing' && (
        <p role="status" className="m-0 px-7 pb-1 text-[13px] text-ink-muted">
          正在准备沙盒…
        </p>
      )}
      {workplace.state.status === 'failed' && (
        <p role="alert" className="m-0 flex items-center gap-2 px-7 pb-1 text-[13px] text-danger">
          沙盒没准备好：{workplace.state.reason}
          <button type="button" className="underline" onClick={workplace.retry}>
            重试
          </button>
        </p>
      )}
      <RoomComposer
        inputRef={input}
        hint={hint}
        handle={composer}
        onSent={() => setHint(null)}
        attachments={attachments}
        refs={refs}
        onRefs={setRefs}
      />
    </section>
  );
  return (
    <div className="-mx-1 -mt-2 flex min-h-0 flex-1 gap-[18px]">
      {/* 整屏换成这个群的光：挂在外壳最底下那一层，侧栏的玻璃透出来的也是它 */}
      {backdrop &&
        createPortal(
          <div
            aria-hidden="true"
            data-light={group?.options.light ?? 'coral'}
            className="oasis-room fixed inset-0"
          />,
          backdrop,
        )}
      {room ? (
        <RoomContext.Provider value={room}>
          {dmActions ? (
            <ChatActionsContext.Provider value={dmActions}>{chat}</ChatActionsContext.Provider>
          ) : (
            chat
          )}
          {scene === 'group' && <Workbench bench={workbench} />}
          {scene === 'dm' && popup && (
            <FilePreview
              file={previewOf(room.group, popup, files)}
              artifactId={popup.artifactId}
              onClose={() => workbench.closeFile(popup.path)}
            />
          )}
          {vaultWindow.shown && <VaultDialog onClose={vaultWindow.close} />}
          {focused && (
            <TaskDialog
              task={focused}
              onClose={() => workbench.setFocus(undefined)}
              onFile={openFile}
            />
          )}
        </RoomContext.Provider>
      ) : (
        <section
          aria-label="聊天"
          className={`${WINDOW} flex-1 items-center justify-center gap-3 p-8 text-sm text-ink-muted`}
        >
          {error ? (
            <p role="alert" className="m-0 text-danger">
              {error}
            </p>
          ) : (
            <p className="m-0">连接中…</p>
          )}
        </section>
      )}
    </div>
  );
}
