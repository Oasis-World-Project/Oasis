// 群文件：人传的文件进群文件，同名只有一份、再传就是新版本；群这份会话开一轮时拿到新传的，正有一轮在做时马上放
// 进去；AI 做的文件在同一个工作目录里（进画布、出任务卡），不进群文件。引用、删除；群主删一个任务；好友私聊里的
// 文件只跟着消息；工作台要的消息。真实数据库 + 假 harness / agent / model-gateway / canvas。
import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConversationRepo } from '../src/repo/conversation-repo.ts';
import { createFriendRepo } from '../src/repo/friend-repo.ts';
import { createGroupFilesRepo } from '../src/repo/group-files-repo.ts';
import { createGroupRepo } from '../src/repo/group-repo.ts';
import { createGroupSeats } from '../src/repo/group-seats.ts';
import { createFriendService, type FriendService } from '../src/service/friend-service.ts';
import type { GroupFiles } from '../src/service/group-files.ts';
import { createGroupService, type GroupService } from '../src/service/group-service.ts';
import { createPurge } from '../src/service/purge.ts';
import { createTaskRemove, type TaskRemove } from '../src/service/task-remove.ts';
import { createTurns, type Turns } from '../src/service/turns.ts';
import {
  befriend,
  fakeProfiles,
  fakeVault,
  groupAssign,
  groupFiles,
  groupTurnsOf,
} from './support/group-fixture.ts';
import { scratchSchema } from './support/schema.ts';
import {
  client,
  deletedUploads,
  event,
  fake,
  harnessUrl,
  othersUrl,
  registered,
  until,
  uploadNames,
} from './support/turn-fixture.ts';

describe.skipIf(!process.env.TEST_DATABASE_URL)('群文件', () => {
  const { pool, create, drop } = scratchSchema('group_files_test');
  const owner = randomUUID(),
    member = randomUUID();
  const store = createConversationRepo(pool);
  let turns: Turns, groups: GroupService, files: GroupFiles, friends: FriendService;
  let removeTask: TaskRemove;
  beforeAll(async () => {
    await create();
    const harness = client('harness', harnessUrl),
      canvas = client('canvas', othersUrl),
      modelGateway = client('model-gateway', othersUrl),
      agent = client('agent', othersUrl),
      logger = pino({ level: 'silent' });
    files = groupFiles(pool, canvas, harness);
    removeTask = createTaskRemove({ store, groupFiles: createGroupFilesRepo(pool), canvas });
    turns = createTurns({
      repo: store,
      agent,
      harness,
      canvas,
      modelGateway,
      logger,
      pollMs: 20,
      spendMs: 20,
    });
    const groupTurns = groupTurnsOf(pool, { store, turns });
    const profiles = fakeProfiles(
      new Map([
        [owner, '阿杰'],
        [member, '林夏'],
      ]),
    );
    groups = createGroupService({
      repo: createGroupRepo(pool, { members: 5, groups: 20, messagesPerMinute: 60, ais: 2 }),
      seats: createGroupSeats(pool),
      store,
      turns,
      groupTurns,
      agent,
      profiles,
      files,
      assign: groupAssign(pool, { store, turns, groupTurns }),
      speak: { nudge: () => undefined },
      purge: createPurge({ harness, modelGateway, canvas }),
      vault: fakeVault(),
      logger,
    });
    friends = createFriendService({
      repo: createFriendRepo(pool, { friends: 500, pending: 50 }),
      profiles,
      files,
    });
    await befriend(pool, owner, member);
  });
  afterAll(async () => {
    await turns.close();
    await drop();
  });

  async function setup() {
    const group = await groups.create(
      owner,
      {
        title: '发布会',
        ais: ['claude', 'glm'],
        members: [member],
        light: 'mint',
        speak: 'mention',
      },
      'r',
    );
    return group.id;
  }
  /** 发一句话：可以 @ AI、带文件（先起好名字的上传文件 ID）、引用群文件 */
  const say = (
    who: string,
    id: string,
    content: string,
    options: {
      at?: string[];
      attachments?: string[];
      refs?: string[];
      dispatch?: 'local' | 'cloud';
    } = {},
  ) =>
    groups.send(
      who,
      id,
      content,
      randomUUID(),
      (options.at ?? []).map((key) => ({ kind: 'ai' as const, key })),
      {
        attachments: options.attachments ?? [],
        refs: options.refs ?? [],
        ...(options.dispatch ? { dispatch: options.dispatch } : {}),
      },
    );
  const upload = (name: string) => {
    const id = randomUUID();
    uploadNames.set(id, name);
    return id;
  };
  /** 这个 AI 正在做的一轮（群里一次只有一轮） */
  const busy = async (id: string, key: string) =>
    (await groups.get(owner, id)).ais.find((item) => item.key === key)!.runId;
  /** 让这一轮说一句、交出这些文件、做完 */
  async function finish(id: string, key: string, outputs: Record<string, string>, steps = false) {
    const runId = (await busy(id, key))!;
    fake.events.set(runId, [
      ...(fake.events.get(runId) ?? []),
      ...(steps
        ? [
            event(10, 'tool_call', { callId: 's1', name: 'bash', label: '整理材料' }),
            event(11, 'tool_result', { callId: 's1', ok: true }),
          ]
        : []),
      event(12, 'assistant_text', { text: '交了' }),
    ]);
    Object.assign(fake.runs.get(runId)!, {
      status: 'succeeded',
      finishedAt: new Date().toISOString(),
      outputs: Object.entries(outputs).map(([path, sha]) => ({
        path,
        size: 10,
        sha256: sha.repeat(64),
      })),
    });
    await until(async () => !(await busy(id, key)));
    return runId;
  }
  /** 刚开的那一轮交给 harness 的东西 */
  const lastStart = () =>
    fake.starts.at(-1) as
      | {
          prompt: string;
          materials: { path: string; artifactId?: string; uploadId?: string; ownerId?: string }[];
        }
      | undefined;

  it('人在群里发文件：进群文件；同名再发是新版本，旧的那份从 canvas 删掉；只发文件不写字也行', async () => {
    const id = await setup();
    const first = upload('嘉宾名单.csv');
    const sent = await say(member, id, '名单在这', { attachments: [first] });
    expect(sent.messages.at(-1)).toMatchObject({
      content: '名单在这',
      data: { attachments: [{ id: first, name: '嘉宾名单.csv' }] },
    });
    const list = await files.list(owner, id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      path: '嘉宾名单.csv',
      madeBy: { kind: 'user', id: member },
      changedBy: { kind: 'user', id: member },
      runId: null,
    });
    const rev = (await groups.get(owner, id)).filesRev;
    expect(rev).toBeGreaterThan(0);
    // 成员都能读内容
    const content = await files.content(owner, id, list[0]!.id);
    expect(await new Response(content.body).text()).toBe(`uploads:${first}`);
    // 群主用同一个名字再发一份：还是一份，换成新的；被换下的从 canvas 删掉
    const second = upload('嘉宾名单.csv');
    await say(owner, id, '', { attachments: [second] });
    const again = await files.list(member, id);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({
      id: list[0]!.id,
      madeBy: { id: member },
      changedBy: { kind: 'user', id: owner },
    });
    expect(deletedUploads).toContainEqual([first]);
    expect((await groups.get(owner, id)).filesRev).toBeGreaterThan(rev);
    // 什么都不带的空话发不出去由契约挡；不是成员读不到
    await expect(files.list(randomUUID(), id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('人传的文件拷进群这份会话的工作目录（拿过的不再拷），正有一轮在做时马上放进去；AI 做的文件不进群文件', async () => {
    const id = await setup();
    const sheet = upload('预算.xlsx');
    await say(member, id, '按这个算预算', { at: ['glm'], attachments: [sheet] });
    const start = lastStart()!;
    expect(start.materials).toEqual([
      { uploadId: sheet, ownerId: member, path: 'materials/group/预算.xlsx' },
    ]);
    expect(start.prompt).toContain('林夏 传的');
    expect(start.prompt).toContain('林夏 @DeepSeek：按这个算预算（带了群文件：预算.xlsx）');
    // 做的过程中又传了一个：马上放进这一轮的工作目录，这句话作为插话送进去
    const runId = (await busy(id, 'glm'))!;
    await say(owner, id, '还有这张图', { attachments: [upload('平面图.png')] });
    expect(fake.pushed).toEqual([{ runId, paths: ['materials/group/平面图.png'] }]);
    expect(fake.interjections.at(-1)?.text).toContain('还有这张图（带了群文件：平面图.png）');
    // AI 做的文件在同一个工作目录里：进画布、出任务卡，不进群文件
    await finish(id, 'glm', { '预算表.xlsx': 'b' });
    expect((await files.list(owner, id)).map((file) => file.path).sort()).toEqual([
      '平面图.png',
      '预算.xlsx',
    ]);
    // 换一个 AI 接着做：同一个工作目录，只拷还没拿过的（平面图已经在了）
    await say(owner, id, '看看预算', { at: ['claude'] });
    expect(lastStart()!.materials).toEqual([]);
    await finish(id, 'claude', {});
  });

  it('引用群文件：写在消息上，AI 听得到；引用不在的文件发不出去', async () => {
    const id = await setup();
    await say(member, id, '', { attachments: [upload('平面图.png')] });
    const sent = await say(owner, id, '按这张图排座位', { at: ['glm'], refs: ['平面图.png'] });
    expect(sent.messages.find((m) => m.role === 'user')).toMatchObject({
      data: { refs: [{ path: '平面图.png', name: '平面图.png' }] },
    });
    expect(lastStart()!.prompt).toContain('按这张图排座位（带了群文件：平面图.png）');
    // 只发了文件、没写字的那句它也听到了
    expect(lastStart()!.prompt).toContain('林夏：（带了群文件：平面图.png）');
    await finish(id, 'glm', {});
    await expect(say(owner, id, '看这个', { refs: ['没有.txt'] })).rejects.toMatchObject({
      code: 'file_not_found',
    });
  });

  it('删群文件：传的人和群主可以，别人不行；删了 canvas 里那份也删；群文件满了不再加', async () => {
    const id = await setup();
    const mine = upload('歌单.txt');
    await say(member, id, '', { attachments: [mine] });
    const song = (await files.list(owner, id))[0]!;
    const third = randomUUID();
    await befriend(pool, owner, third);
    await groups.addMember(owner, id, third, 'r');
    await expect(files.remove(third, id, song.id, 'r')).rejects.toMatchObject({
      code: 'file_delete_not_allowed',
    });
    await files.remove(member, id, song.id, 'r');
    expect(deletedUploads).toContainEqual([mine]);
    expect(await files.list(owner, id)).toEqual([]);
    // 上限 5 个：第 6 个不进群文件（消息照发）
    for (let n = 1; n <= 6; n += 1)
      await say(owner, id, '', { attachments: [upload(`图${n}.png`)] });
    expect(await files.list(owner, id)).toHaveLength(5);
  });

  it('群里的任务进群主的画布；群主删任务（画布、工作台同一个接口）：任务卡和它交的成果一起删，聊天留着；别人删不了，还在做时不能删', async () => {
    const id = await setup();
    await say(owner, id, '写个流程', { at: ['claude'], dispatch: 'local' });
    const running = (await busy(id, 'claude'))!;
    await expect(removeTask(owner, running, 'r')).rejects.toMatchObject({
      code: 'task_running',
    });
    const runId = await finish(id, 'claude', { '流程.md': 'e' });
    // 群主的画布里有它：卡上记着是哪个 AI 的会话做的，带着哪个群、哪个 AI；群员的画布里没有
    const tasks = async () =>
      (await store.listTasks(owner, 50)).filter((task) => task.message.conversationId === id);
    const [task] = await tasks();
    const seat = (
      await pool.query<{ id: string }>(
        "select id from conversations where parent_id=$1 and kind='seat' and model_key='claude'",
        [id],
      )
    ).rows[0]!.id;
    expect(task).toMatchObject({
      message: { data: { runId, seat } },
      seat: { group: '发布会' },
    });
    // 成果登记在群上（画布按群列成果），不在那个 AI 的那一行上
    expect(registered.findLast((body) => body.runId === runId)).toMatchObject({
      conversationId: id,
    });
    expect(await store.listTasks(member, 50)).toEqual([]);

    await expect(removeTask(member, runId, 'r')).rejects.toMatchObject({
      code: 'task_delete_not_allowed',
    });
    const before = (await groups.get(owner, id)).messages.map((m) => m.kind);
    await removeTask(owner, runId, 'r');
    await removeTask(owner, runId, 'r');
    expect(fake.purged).toContain(`canvas-run:${runId}`);
    expect(await tasks()).toEqual([]);
    expect((await groups.get(owner, id)).messages.map((m) => m.kind)).toEqual(
      before.filter((kind) => kind !== 'task'),
    );
  });

  it('删分工单里没有自己那张卡的一项（没做成的、没接的）：记成删掉了，单子那条消息还在；还没开工的不能删；删一张卡时单子里是它的那一项也记上', async () => {
    const id = await setup();
    await say(owner, id, '写个流程', { at: ['claude'], dispatch: 'local' });
    const runId = await finish(id, 'claude', { '流程.md': 'e' });
    const item = (n: string, status: string, run: string | null = null) => ({
      id: n,
      key: 'glm',
      task: `第 ${n} 件`,
      after: [],
      status,
      runId: run,
    });
    const sheet = await store.insertMessage({
      conversationId: id,
      authorKind: 'ai',
      authorId: 'claude',
      content: '',
      status: 'complete',
      kind: 'assign',
      data: {
        runId: randomUUID(),
        title: '发布会',
        status: 'open',
        items: [item('1', 'failed', randomUUID()), item('2', 'waiting'), item('3', 'done', runId)],
      },
    });
    const items = async () =>
      ((await store.findMessage(id, sheet.id))!.data.items as { id: string; removed?: boolean }[])
        .filter((entry) => entry.removed)
        .map((entry) => entry.id);
    await expect(removeTask(member, `${sheet.id}:1`, 'r')).rejects.toMatchObject({
      code: 'task_delete_not_allowed',
    });
    await expect(removeTask(owner, `${sheet.id}:2`, 'r')).rejects.toMatchObject({
      code: 'task_waiting',
    });
    await removeTask(owner, `${sheet.id}:1`, 'r');
    expect(await items()).toEqual(['1']);
    await removeTask(owner, runId, 'r');
    expect(await items()).toEqual(['1', '3']);
  });

  it('工作台要的消息：任务卡和这个任务每一轮里的话（派送的那句、AI 在箱子里说的）；没派送的那一轮不算', async () => {
    const id = await setup();
    await say(owner, id, '你好', { at: ['glm'] });
    await finish(id, 'glm', {});
    await say(owner, id, '写个流程', { at: ['claude'], dispatch: 'local' });
    const runId = await finish(id, 'claude', { '流程.md': 'd' }, true);
    const { messages } = await files.work(member, id);
    expect(messages.map((m) => [m.kind, m.authorId])).toEqual([
      ['text', owner],
      ['task', 'claude'],
      ['text', 'claude'],
    ]);
    expect(messages[0]).toMatchObject({ data: { dispatch: 'local' } });
    expect(messages[1]).toMatchObject({ data: { runId, status: 'done', via: 'local' } });
    expect(messages[2]).toMatchObject({ data: { runId, title: '写个流程', box: messages[1]!.id } });
    await expect(files.work(randomUUID(), id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it('解散群、删好友：消息带的文件从 canvas 删掉；好友私聊里的文件只跟着消息，两个人都能读', async () => {
    const id = await setup();
    const inGroup = upload('合同.pdf');
    await say(member, id, '', { attachments: [inGroup] });
    await groups.destroy(owner, id, 'r');
    expect(deletedUploads).toContainEqual([inGroup]);

    const chat = (await friends.openChat(owner, member, 'r')).id;
    const photo = upload('合照.jpg');
    const sent = await say(owner, chat, '看这张', { attachments: [photo] });
    expect(sent.messages.at(-1)).toMatchObject({ data: { attachments: [{ id: photo }] } });
    // 私聊没有群文件，也不能引用
    await expect(files.list(owner, chat)).rejects.toMatchObject({ statusCode: 404 });
    await expect(say(owner, chat, '看', { refs: ['合照.jpg'] })).rejects.toMatchObject({
      code: 'file_not_found',
    });
    const read = await files.attachment(member, chat, photo);
    expect(await new Response(read.body).text()).toBe(`uploads:${photo}`);
    await expect(files.attachment(randomUUID(), chat, photo)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(files.attachment(member, chat, randomUUID())).rejects.toMatchObject({
      code: 'file_not_found',
    });
    await friends.unfriend(member, owner, 'r');
    expect(deletedUploads).toContainEqual([photo]);
  });
});
