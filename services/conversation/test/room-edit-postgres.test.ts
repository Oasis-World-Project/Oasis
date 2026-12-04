// 清空、重命名一个房间（和 AI 的私聊、群、好友的私聊）。真实数据库；别的服务是假的，只记下被叫去清了什么。
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { pino } from 'pino';
import { createHttpServer, type ServiceClient } from '@oasis/service-kit';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { registerGroupRoutes } from '../src/api/group-routes.ts';
import { createConversationRepo } from '../src/repo/conversation-repo.ts';
import { createFriendRepo } from '../src/repo/friend-repo.ts';
import { createRoomEditRepo } from '../src/repo/room-edit-repo.ts';
import type { GroupPlace } from '../src/service/group-place.ts';
import { createRoomEdit } from '../src/service/room-edit.ts';
import { befriend, groupFiles, humanGroups, NEW_GROUP } from './support/group-fixture.ts';
import { scratchSchema } from './support/schema.ts';

describe.skipIf(!process.env.TEST_DATABASE_URL)('清空、重命名', () => {
  const { pool, create, drop } = scratchSchema('room_edit_test');
  const groups = humanGroups(pool, 30);
  const store = createConversationRepo(pool);
  const cancelled: string[] = [];
  /** 清掉的对话；成果留着的记成 `<id>+成果` */
  const purged: string[] = [];
  const deletedUploads: { ownerId: string; ids: string[] }[] = [];
  const woken: string[] = [];
  const canvas = {
    json: async (_method: string, _path: string, options: { body: unknown }) => {
      deletedUploads.push(options.body as { ownerId: string; ids: string[] });
    },
  } as unknown as ServiceClient;
  const edit = createRoomEdit({
    repo: createRoomEditRepo(pool),
    store,
    purge: {
      cancelTurn: async ({ turn }) => void (turn && cancelled.push(turn.runId)),
      remote: async (id, _owner, _request, keep = false) =>
        void purged.push(keep ? `${id}+成果` : id),
    },
    files: groupFiles(pool, canvas),
    changed: (id) => void woken.push(id),
  });
  const count = async (sql: string, args: unknown[]) =>
    (await pool.query<{ n: number }>(`select count(*)::int n from ${sql}`, args)).rows[0]!.n;
  const say = (room: string, author: string, content: string, data: object = {}) =>
    pool.query(
      "insert into messages(conversation_id,author_kind,author_id,content,status,data) values($1,'user',$2,$3,'complete',$4)",
      [room, author, content, data],
    );
  /** 一段和 AI 的私聊：聊过两句（一句带着文件），有一轮正在做 */
  async function newDm(owner: string) {
    const dm = randomUUID(),
      run = randomUUID(),
      upload = randomUUID();
    await pool.query(
      `insert into conversations(id,kind,owner_id,title,model_key,last_run_id,turn)
       values($1,'dm',$2,'DeepSeek','deepseek',$3,$4)`,
      [
        dm,
        owner,
        randomUUID(),
        { runId: run, startedAt: new Date().toISOString(), cursor: -1, segmentId: randomUUID() },
      ],
    );
    await say(dm, owner, '看看这张图', { attachments: [{ id: upload, name: '图.png' }] });
    await pool.query(
      `insert into messages(conversation_id,author_kind,author_id,content,status,kind,data)
       values($1,'ai','deepseek','','complete','task',$2)`,
      [dm, { runId: run, status: 'running', files: [] }],
    );
    return { dm, run, upload };
  }
  const app = createHttpServer({
    service: 'room-edit-test',
    version: 'test',
    commit: 'test',
    logger: pino({ level: 'silent' }),
    resources: [],
    isShuttingDown: () => false,
  });
  let base = '';
  beforeAll(async () => {
    await create();
    registerGroupRoutes(app, groups, {} as GroupPlace, edit, 3);
    await app.listen({ host: '127.0.0.1', port: 0 });
    base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  });
  afterAll(async () => {
    await app.close();
    await drop();
  });
  beforeEach(() => {
    for (const list of [cancelled, purged, deletedUploads, woken]) list.length = 0;
  });

  it('清空和 AI 的私聊：正在做的一轮取消，消息、带的文件、AI 的记忆都删掉，成果留着；之后的话接着往下编号', async () => {
    const owner = randomUUID();
    const { dm, run, upload } = await newDm(owner);
    // 早先派到云端的任务各有一份会话：一起清掉
    const task = randomUUID();
    await pool.query(
      "insert into conversations(id,kind,owner_id,title,model_key,parent_id) values($1,'task',$2,'任务','deepseek',$3)",
      [task, owner, dm],
    );
    await expect(edit.clear(randomUUID(), dm, 'r')).rejects.toMatchObject({ statusCode: 404 });
    await edit.clear(owner, dm, 'r');
    expect(cancelled).toEqual([run]);
    // 画布里的成果留着：没有不带「成果」的那种清法
    expect(purged).toEqual([`${task}+成果`, `${dm}+成果`]);
    expect(deletedUploads).toEqual([{ ownerId: owner, ids: [upload] }]);
    expect(await count('messages where conversation_id=$1', [dm])).toBe(0);
    expect(await count('conversations where parent_id=$1', [dm])).toBe(0);
    expect(await store.find(dm)).toMatchObject({ turn: null, lastRunId: null });
    expect(woken).toEqual([dm]);
    const room = await groups.get(owner, dm);
    expect(room).toMatchObject({ kind: 'dm', clearedSeq: 2, messages: [], live: [] });
    await say(dm, owner, '重新开始');
    expect((await groups.get(owner, dm)).messages.map((message) => message.seq)).toEqual([3]);
  });

  it('清空时这一轮还有人在跟进：等它收手再删，不留下它迟到的消息', async () => {
    const owner = randomUUID();
    const { dm } = await newDm(owner);
    // 跟进的那一头：发现这一轮被摘掉之前，还写了一条
    const following = store.withLock('follow', dm, async () => {
      await sleep(400);
      await say(dm, owner, '迟到的一条');
    });
    await edit.clear(owner, dm, 'r');
    await following;
    expect(await count('messages where conversation_id=$1', [dm])).toBe(0);
  });

  it('清空群：只有群主能清；消息、群文件的记录、每个 AI 的会话都清掉，人和 AI、群的设置还在', async () => {
    const owner = randomUUID(),
      member = randomUUID();
    await befriend(pool, owner, member);
    const group = await groups.create(
      owner,
      { ...NEW_GROUP, title: '测试群', members: [member], light: 'sky' },
      'r',
    );
    await groups.send(member, group.id, '大家好', randomUUID(), []);
    // 群里的 AI 正在做一轮，后面还排着一件
    const running = randomUUID();
    const seat = (
      await pool.query<{ id: string }>(
        `insert into conversations(kind,owner_id,model_key,title,parent_id,turn,last_run_id,heard_seq,options)
         values('seat',$1,'deepseek','DeepSeek',$2,$3,$4,1,'{"queue":[{"seq":1,"by":"x"}],"partial":[]}')
         returning id`,
        [
          owner,
          group.id,
          {
            runId: running,
            startedAt: new Date().toISOString(),
            cursor: -1,
            segmentId: randomUUID(),
          },
          randomUUID(),
        ],
      )
    ).rows[0]!.id;
    await pool.query(
      `insert into group_files(group_id,path,name,size,version,source,ref_id,ref_owner,made_kind,made_by,changed_kind,changed_by,rev)
       values($1,'名单.txt','名单.txt',3,'v1','upload',$2,$3::uuid,'user',$3::text,'user',$3::text,nextval('group_files_rev'))`,
      [group.id, randomUUID(), member],
    );
    const before = await groups.get(owner, group.id);
    await expect(edit.clear(member, group.id, 'r')).rejects.toMatchObject({
      statusCode: 403,
      code: 'owner_required',
    });
    expect(await count('messages where conversation_id=$1', [group.id])).toBe(1);
    await edit.clear(owner, group.id, 'r');
    expect(await count('messages where conversation_id=$1', [group.id])).toBe(0);
    expect(await count('group_files where group_id=$1', [group.id])).toBe(0);
    const after = await groups.get(member, group.id);
    expect(after).toMatchObject({
      title: '测试群',
      light: 'sky',
      memberCount: 2,
      aiCount: 1,
      clearedSeq: 1,
      messages: [],
      queue: [],
    });
    // 群文件变了：开着的网页据此重新读（读回来是空的）
    expect(after.filesRev).toBeGreaterThan(before.filesRev);
    // AI 正在做的那一轮取消；它的会话清掉，下一轮开新会话、从头听
    expect(cancelled).toContain(running);
    expect(await store.find(seat)).toMatchObject({ turn: null, lastRunId: null, heardSeq: 0 });
    expect((await store.find(seat))?.options).toEqual({});
    // 群里的 AI 那一行是名单，不删；它早先可能有过会话，一样叫去清（成果留着）
    expect(purged.filter((id) => id.endsWith('+成果'))).toHaveLength(2);
    expect(purged).toContain(`${group.id}+成果`);
  });

  it('清空好友的私聊：两个人都能清；它没有名字可改', async () => {
    const a = randomUUID(),
      b = randomUUID();
    await befriend(pool, a, b);
    const chat = await createFriendRepo(pool, { friends: 500, pending: 50 }).openChat(a, b, {
      mine: '甲',
      theirs: '乙',
    });
    const photo = randomUUID();
    await say(chat, a, '看这张', { attachments: [{ id: photo, name: '照片.png' }] });
    await edit.clear(b, chat, 'r');
    expect(await count('messages where conversation_id=$1', [chat])).toBe(0);
    // 文件是谁发的就从谁名下删
    expect(deletedUploads).toEqual([{ ownerId: a, ids: [photo] }]);
    expect((await groups.get(a, chat)).memberCount).toBe(2);
    await expect(edit.rename(a, chat, '新名字')).rejects.toMatchObject({ statusCode: 404 });
  });

  it('重命名：群主改群名，不能改成空的；和 AI 的私聊是另起一个标题，AI 的名字不变，改成空的就是不要标题', async () => {
    const owner = randomUUID(),
      member = randomUUID();
    await befriend(pool, owner, member);
    const group = await groups.create(
      owner,
      { ...NEW_GROUP, title: '旧群名', members: [member] },
      'r',
    );
    await expect(edit.rename(member, group.id, '成员改的')).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(edit.rename(owner, group.id, '')).rejects.toMatchObject({ statusCode: 400 });
    await edit.rename(owner, group.id, '新群名');
    expect((await groups.list(member)).map((item) => item.title)).toEqual(['新群名']);

    const { dm } = await newDm(owner);
    await expect(edit.rename(member, dm, '别人改的')).rejects.toMatchObject({ statusCode: 404 });
    await edit.rename(owner, dm, '写作助手');
    expect(await groups.get(owner, dm)).toMatchObject({
      title: 'DeepSeek',
      customTitle: '写作助手',
    });
    expect((await store.find(dm))?.options).toMatchObject({ customTitle: '写作助手' });
    await edit.rename(owner, dm, '');
    expect(await groups.get(owner, dm)).not.toHaveProperty('customTitle');
  });

  it('重命名、清空的接口：回群现在的样子；清空后开着的推送收到「清到第几条」', async () => {
    const owner = randomUUID(),
      member = randomUUID();
    await befriend(pool, owner, member);
    const group = await groups.create(
      owner,
      { ...NEW_GROUP, title: '测试群', members: [member] },
      'r',
    );
    await groups.send(member, group.id, '第一句', randomUUID(), []);
    const headers = (id: string) => ({ 'x-oasis-user-id': id });
    const call = (method: string, path: string, body: unknown, userId = owner) =>
      fetch(`${base}/v1/groups/${group.id}/${path}`, {
        method,
        headers: { ...headers(userId), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    expect((await call('PUT', 'title', { title: '成员改的' }, member)).status).toBe(403);
    const renamed = await call('PUT', 'title', { title: ' 新群名 ' });
    expect(await renamed.json()).toMatchObject({ title: '新群名' });
    const controller = new AbortController();
    try {
      const stream = await fetch(`${base}/v1/groups/${group.id}/events`, {
        headers: headers(member),
        signal: controller.signal,
      });
      const reader = stream.body!.getReader();
      const decoder = new TextDecoder();
      expect(decoder.decode((await reader.read()).value)).toContain('第一句');
      const cleared = await call('POST', 'clear', {});
      expect(await cleared.json()).toMatchObject({ clearedSeq: 1, messages: [] });
      let text = '';
      for (const until = Date.now() + 5000; Date.now() < until && !text.includes('"clearedSeq":1');)
        text += decoder.decode((await reader.read()).value);
      expect(text).toContain('"clearedSeq":1');
    } finally {
      controller.abort();
    }
  });
});
