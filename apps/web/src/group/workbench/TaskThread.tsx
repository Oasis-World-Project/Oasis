// 任务弹窗里的「过程和对话」：这个任务里的每一句，按先后——你说的话（标着是派送时说的、在这个任务里说的、
// 还是在聊天里说的）、AI 的每一段（它说的、做的步骤、它问的问题：就在这里答）；在这里说的话 AI 正在做别的事时
// 先回的那几句也在这里（标着它在做别的事时回的）。底下一个只对这个任务说话的输入框，能带文件。在这里说的话带着
// 任务箱发出去：AI 的回答和之后的输出都留在箱子里。照原型 ㉕ ㉜。
import { ArrowUp, Plus } from 'lucide-react';
import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { AiBody } from '../../chat/AiMessage.tsx';
import { PendingFiles } from '../../chat/Attachments.tsx';
import { MessageText } from '../../chat/MessageText.tsx';
import { useAttachments } from '../../chat/use-attachments.ts';
import { ChatActionsContext } from '../../chat/use-chat-actions.ts';
import { actionsFor } from '../ai-actions.ts';
import { aiLook } from '../people.ts';
import { useRoom } from '../room.ts';
import type { RoomTask, ThreadEntry } from './tasks.ts';

const WHERE: Record<NonNullable<ThreadEntry['where']>, string> = {
  dispatch: '派送时说的',
  box: '在这个任务里说的',
  chat: '在聊天里说的',
};

/** 用户说的一句：靠右的深色气泡，下面写着在哪说的（群里不是我说的写上名字） */
function Said({ entry }: { entry: ThreadEntry }) {
  const { me } = useRoom();
  const { message, where } = entry;
  const who = message.authorId === me ? '' : `${message.displayName} `;
  return (
    <div className="flex flex-col items-end gap-1">
      {message.content && (
        <div className="bubble-out max-w-[78%] whitespace-pre-wrap break-words bg-accent px-4 py-2.5 text-[14px] leading-[1.6] text-on-accent">
          <MessageText content={message.content} />
        </div>
      )}
      <span className="px-1 text-[11.5px] text-ink-muted">
        {who}
        {where ? WHERE[where] : ''}
      </span>
    </div>
  );
}

/** 只对这个任务说话的输入框：提问、补充细节、改要求，能带文件；做完的任务在这里再说一句就接着做 */
function BoxComposer({ task }: { task: RoomTask }) {
  const room = useRoom();
  const attachments = useAttachments();
  const [draft, setDraft] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const ids = attachments.files.flatMap((file) => (file.uploadId ? [file.uploadId] : []));
  const uploading = attachments.files.some((file) => file.status !== 'done');
  const canSend = draft.trim().length > 0 && !room.sending && !uploading;
  async function send() {
    if (!canSend || !task.box) return;
    const sent = await room.send(draft.trim(), [], {
      box: task.box,
      ...(ids.length ? { attachments: ids } : {}),
    });
    if (!sent) return;
    setDraft('');
    attachments.clear();
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // 中文输入法选字时按回车不发送
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }
  return (
    <form
      aria-label="在这个任务里说"
      className="flex flex-none flex-col gap-1 rounded-panel bg-glass-active px-2 py-1.5 shadow-edge-strong"
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <PendingFiles files={attachments.files} onRemove={attachments.remove} />
      {attachments.notice && (
        <p role="alert" className="m-0 px-2 text-xs text-danger">
          {attachments.notice}
        </p>
      )}
      <div className="flex items-end gap-1.5">
        <input
          ref={fileRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            attachments.add(event.target.files ?? []);
            event.target.value = '';
          }}
        />
        <button
          type="button"
          aria-label="加材料"
          onClick={() => fileRef.current?.click()}
          className="flex size-11 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-ink hover:bg-well"
        >
          <Plus size={18} aria-hidden="true" />
        </button>
        <textarea
          aria-label="在这个任务里说一句"
          rows={1}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={
            task.state === 'done'
              ? '做完了。再说一句，它就在这个任务里接着做'
              : '在这个任务里说：提问、补充细节、改要求'
          }
          className="max-h-32 min-h-11 min-w-0 flex-1 resize-none border-0 bg-transparent px-1 py-3 text-[14.5px] leading-[1.4] text-ink outline-none [font:inherit] placeholder:text-ink-muted"
        />
        <button
          type="submit"
          aria-label="发送"
          disabled={!canSend}
          className="flex size-11 flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-accent text-on-accent disabled:cursor-not-allowed disabled:opacity-45"
        >
          <ArrowUp size={19} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
    </form>
  );
}

export function TaskThread({ task }: { task: RoomTask }) {
  const room = useRoom();
  const { thread } = task;
  // 最后一句是 AI 说的：它上面的问卷还能答、任务单还能确认
  const lastAi = thread.at(-1)?.message.role === 'assistant' ? thread.at(-1)?.message.id : '';
  // 待办只在 AI 最新的那一段下面列一次（每一段都带着当时的待办）
  const newestAi = thread.findLast((entry) => entry.message.role === 'assistant')?.message.id;
  const actions = useMemo(
    () => new Map(task.ais.map((key) => [key, actionsFor(room, key, task.box)])),
    [task.ais, task.box, room],
  );
  const several = task.ais.length > 1;
  return (
    <>
      {thread.length > 0 ? (
        <div role="log" aria-label="过程和对话" className="flex flex-col gap-3">
          {thread.map((entry) => {
            const { message } = entry;
            if (message.role === 'user') return <Said key={message.id} entry={entry} />;
            const look = aiLook(room.models, message.authorId, message.displayName);
            // 在别处回的：只放它开头回的那几句（它手上那件事的过程不在这个任务里）
            if (entry.elsewhere) {
              const parts = message.data.parts ?? [];
              const end = parts.findIndex((part) => part.type !== 'text');
              const said = (end < 0 ? parts : parts.slice(0, end)).filter(
                (part) => part.type === 'text',
              );
              if (!said.length) return null;
              return (
                <div
                  key={`reply:${message.id}`}
                  className="flex min-w-0 flex-col items-start gap-1 text-[14px] leading-[1.6]"
                >
                  <AiBody
                    message={{ ...message, status: 'complete', data: { parts: said } }}
                    latest={false}
                    inTask
                    bubble={{
                      className: 'bubble-in shadow-bubble-edge',
                      style: {
                        background: `color-mix(in srgb, ${look.glow} 16%, var(--oasis-bubble))`,
                      },
                    }}
                  />
                  <span className="px-1 text-[11.5px] text-ink-muted">
                    {look.name} 在做别的事时回的
                  </span>
                </div>
              );
            }
            return (
              <div
                key={message.id}
                className="flex min-w-0 flex-col items-start gap-2 text-[14px] leading-[1.6]"
              >
                {several && <span className="px-1 text-xs text-ink-muted">{look.name}</span>}
                <ChatActionsContext.Provider
                  value={
                    actions.get(message.authorId) ?? actionsFor(room, message.authorId, task.box)
                  }
                >
                  <AiBody
                    message={
                      message.id === newestAi
                        ? message
                        : { ...message, data: { ...message.data, todos: undefined } }
                    }
                    latest={message.id === lastAi}
                    inTask
                    bubble={{
                      className: 'bubble-in shadow-bubble-edge',
                      style: {
                        background: `color-mix(in srgb, ${look.glow} 16%, var(--oasis-bubble))`,
                      },
                    }}
                  />
                </ChatActionsContext.Provider>
              </div>
            );
          })}
        </div>
      ) : (
        <p className="m-0 text-[13px] text-ink-muted">{task.note}。还没有可以看的步骤。</p>
      )}
      {task.box && <BoxComposer task={task} />}
    </>
  );
}
