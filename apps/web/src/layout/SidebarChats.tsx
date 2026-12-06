// 侧栏里的群聊、私聊两段：标题行（去列表页；右边的箭头收起、展开下面的列表）和列表。
// 列表多了在这一段里滚（竖向滚动条），不把侧栏撑长。每一行右边的「⋯」是对这段聊天能做的事：
// 和 AI 的私聊是重命名、清空、删除；群主是重命名、清空、删除（解散群），成员只有退出群；好友的私聊只有清空。
// 清空、删除、退出先弹确认弹窗。
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import {
  ChevronDown,
  Ellipsis,
  Eraser,
  LogOut,
  Pencil,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useState, type FormEvent, type ReactNode } from 'react';
import {
  avatarUrl,
  clearRoom,
  deleteDm,
  deleteGroup,
  dmsQuery,
  friendsQuery,
  groupsQuery,
  meQuery,
  removeGroupMember,
  renameRoom,
} from '../api/queries.ts';
import { aiName, dmTitle, useModelMap } from '../api/use-model-map.ts';
import { CardButton, ConfirmDialog } from '../chat/parts.tsx';
import { AiGlyph, PersonAvatar } from '../ui/Avatar.tsx';
import { logoOf } from '../ui/ai-logos.ts';
import { Dialog } from '../ui/Dialog.tsx';
import { Popover } from '../ui/Popover.tsx';
import type { SidebarSection } from './use-sidebar-state.ts';

/** 侧栏里的一行。选中的底色两层各自加：一级入口用 nav-on，聊天列表里正开着的那个用 nav-here */
export const ITEM_BASE =
  'flex h-9 items-center rounded-item text-[13.5px] text-ink no-underline hover:bg-nav-on aria-[current=page]:font-semibold';
const CHAT_ITEM = `${ITEM_BASE} aria-[current=page]:bg-nav-here`;

/** 对一段聊天能做的一件事 */
type Action =
  | { kind: 'rename'; current: string; placeholder: string; required: boolean }
  | {
      kind: 'confirm';
      label: string;
      icon: LucideIcon;
      title: string;
      body?: string;
      /** 做完这段聊天就不在了：正开着它的话回到列表页 */
      leaves?: boolean;
      /** 点下去是删东西的：菜单里标成珊瑚色 */
      danger?: boolean;
      run: () => Promise<unknown>;
    };

interface Chat {
  id: string;
  name: string;
  avatar: ReactNode;
  link:
    | { to: '/dms/$conversationId'; params: { conversationId: string } }
    | { to: '/chats/$chatId'; params: { chatId: string } }
    | { to: '/groups/$groupId'; params: { groupId: string } };
  actions: Action[];
}

const SECTIONS: Record<SidebarSection, { name: string; empty: string; back: '/groups' | '/dms' }> =
  {
    group: { name: '群聊', empty: '还没有群', back: '/groups' },
    dm: { name: '私聊', empty: '还没有私聊', back: '/dms' },
  };

const clear = (id: string, title: string, body: string): Action => ({
  kind: 'confirm',
  label: '清空',
  icon: Eraser,
  title,
  body,
  run: () => clearRoom(id),
});

/** 这一段里的聊天，和每一段能做的事 */
function useChats(section: SidebarSection, open: boolean): Chat[] {
  const dms = useQuery({ ...dmsQuery, enabled: section === 'dm' });
  const groups = useQuery({ ...groupsQuery, enabled: section === 'group' });
  const friends = useQuery({ ...friendsQuery, enabled: section === 'dm' });
  const me = useQuery(meQuery).data?.id;
  const models = useModelMap();
  if (section === 'group')
    return (groups.data ?? []).map((group) => ({
      id: group.id,
      name: group.title,
      // 群：一个发着这个群的光的圆点
      avatar: (
        <span
          aria-hidden="true"
          data-light={group.light}
          className={`light-dot shrink-0 rounded-full ${open ? 'mx-[7px] size-3' : 'size-4'}`}
        />
      ),
      link: { to: '/groups/$groupId', params: { groupId: group.id } },
      actions:
        group.ownerId === me
          ? [
              { kind: 'rename', current: group.title, placeholder: '群名', required: true },
              clear(
                group.id,
                '清空这个群？',
                '所有人的聊天记录和 AI 的记忆都会清掉，成果留在画布。',
              ),
              {
                kind: 'confirm',
                label: '删除',
                icon: Trash2,
                title: '解散这个群？',
                body: '群的记录和任务都会删掉，成果留在画布。',
                leaves: true,
                danger: true,
                run: () => deleteGroup(group.id),
              },
            ]
          : me
            ? [
                {
                  kind: 'confirm',
                  label: '退出群',
                  icon: LogOut,
                  title: '退出这个群？',
                  leaves: true,
                  danger: true,
                  run: () => removeGroupMember(group.id, me),
                },
              ]
            : [],
    }));
  // 私聊：和 AI 的在前，和好友的（聊过的）在后
  return [
    ...(dms.data ?? []).map((dm): Chat => {
      const model = dm.modelKey ? models.get(dm.modelKey) : undefined;
      const name = dmTitle(models, dm);
      return {
        id: dm.id,
        name,
        avatar: model ? (
          // 线条版 logo，和上面一级入口的线条图标一致；放在 26px 宽的位置里，和真人头像对齐
          <span className="flex size-[26px] shrink-0 items-center justify-center">
            <AiGlyph mono={model.mono} logo={logoOf(model)} size={18} />
          </span>
        ) : (
          <PersonAvatar label={name} size={26} />
        ),
        link: { to: '/dms/$conversationId', params: { conversationId: dm.id } },
        actions: [
          {
            kind: 'rename',
            current: dm.customTitle ?? '',
            placeholder: aiName(models, dm),
            required: false,
          },
          clear(dm.id, '清空这段私聊？', '聊天记录和 AI 的记忆都会清掉，成果留在画布。'),
          {
            kind: 'confirm',
            label: '删除',
            icon: Trash2,
            title: '删除这段私聊？',
            body: '聊天、成果和 AI 的记忆都会删掉，不能恢复。',
            leaves: true,
            danger: true,
            run: () => deleteDm(dm.id),
          },
        ],
      };
    }),
    ...(friends.data?.friends ?? []).flatMap((friend): Chat[] =>
      friend.chatId
        ? [
            {
              id: friend.chatId,
              name: friend.profile.name,
              avatar: (
                <PersonAvatar
                  label={friend.profile.name}
                  size={26}
                  src={avatarUrl(friend.profile.id, friend.profile.avatarVersion)}
                />
              ),
              link: { to: '/chats/$chatId', params: { chatId: friend.chatId } },
              actions: [clear(friend.chatId, '清空聊天记录？', '你和对方看到的聊天记录都会清掉。')],
            },
          ]
        : [],
    ),
  ];
}

/** 重命名的弹窗：一个输入框，「取消」和「保存」；没存上把原因写在弹窗里 */
function RenameDialog({
  action,
  onSave,
  onClose,
}: {
  action: Extract<Action, { kind: 'rename' }>;
  onSave: (title: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(action.current);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    onSave(title.trim()).then(onClose, (err: unknown) => {
      setError(err instanceof Error ? err.message : '没存上，请重试');
      setBusy(false);
    });
  };
  return (
    <Dialog
      label="重命名"
      place="center"
      onClose={onClose}
      closeOnOutside={false}
      className="glass-pop w-[400px] p-6"
    >
      <form onSubmit={save} className="flex flex-col gap-3">
        <h2 className="m-0 text-[17px] font-medium leading-snug">重命名</h2>
        <input
          aria-label="名字"
          value={title}
          maxLength={40}
          autoFocus
          placeholder={action.placeholder}
          onChange={(event) => setTitle(event.target.value)}
          onFocus={(event) => event.target.select()}
          className="h-11 min-w-0 rounded-full border-0 bg-glass-active px-[18px] text-[15px] text-ink shadow-edge-strong"
        />
        {error && (
          <p role="alert" className="m-0 text-[13px] text-danger">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <CardButton onClick={onClose}>取消</CardButton>
          <button
            disabled={busy || (action.required && !title.trim())}
            className="h-10 cursor-pointer rounded-full border-0 bg-accent px-4 text-[13.5px] font-medium text-on-accent disabled:cursor-not-allowed disabled:opacity-45"
          >
            保存
          </button>
        </div>
      </form>
    </Dialog>
  );
}

const MENU_ITEM =
  'flex h-10 cursor-pointer items-center gap-2.5 rounded-[14px] border-0 bg-transparent px-3 text-left text-sm hover:bg-nav-here';
/** 菜单一项的高度和上下的留白：算菜单放在按钮下面还是上面 */
const MENU_ROW = 42;
const MENU_PAD = 16;

/** 列表里的一行：点进这段聊天；侧栏展开时右边有「⋯」 */
function ChatRow({ chat, open, back }: { chat: Chat; open: boolean; back: '/groups' | '/dms' }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const here = Object.values(useParams({ strict: false })).includes(chat.id);
  const [menu, setMenu] = useState<{ left: number; top: number } | null>(null);
  const [doing, setDoing] = useState<Action | null>(null);
  /** 做完一件事：列表、画布跟着变；这段聊天不在了、又正开着它，就回到列表页 */
  const done = async (leaves = false) => {
    await Promise.all(
      ['dms', 'groups', 'friends', 'tasks', 'artifacts'].map((key) =>
        client.invalidateQueries({ queryKey: [key] }),
      ),
    );
    if (leaves && here) await navigate({ to: back });
  };
  const openMenu = (button: HTMLElement) => {
    const rect = button.getBoundingClientRect();
    const height = chat.actions.length * MENU_ROW + MENU_PAD;
    // 下面放不下就放到按钮上面
    const below = rect.bottom + 6 + height <= window.innerHeight;
    setMenu({ left: rect.left, top: below ? rect.bottom + 6 : rect.top - 6 - height });
  };
  return (
    <li className="group relative flex shrink-0">
      <Link
        {...chat.link}
        aria-label={open ? undefined : chat.name}
        title={open ? undefined : chat.name}
        className={
          open
            ? `${CHAT_ITEM} min-w-0 flex-1 gap-2.5 pl-2.5 pr-9`
            : `${CHAT_ITEM} w-[44px] justify-center`
        }
      >
        {chat.avatar}
        {open && <span className="min-w-0 flex-1 truncate">{chat.name}</span>}
      </Link>
      {open && chat.actions.length > 0 && (
        <button
          type="button"
          aria-label={`${chat.name}：更多`}
          aria-haspopup="menu"
          aria-expanded={menu !== null}
          onClick={(event) => openMenu(event.currentTarget)}
          className="absolute right-1.5 top-1/2 flex size-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-ink-muted opacity-0 hover:bg-nav-here hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:bg-glass-active aria-expanded:opacity-100"
        >
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      )}
      {menu && (
        <Popover
          label={`${chat.name}：更多`}
          role="menu"
          at={menu}
          onClose={() => setMenu(null)}
          className="w-[168px] gap-0.5 rounded-item p-2"
        >
          {chat.actions.map((action) => {
            const Icon = action.kind === 'rename' ? Pencil : action.icon;
            return (
              <button
                key={action.kind === 'rename' ? '重命名' : action.label}
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  setDoing(action);
                }}
                className={`${MENU_ITEM} ${action.kind === 'confirm' && action.danger ? 'text-danger' : 'text-ink'}`}
              >
                <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                {action.kind === 'rename' ? '重命名' : action.label}
              </button>
            );
          })}
        </Popover>
      )}
      {doing?.kind === 'rename' && (
        <RenameDialog
          action={doing}
          onSave={(title) => renameRoom(chat.id, title).then(() => done())}
          onClose={() => setDoing(null)}
        />
      )}
      {doing?.kind === 'confirm' && (
        <ConfirmDialog
          title={doing.title}
          body={doing.body}
          confirmLabel={doing.label}
          onConfirm={() => doing.run().then(() => done(doing.leaves))}
          onClose={() => setDoing(null)}
        />
      )}
    </li>
  );
}

/** 群聊或私聊这一段。header：标题行上去列表页的那个入口 */
export function ChatSection({
  section,
  open,
  folded,
  onFold,
  header,
  action,
}: {
  section: SidebarSection;
  /** 侧栏展开着没有 */
  open: boolean;
  /** 这一段的列表收着没有（侧栏收成一条时不管它，都列出来） */
  folded: boolean;
  onFold: () => void;
  header: ReactNode;
  /** 标题行右边、箭头前面的小按钮（群聊的「＋」拉群）：照苹果的做法，往一段里加东西的按钮放在这一段标题的右边 */
  action?: ReactNode;
}) {
  const chats = useChats(section, open);
  const { name, empty, back } = SECTIONS[section];
  const shown = !open || !folded;
  return (
    <section
      aria-label={name}
      className={`flex min-h-0 flex-col ${open ? 'gap-0.5' : 'items-center gap-1'}`}
    >
      <div className={open ? 'flex shrink-0 items-center gap-1' : 'shrink-0'}>
        <span className="flex min-w-0 flex-1 flex-col">{header}</span>
        {open && action}
        {open && (
          <button
            type="button"
            aria-label={folded ? `展开${name}列表` : `收起${name}列表`}
            aria-expanded={!folded}
            onClick={onFold}
            className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-ink-muted hover:bg-glass-strong hover:text-ink"
          >
            <ChevronDown
              size={16}
              strokeWidth={1.8}
              aria-hidden="true"
              className={`transition-transform ${folded ? '-rotate-90' : ''}`}
            />
          </button>
        )}
      </div>
      {shown &&
        (chats.length > 0 ? (
          // 多了在这里面滚：最多露出 6 行，窗口矮的时候跟着再缩
          <ul
            className={`scroll-rail m-0 flex max-h-[226px] min-h-0 list-none flex-col overflow-y-auto p-0 ${
              open ? 'gap-0.5 pr-1' : 'items-center gap-1'
            }`}
          >
            {chats.map((chat) => (
              <ChatRow key={chat.id} chat={chat} open={open} back={back} />
            ))}
          </ul>
        ) : (
          open && <span className="px-3 pb-2 pl-[43px] text-xs text-ink-muted">{empty}</span>
        ))}
    </section>
  );
}
