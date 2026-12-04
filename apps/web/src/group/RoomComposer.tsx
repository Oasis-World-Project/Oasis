// 聊天页的输入框（群、好友、和 AI 的私聊同一个）。照原型 ②③：框里先是要发的文件、引用的群文件，再是输入，
// 下面一排是「＋」「@」、这段对话在哪干活、手动 / 自动、联网搜索，最右是发送。
// 群里：上面一行是谁在忙（点它去工作台看）；「＋」里云端派送、上传文件、引用工作台里的文件；打「@」或点「@」
// 弹出「召唤谁来回答」，挑了谁就在话里光标处写上「@谁 」（标亮），发出去时按话里的名字认出 @ 了谁。和 AI 的私聊：上面是等你点的确认卡和送不进去、还排着的话；它在干活时说的话马上送到、它先回，框里没字时
// 发送键就是停下。
// 和好友的私聊：没有「@」，「＋」就是发文件。和 AI 的私聊：「＋」里是「云端派送」和上传文件。
// 「云端派送」只管这一句：发出去就关上。
import type { Dispatch, Mention } from '@oasis/contracts/conversation';
import { ArrowUp, AtSign, Plus, Square, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from 'react';
import { confirmTurn, saveGroupHome, saveSetup } from '../api/queries.ts';
import { PendingFiles } from '../chat/Attachments.tsx';
import { ConfirmationCards } from '../chat/ConfirmationCards.tsx';
import { ViaTag } from '../chat/dispatch.tsx';
import { badgeOf, baseName } from '../chat/files.ts';
import { HomeBar, type Home } from '../chat/HomeBar.tsx';
import { QueuedMessages } from '../chat/QueuedMessages.tsx';
import type { useAttachments } from '../chat/use-attachments.ts';
import { useChatActions } from '../chat/use-chat-actions.ts';
import { WebToggle } from '../chat/WebToggle.tsx';
import { BusyLine, PlusMenu, ROUND } from './ComposerMenus.tsx';
import { MentionPicker } from './MentionPicker.tsx';
import { mentionsIn, splitMentions } from './mention-text.ts';
import { aiLook, working } from './people.ts';
import { mentionNames, mentionText, useRoom } from './room.ts';
import { VaultEmpty } from './Vault.tsx';

/** 输入框和它后面标亮 @ 的那一层：字号、行高、换行一模一样，字才对得齐 */
const TEXT =
  'col-start-1 row-start-1 m-0 min-h-8 w-full min-w-0 border-0 px-0 py-1 text-[15px] leading-normal whitespace-pre-wrap break-words';

/**
 * 输入框上面：我叫的那一轮在等我点的确认卡（和 AI 的私聊、群里都有）；和 AI 的私聊里还有送不进去、排着的话
 * （拿回来改的放回输入框）
 */
function DmQueue({ onEdit }: { onEdit: (text: string) => void }) {
  const room = useRoom();
  const { group } = room;
  const queued = useMemo(
    // 送不进去、还排着的话（送进去让 AI 回过了、排着单开一轮的在聊天里）
    () => group.messages.filter((m) => m.kind === 'text' && m.data.pending && !m.data.interjection),
    [group.messages],
  );
  if (!group.confirmations.length && !queued.length) return null;
  return (
    <div className="mb-2 flex flex-col gap-2">
      <ConfirmationCards
        decide={(id, decision) => confirmTurn(group, id, decision)}
        cards={group.confirmations}
        messages={group.messages}
        onDecided={() => void room.refresh()}
      />
      {group.kind === 'dm' && <QueuedMessages messages={queued} onEdit={onEdit} />}
    </div>
  );
}

/** 和 AI 的私聊：它在干活、框里没字时，发送键换成停下 */
function StopButton() {
  const actions = useChatActions();
  return (
    <button
      type="button"
      aria-label="停下"
      title="停下这一轮：已经做出来的留着，说「继续」接着做"
      disabled={actions.busy !== null}
      onClick={() => void actions.stop()}
      className="flex size-11 cursor-pointer items-center justify-center rounded-full border-0 bg-solid text-on-solid disabled:cursor-not-allowed disabled:opacity-45"
    >
      <Square size={15} fill="currentColor" aria-hidden="true" />
    </button>
  );
}

/** 聊天页能对输入框做的事 */
export interface ComposerHandle {
  /** 把一段话放回输入框，排在已经写的前面 */
  putBack: (text: string) => void;
  /** 在光标处写上「@谁 」 */
  mention: (mention: Mention) => void;
}

export function RoomComposer({
  inputRef,
  hint,
  onSent,
  handle,
  attachments,
  refs,
  onRefs,
}: {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** 卡片要求的提示（如「说说要改哪里」） */
  hint: string | null;
  /** 给聊天页的手柄：把一段话放回输入框（编辑我的最后一句） */
  handle: Ref<ComposerHandle>;
  /** 发出去了：提示清掉 */
  onSent: () => void;
  /** 要发的文件（拖进聊天窗的也加在这里） */
  attachments: ReturnType<typeof useAttachments>;
  /** 引用着的群文件（路径） */
  refs: string[];
  onRefs: (next: string[]) => void;
}) {
  const room = useRoom();
  const fileRef = useRef<HTMLInputElement>(null);
  // 引用了文件以后（弹层里挑的、工作台上点的）光标回到输入框
  useEffect(() => {
    if (refs.length) inputRef.current?.focus();
  }, [refs, inputRef]);
  const { group, sending, models, me } = room;
  const scene = group.kind;
  const ai = scene === 'dm' ? group.ais[0] : undefined;
  const turnActive = Boolean(ai?.runId);
  const [draft, setDraft] = useState('');
  /** 能 @ 的名字（只有群里有）和话里 @ 了谁 */
  const names = useMemo(() => mentionNames({ group, models, me }), [group, models, me]);
  const mentions = useMemo(() => mentionsIn(draft, names), [draft, names]);
  /** 打了一个 @ 弹出来的「召唤谁」：那个 @ 在第几个字（挑了谁就换成「@谁 」） */
  const typedAt = useRef<number | null>(null);
  /** 改了草稿以后光标放到哪 */
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const at = caret.current;
    const input = inputRef.current;
    if (at === null || !input) return;
    caret.current = null;
    input.focus();
    input.setSelectionRange(at, at);
  }, [draft, inputRef]);
  /** 这句话要不要派送出去（本地、云端）：派送的才是任务 */
  const [dispatch, setDispatch] = useState<Dispatch | null>(null);
  const [open, setOpen] = useState<'mention' | 'plus' | null>(null);
  const locked = sending;
  // 弹层贴着输入框的上沿：上面有「谁在忙」那一行时盖住它，没有时就在输入框上面
  const anchor =
    scene === 'group' && group.ais.some(working)
      ? 'bottom-[calc(100%-34px)]'
      : 'bottom-[calc(100%+4px)]';
  const hasFiles = attachments.ids.length > 0 || attachments.files.length > 0;
  /** 把一段话放回输入框（编辑排着的一句、编辑我的最后一句）：排在已经写的前面 */
  const putBack = useCallback(
    (text: string) => {
      setDraft((current) => (current.trim() ? `${text}\n${current}` : text));
      inputRef.current?.focus();
    },
    [inputRef],
  );
  /** 在打的那个 @ 上（没有就在光标处）写上「@谁 」 */
  const write = useCallback(
    (mention: Mention) => {
      const text = `@${mentionText({ group, models }, mention)} `;
      const input = inputRef.current;
      const at = typedAt.current;
      typedAt.current = null;
      const [start, end] =
        at !== null && draft[at] === '@'
          ? [at, at + 1]
          : [input?.selectionStart ?? draft.length, input?.selectionEnd ?? draft.length];
      caret.current = start + text.length;
      setDraft(draft.slice(0, start) + text + draft.slice(end));
    },
    [draft, group, models, inputRef],
  );
  useImperativeHandle(handle, () => ({ putBack, mention: write }), [putBack, write]);
  const hasText = draft.trim().length > 0;
  const canSend =
    !locked &&
    !attachments.uploading &&
    !attachments.failed &&
    // 和 AI 的私聊：一句话要有字（它在做时带的文件马上放进它的工作目录）
    (scene === 'dm' ? hasText : hasText || attachments.ids.length > 0 || refs.length > 0);
  // AI 干活的地方：私聊是这段私聊的，群里是群的（建群的人定，别人只能看）
  const home: Home | undefined = group.home
    ? {
        id: group.id,
        setup: group.home,
        others: scene !== 'dm' && !room.owner,
        save: (next) =>
          scene === 'dm'
            ? saveSetup(group.id, next)
            : room.act(() => saveGroupHome(group.id, next)),
        onSaved: () => void room.refresh(),
      }
    : undefined;

  async function send() {
    if (!canSend) return;
    const sent = await room.send(draft.trim(), mentions, {
      attachments: attachments.ids,
      refs,
      ...(dispatch ? { dispatch } : {}),
    });
    if (sent) {
      setDraft('');
      setDispatch(null);
      onSent();
      onRefs([]);
      attachments.clear();
    }
  }
  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    // 中文输入法选字时按回车不发送
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }
  function pick(mention: Mention) {
    write(mention);
    setOpen(null);
  }
  const upload = () => {
    setOpen(null);
    fileRef.current?.click();
  };
  const placeholder = sending
    ? '发送中…'
    : dispatch
      ? '说说要做什么'
      : hint
        ? hint
        : scene === 'dm'
          ? turnActive
            ? hasFiles
              ? '它在做：文件马上放进它的工作目录，它先回你'
              : '它在做：你说的话马上送到，它先回你'
            : hasFiles
              ? '说说要拿这些文件做什么'
              : '说点什么'
          : group.ais.length
            ? '说点什么，或者 @ 一个 AI'
            : '说点什么';

  return (
    <footer className="relative flex flex-col px-[18px] pb-[18px] pt-1">
      <VaultEmpty />
      {scene === 'group' && <BusyLine />}
      {scene !== 'direct' && <DmQueue onEdit={putBack} />}
      {open === 'mention' && (
        <MentionPicker
          anchor={anchor}
          onPick={pick}
          onClose={() => {
            typedAt.current = null;
            setOpen(null);
          }}
        />
      )}
      {open === 'plus' && (
        <PlusMenu
          anchor={anchor}
          refs={refs}
          dispatch={dispatch}
          onDispatch={setDispatch}
          onUpload={upload}
          onRef={(path) => {
            onRefs([...refs, path]);
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
        />
      )}
      <input
        ref={fileRef}
        type="file"
        multiple
        hidden
        aria-label="选择要发的文件"
        onChange={(event) => {
          attachments.add(event.target.files ?? []);
          event.target.value = '';
        }}
      />
      <div className="glass-composer flex flex-col gap-2 rounded-pop pb-2.5 pl-[18px] pr-3 pt-3">
        {(attachments.files.length > 0 || refs.length > 0) && (
          <div className="flex flex-col gap-1.5">
            <PendingFiles files={attachments.files} onRemove={attachments.remove} />
            {attachments.notice && (
              <p role="alert" className="m-0 text-xs text-accent">
                {attachments.notice}
              </p>
            )}
            {refs.length > 0 && (
              <ul aria-label="引用的群文件" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
                {refs.map((path) => (
                  <li
                    key={path}
                    className="flex h-9 max-w-[240px] items-center gap-2 rounded-full bg-glass-strong pl-1.5 pr-1 shadow-edge-strong"
                  >
                    <span
                      aria-hidden="true"
                      className="flex size-6 shrink-0 items-center justify-center rounded-full bg-solid font-display text-[7.5px] font-medium text-on-solid"
                    >
                      {badgeOf(path)}
                    </span>
                    <span className="truncate text-[12.5px] font-medium">{baseName(path)}</span>
                    <button
                      type="button"
                      aria-label={`不引用 ${baseName(path)}`}
                      onClick={() => onRefs(refs.filter((item) => item !== path))}
                      className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-ink-muted hover:text-ink"
                    >
                      <X size={14} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="flex min-h-8 flex-wrap items-center gap-1.5">
          {dispatch && <ViaTag via={dispatch} tall />}
          {/* 后面一层照着同样的字排版，把认出来的 @ 标亮；输入框的字透明、只留光标，叠在它上面 */}
          <div className="grid max-h-40 min-w-0 flex-[1_1_200px] overflow-y-auto">
            <div aria-hidden="true" className={`${TEXT} pointer-events-none text-ink`}>
              {splitMentions(draft, names).map((piece, index) =>
                piece.mention ? (
                  <span
                    key={index}
                    className="rounded-[4px] bg-accent-tint text-accent-ink shadow-[0_0_0_2px_var(--color-accent-tint)]"
                  >
                    {piece.text}
                  </span>
                ) : (
                  piece.text
                ),
              )}
              {/* 最后一行是空行时也占住高度 */}
              {'\u200b'}
            </div>
            <textarea
              aria-label="消息"
              ref={inputRef}
              rows={1}
              value={draft}
              maxLength={scene === 'dm' ? 8000 : 4000}
              disabled={locked}
              autoFocus
              placeholder={placeholder}
              onKeyDown={onKeyDown}
              onPaste={(event) => {
                // 粘贴进来的文件（截图、复制的文件）加到要发的文件里
                if (event.clipboardData.files.length > 0) {
                  event.preventDefault();
                  attachments.add(event.clipboardData.files);
                }
              }}
              onChange={(event) => {
                let value = event.target.value;
                const at = (event.target.selectionStart ?? value.length) - 1;
                // 群里打一个 @（中文输入法打出来的全角 ＠ 也算）就弹出「召唤谁来回答」
                const typed =
                  names.length > 0 &&
                  value.length === draft.length + 1 &&
                  (value[at] === '@' || value[at] === '＠');
                if (typed && value[at] === '＠') {
                  value = `${value.slice(0, at)}@${value.slice(at + 1)}`;
                  caret.current = at + 1;
                }
                setDraft(value);
                if (typed) {
                  typedAt.current = at;
                  setOpen('mention');
                }
              }}
              className={`${TEXT} resize-none overflow-hidden bg-transparent text-transparent caret-ink outline-none placeholder:text-ink-muted selection:bg-accent-tint`}
            />
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-label={scene === 'direct' ? '发文件' : '更多'}
            aria-expanded={scene === 'direct' ? undefined : open === 'plus'}
            disabled={locked}
            onClick={() =>
              scene === 'direct' ? upload() : setOpen(open === 'plus' ? null : 'plus')
            }
            className={`${ROUND} ${open === 'plus' ? 'bg-glass-active' : 'bg-transparent'}`}
          >
            <Plus size={18} strokeWidth={1.9} aria-hidden="true" />
          </button>
          {scene === 'group' && (
            <button
              type="button"
              aria-label="召唤某个 AI 或某人"
              aria-expanded={open === 'mention'}
              onClick={() => setOpen(open === 'mention' ? null : 'mention')}
              className={`${ROUND} ${open === 'mention' ? 'bg-glass-active' : 'bg-transparent'}`}
            >
              <AtSign size={19} strokeWidth={1.8} aria-hidden="true" />
            </button>
          )}
          {home && (
            <>
              <WebToggle home={home} />
              <HomeBar
                home={home}
                name={ai ? aiLook(room.models, ai.key, group.title).name : group.title}
                fresh={ai ? group.messages.length === 0 && !turnActive : group.homeUnset === true}
                turnActive={ai ? turnActive : group.ais.some((item) => item.runId)}
              />
            </>
          )}
          <span className="flex-1" />
          {scene === 'dm' && turnActive && !hasText ? (
            <StopButton />
          ) : (
            <button
              type="button"
              aria-label={dispatch ? '派送' : '发送'}
              disabled={!canSend}
              onClick={() => void send()}
              className="flex size-11 cursor-pointer items-center justify-center rounded-full border-0 bg-accent text-on-accent shadow-accent disabled:cursor-not-allowed disabled:opacity-45 disabled:shadow-none"
            >
              <ArrowUp size={19} strokeWidth={2.2} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </footer>
  );
}
