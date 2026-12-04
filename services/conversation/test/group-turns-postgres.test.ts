// 一个群就是一份会话：群这一行自己开一轮，一次一个 AI，换了 AI 接着同一份会话；有一轮在做时没 @ 谁、@ 它的
// 话作为插话送进去，@ 别的 AI 的排着、做完接着做；云端派送、编辑任务也是这份会话里的一轮；群在哪干活
// 由群主定，谁叫 AI 都在那里做。真实数据库 + 假 harness / agent / model-gateway / canvas。
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConversationRepo } from '../src/repo/conversation-repo.ts';
import { createGroupRepo } from '../src/repo/group-repo.ts';
import { createGroupSeats } from '../src/repo/group-seats.ts';
import { createConfirmations } from '../src/service/confirmations.ts';
import { createGroupPlace, type GroupPlace } from '../src/service/group-place.ts';
import { createGroupService, type GroupService } from '../src/service/group-service.ts';
import { createPurge } from '../src/service/purge.ts';
import { createTurns, type Turns } from '../src/service/turns.ts';
import {
  befriend,
  fakeProfiles,
  fakeVault,
  groupAssign,
  groupFiles,
  groupTurnsOf,
} from './support/group-fixture.ts';
import {
  activity,
  client,
  confirmation,
  decisions,
  event,
  fake,
  harnessUrl,
  othersUrl,
  POSTER,
  until,
} from './support/turn-fixture.ts';

describe.skipIf(!process.env.TEST_DATABASE_URL)('群里的 AI：一个群一份会话', () => {
  const schema = 'group_turns_test_' + randomUUID().replaceAll('-', '');
  const pool = new pg.Pool({
    connectionString: process.env.TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
  });
  const owner = randomUUID(),
    member = randomUUID();
  const store = createConversationRepo(pool);
  let turns: Turns, groups: GroupService, place: GroupPlace;
  const nudged: string[] = [];
  const vault = fakeVault();
  beforeAll(async () => {
    await pool.query(`create schema ${schema}`);
    const root = new URL('../migrations/', import.meta.url);
    for (const file of (await readdir(root)).filter((name) => name.endsWith('.sql')).sort()) {
      const sql = await readFile(new URL(file, root), 'utf8');
      await pool.query(sql.split('-- migrate:up')[1]!.split('-- migrate:down')[0]!);
    }
    const harness = client('harness', harnessUrl),
      canvas = client('canvas', othersUrl),
      modelGateway = client('model-gateway', othersUrl),
      agent = client('agent', othersUrl),
      logger = pino({ level: 'silent' });
    turns = createTurns({
      repo: store,
      agent,
      harness,
      canvas,
      modelGateway,
      logger,
      pollMs: 20,
      spendMs: 20,
      funded: vault.funded,
    });
    const repo = createGroupRepo(pool, { members: 5, groups: 20, messagesPerMinute: 30, ais: 2 });
    place = createGroupPlace({
      repo,
      store,
      confirmations: createConfirmations({ repo: store, modelGateway }),
      logger,
    });
    const groupTurns = groupTurnsOf(pool, { store, turns });
    groups = createGroupService({
      repo,
      seats: createGroupSeats(pool),
      store,
      turns,
      groupTurns,
      agent,
      profiles: fakeProfiles(
        new Map([
          [owner, '阿杰'],
          [member, '林夏'],
        ]),
      ),
      files: groupFiles(pool, canvas),
      assign: groupAssign(pool, { store, turns, groupTurns }),
      speak: { nudge: (groupId) => void nudged.push(groupId) },
      purge: createPurge({ harness, modelGateway, canvas }),
      vault,
      logger,
    });
  });
  afterAll(async () => {
    await turns.close();
    await pool.query(`drop schema ${schema} cascade`);
    await pool.end();
  });

  /** 群主建一个带两个 AI 的群，再拉一个成员 */
  async function setup() {
    const group = await groups.create(
      owner,
      { title: '发布会', ais: ['claude', 'glm'], members: [], light: 'mint', speak: 'mention' },
      'r',
    );
    await befriend(pool, owner, member);
    await groups.addMember(owner, group.id, member, 'r');
    return group;
  }
  const mentionsOf = (keys: string[]) =>
    keys.map((key) => (key === 'all' ? { kind: 'all' as const } : { kind: 'ai' as const, key }));
  const say = (who: string, id: string, content: string, ...keys: string[]) =>
    groups.send(who, id, content, randomUUID(), mentionsOf(keys));
  const ai = async (id: string, key: string, who = owner) =>
    (await groups.get(who, id)).ais.find((item) => item.key === key)!;
  /** 让这一轮说一句话、做完 */
  const finish = (runId: string, text: string) => {
    fake.events.set(runId, [event(0, 'assistant_text', { text })]);
    Object.assign(fake.runs.get(runId)!, {
      status: 'succeeded',
      finishedAt: new Date().toISOString(),
    });
  };
  const idle = (id: string) => until(async () => !(await store.find(id))?.turn);
  /** 这一轮是哪个 AI 做的（群里它说的话记在它名下） */
  const whoRan = async (runId: unknown) =>
    (
      await pool.query<{ author_id: string }>(
        "select author_id from messages where author_kind='ai' and kind='text' and data->>'runId'=$1 limit 1",
        [String(runId)],
      )
    ).rows[0]?.author_id;

  it('打开群备一个干活的地方（按第一个 AI 的设定）；之后 @ 它开的那一轮设置和运行 ID 跟备的一字不差', async () => {
    const group = await setup();
    await groups.prepare(member, group.id, 'r');
    expect(fake.prepares).toHaveLength(1);
    expect(fake.prepares[0]).toMatchObject({
      conversationId: group.id,
      payerId: group.id,
      scene: 'group',
    });
    await say(owner, group.id, '预算按 60 人算', 'claude');
    const {
      prompt: _prompt,
      materials: _materials,
      cloud: _cloud,
      actorId,
      ...settings
    } = fake.starts[0]!;
    const { actorId: preparedFor, ...prepared } = fake.prepares[0]!;
    expect(prepared).toEqual(settings);
    expect([actorId, preparedFor]).toEqual([owner, member]);
  });

  it('@ 一个 AI：群这一行开一轮，过程全群看得到；换一个 AI 接着同一份会话，只交给它人新说的话', async () => {
    const group = await setup();
    await say(owner, group.id, '先随便聊一句');
    expect(fake.starts).toHaveLength(0);
    const sent = await say(owner, group.id, '预算按 60 人算', 'glm');
    const start = fake.starts[0]!;
    // 群这一行就是会话：花群的金库，记在叫它的人头上
    expect(start).toMatchObject({
      conversationId: group.id,
      payerId: group.id,
      actorId: owner,
      scene: 'group',
    });
    expect(start.continueFrom).toBeUndefined();
    const prompt = String(start.prompt);
    expect(prompt).toContain('阿杰（群主）：先随便聊一句');
    expect(prompt).toContain('阿杰（群主） @DeepSeek：预算按 60 人算');
    expect(prompt).toContain('轮到你了：阿杰 @ 了你。');
    expect(String(start.persona)).toContain('群名：发布会');
    expect(String(start.persona)).toContain('群里的 AI：DeepSeek、DeepSeek（你）');
    expect(sent.messages.find((m) => m.role === 'assistant')).toMatchObject({
      authorId: 'glm',
      status: 'streaming',
    });
    // 一次只有一个 AI 在做：成员和群主看到的一样
    expect(await ai(group.id, 'glm', member)).toMatchObject({
      runId: start.runId,
      callers: [owner],
    });
    expect((await ai(group.id, 'claude', member)).runId).toBeNull();
    fake.events.set(String(start.runId), [
      event(0, 'tool_call', { callId: 's1', name: 'bash', label: '算预算' }),
      event(1, 'assistant_text', { text: '按 60 人重算好了' }),
    ]);
    Object.assign(fake.runs.get(String(start.runId))!, {
      status: 'succeeded',
      finishedAt: new Date().toISOString(),
    });
    await idle(group.id);
    // 过程全群看得到：成员也读到步骤
    const theirs = (await groups.get(member, group.id, { after: 0 })).messages.find(
      (m) => m.kind === 'text' && m.data.runId === start.runId,
    );
    expect(theirs?.kind === 'text' && theirs.data.parts?.map((p) => p.type)).toEqual([
      'step',
      'text',
    ]);
    // 另一个 AI 接着同一份会话（它的型号和人设）；交给它的只有人新说的话，前一个 AI 的话在会话记录里
    await say(member, group.id, '你核对一下', 'claude');
    const next = fake.starts[1]!;
    expect(next).toMatchObject({ conversationId: group.id, continueFrom: start.runId });
    expect(await whoRan(next.runId)).toBe('claude');
    expect(String(next.persona)).toContain('群里的 AI：DeepSeek（你）、DeepSeek');
    expect(String(next.prompt)).toContain('林夏 @DeepSeek：你核对一下');
    expect(String(next.prompt)).not.toContain('预算按 60 人算');
    expect(String(next.prompt)).not.toContain('按 60 人重算好了');
    finish(String(next.runId), '核对过了');
    await idle(group.id);
    expect((await store.find(group.id))?.options.lastKey).toBe('claude');
  });

  it('有一轮在做：没 @ 谁、@ 它的话作为插话送进去；@ 别的 AI 的排着，做完由它接着做；一句 @ 两个 AI 一个接一个', async () => {
    const group = await setup();
    await say(owner, group.id, '写活动流程', 'claude');
    const first = String(fake.starts[0]!.runId);
    await say(member, group.id, '做到哪一步了');
    await say(owner, group.id, '还要多久', 'claude');
    expect(fake.starts).toHaveLength(1);
    expect(fake.interjections.map((item) => item.runId)).toEqual([first, first]);
    expect(fake.interjections[0]!.text).toContain('林夏：做到哪一步了');
    expect(fake.interjections[0]!.text).toContain('林夏 在你做的时候在群里说的（没有 @ 谁）。');
    expect(fake.interjections[1]!.text).toContain('阿杰 在你做的时候 @ 了你。');
    expect(nudged).not.toContain(group.id);
    // @ 别的 AI：排着，不插进这一轮
    await say(member, group.id, '帮忙看下预算', 'glm');
    expect(fake.interjections).toHaveLength(2);
    expect((await store.find(group.id))?.options.queue).toEqual([
      { key: 'glm', seq: expect.any(Number), by: member },
    ]);
    // 群里的人都看得到排着谁、因为哪句话
    const seen = await groups.get(member, group.id);
    expect(seen.queue).toEqual([{ key: 'glm', seq: seen.messages.at(-1)!.seq }]);
    finish(first, '流程写好了');
    await until(() => (fake.starts.length === 2 ? true : undefined));
    const queued = fake.starts[1]!;
    expect(queued).toMatchObject({ continueFrom: first, actorId: member });
    expect(String(queued.prompt)).toContain('林夏 @DeepSeek：帮忙看下预算');
    expect(String(queued.prompt)).toContain('轮到你了：林夏 @ 了你。');
    finish(String(queued.runId), '预算没问题');
    await idle(group.id);
    // 一句话 @ 两个：第一个先做，第二个接着做
    await say(owner, group.id, '你俩各提一个意见', 'glm', 'claude');
    expect(fake.starts).toHaveLength(3);
    expect(await whoRan(fake.starts[2]!.runId)).toBe('glm');
    finish(String(fake.starts[2]!.runId), '意见一');
    await until(() => (fake.starts.length === 4 ? true : undefined));
    expect(await whoRan(fake.starts[3]!.runId)).toBe('claude');
    expect(String(fake.starts[3]!.prompt)).toContain('你俩各提一个意见');
    finish(String(fake.starts[3]!.runId), '意见二');
    await idle(group.id);
  });

  it('插话赶上那一轮在收尾送不进去：这一轮做完由它接着看这句；@ 全体挑一个先出来负责', async () => {
    const group = await setup();
    const sent = await say(member, group.id, '大家各介绍一句', 'all');
    expect(sent.messages.find((m) => m.role === 'user')).toMatchObject({
      data: { lead: 'claude' },
    });
    const first = String(fake.starts[0]!.runId);
    expect(String(fake.starts[0]!.prompt)).toContain(
      '轮到你了：林夏 @ 了全体 AI，判断下来你最对口，由你先出来负责。',
    );
    fake.interjectStatus = 409;
    await say(owner, group.id, '顺便说下预算');
    fake.interjectStatus = 202;
    expect(fake.interjections).toHaveLength(0);
    finish(first, '我先来');
    await until(() => (fake.starts.length === 2 ? true : undefined));
    expect(String(fake.starts[1]!.prompt)).toContain('阿杰（群主）：顺便说下预算');
    expect(await whoRan(fake.starts[1]!.runId)).toBe('claude');
    finish(String(fake.starts[1]!.runId), '预算是 5 万');
    await idle(group.id);
  });

  it('派送、编辑任务：都是这份会话里的一轮（云端派送的这一轮能租云端机器）；有一轮在做时排着', async () => {
    const group = await setup();
    await groups.send(owner, group.id, '渲染一段动画', randomUUID(), [], {
      attachments: [],
      refs: [],
      dispatch: 'cloud',
    });
    const first = fake.starts[0]!;
    expect(first).toMatchObject({ conversationId: group.id, cloud: true });
    expect(String(first.prompt)).toContain(
      '用「云端派送」派出一个任务，判断下来你最对口，由你先出来负责',
    );
    expect(String(first.prompt)).toContain('「云端派送」：重活放到租来的云端机器上做');
    // 正在做的时候让它改海报：整句排着，这一轮做完由它接着改
    await groups.send(owner, group.id, '标题再大一点', randomUUID(), mentionsOf(['claude']), {
      attachments: [],
      refs: [],
      artifacts: [POSTER],
    });
    expect(fake.interjections).toHaveLength(0);
    finish(String(first.runId), '海报做好了');
    await until(() => (fake.starts.length === 2 ? true : undefined));
    const revise = fake.starts[1]!;
    expect(String(revise.prompt)).toContain('轮到你了：阿杰 让你改这个任务的成果。');
    expect(String(revise.prompt)).toContain('要改的成果');
    finish(String(revise.runId), '改好了');
    await idle(group.id);
  });

  it('一次派送叫了两个 AI：各做一轮、同一个任务箱（箱子跟任务走）；在箱子里接着说没点名的，交给最近做它的那个 AI，任务回到进行中', async () => {
    const group = await setup();
    await groups.send(owner, group.id, '做一张海报', randomUUID(), mentionsOf(['claude', 'glm']), {
      attachments: [],
      refs: [],
      dispatch: 'local',
    });
    const cards = async () =>
      (await groups.get(owner, group.id, { after: 0 })).messages.filter((m) => m.kind === 'task');
    expect(await cards()).toMatchObject([{ authorId: 'claude', data: { status: 'running' } }]);
    finish(String(fake.starts[0]!.runId), '图做好了');
    await until(() => (fake.starts.length === 2 ? true : undefined));
    expect(await whoRan(fake.starts[1]!.runId)).toBe('glm');
    finish(String(fake.starts[1]!.runId), '字写好了');
    await idle(group.id);
    const [card] = await cards();
    expect(await cards()).toHaveLength(1);
    expect(card!.data).toMatchObject({
      status: 'done',
      via: 'local',
      ais: ['claude', 'glm'],
      runs: [fake.starts[0]!.runId, fake.starts[1]!.runId],
    });
    await groups.send(owner, group.id, '标题再大一点', randomUUID(), [], {
      attachments: [],
      refs: [],
      box: card!.id,
    });
    await until(() => (fake.starts.length === 3 ? true : undefined));
    expect(await whoRan(fake.starts[2]!.runId)).toBe('glm');
    expect(String(fake.starts[2]!.prompt)).toContain('在任务箱里接着说这个任务的事');
    const [again] = await cards();
    expect(again!.data).toMatchObject({ status: 'running', runs: { length: 3 } });
    expect(again!.data).not.toHaveProperty('fixing');
    // 它在箱子里说的话带着 box
    const said = (await groups.get(owner, group.id, { after: 0 })).messages.filter(
      (m) => m.kind === 'text' && m.data.box === card!.id,
    );
    expect(said.map((m) => m.role)).toEqual(['assistant', 'assistant', 'user', 'assistant']);
    // 这一轮还在做时在箱子里再说一句：作为插话送进去，写明是在它做的这个任务箱里说给它的（没有 @ 它）
    await groups.send(owner, group.id, '字体换成黑体', randomUUID(), [], {
      attachments: [],
      refs: [],
      box: card!.id,
    });
    expect(fake.interjections.at(-1)).toMatchObject({ runId: fake.starts[2]!.runId });
    expect(fake.interjections.at(-1)!.text).toContain(
      '阿杰 最后这句是点开你正在做的这个任务、在任务箱里说的：任务箱里没 @ 谁的话是说给做这个任务的 AI 的。',
    );
    finish(String(fake.starts[2]!.runId), '改好了');
    await idle(group.id);
    await expect(
      groups.send(owner, group.id, '说给不存在的箱子', randomUUID(), [], {
        attachments: [],
        refs: [],
        box: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'task_not_found' });
  });

  it('停下：群主和引来这一轮的人可以；移出正在做的 AI 停下它这一轮、不再排着；解散群清掉这份会话、成果留着', async () => {
    const group = await setup();
    await say(member, group.id, '做一张海报', 'claude');
    const runId = String(fake.starts[0]!.runId);
    await expect(groups.stopRun(randomUUID(), group.id, runId)).rejects.toMatchObject({
      statusCode: 404,
    });
    await groups.stopRun(member, group.id, runId);
    expect(fake.stops).toEqual([runId]);
    await say(owner, group.id, '你也看看', 'glm');
    expect((await store.find(group.id))?.options.queue).toHaveLength(1);
    await expect(groups.removeAi(member, group.id, 'glm')).rejects.toMatchObject({
      statusCode: 403,
    });
    await groups.removeAi(owner, group.id, 'glm');
    expect((await store.find(group.id))?.options.queue).toEqual([]);
    await groups.removeAi(owner, group.id, 'claude');
    expect(fake.stops).toEqual([runId, runId]);
    expect((await groups.get(owner, group.id)).ais).toEqual([]);
    fake.purged.length = 0;
    await groups.destroy(owner, group.id, 'r');
    expect(vault.dissolved).toContain(group.id);
    expect(fake.purged).toContain(`harness:${group.id}`);
    // 之前做好的成果留在画布里
    expect(fake.purged).not.toContain(`canvas:${group.id}`);
    expect(
      (
        await pool.query('select count(*)::int n from conversations where id=$1 or parent_id=$1', [
          group.id,
        ])
      ).rows[0].n,
    ).toBe(0);
  });

  it('金库空了：叫 AI 不开一轮，它那条消息写着金库空了；存入后就能用', async () => {
    const group = await setup();
    vault.balances.set(group.id, 0);
    await say(member, group.id, '排一下流程', 'claude');
    expect(fake.starts).toHaveLength(0);
    expect((await groups.get(owner, group.id)).messages.at(-1)).toMatchObject({
      role: 'assistant',
      status: 'failed',
      error: '金库空了，存入后群里的 AI 才能用',
    });
    await expect(groups.deposit(randomUUID(), group.id, 5)).rejects.toMatchObject({
      statusCode: 404,
    });
    await groups.deposit(member, group.id, 5_000_000);
    await say(member, group.id, '再排一下流程', 'claude');
    expect(fake.starts.at(-1)).toMatchObject({ payerId: group.id, actorId: member });
  });

  it('群在哪干活：群主定（他的电脑上记着是他的），谁叫 AI 都在那里做；换地方从头开始；确认卡群主点', async () => {
    const group = await setup();
    expect(await groups.get(owner, group.id)).toMatchObject({
      home: { workplace: { kind: 'cloud' }, permissions: { mode: 'auto' } },
      homeUnset: true,
    });
    expect((await groups.get(member, group.id)).homeUnset).toBeUndefined();
    const workplace = { kind: 'device' as const, deviceId: 'device-0001', folder: 'D:\\活动' };
    await expect(
      place.setHome(member, group.id, { workplace, permissions: { mode: 'manual' } }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await place.setHome(owner, group.id, { workplace, permissions: { mode: 'manual' } });
    const mine = { ...workplace, userId: owner };
    expect(await groups.get(member, group.id)).toMatchObject({
      home: { workplace: mine, permissions: { mode: 'manual' } },
    });
    // 成员叫 AI：在群主的电脑上做，花的钱记在成员头上
    await say(member, group.id, '整理一下文件夹', 'claude');
    const start = fake.starts[0]!;
    const runId = String(start.runId);
    expect(start).toMatchObject({ actorId: member, workplace: mine });
    // 确认卡：群主点，「以后都允许」记进群的权限
    const card = confirmation();
    activity.confirmations = [card];
    await until(async () =>
      (await groups.get(member, group.id)).confirmations.length ? true : undefined,
    );
    const press = (userId: string) =>
      place.confirm({
        userId,
        groupId: group.id,
        confirmationId: card.id,
        decision: 'always',
        requestId: 'r',
      });
    await expect(press(member)).rejects.toMatchObject({ statusCode: 403 });
    expect(await press(owner)).toMatchObject({ id: card.id, status: 'allowed' });
    expect(decisions).toEqual([{ id: card.id, runId, decision: 'always' }]);
    expect((await groups.get(owner, group.id)).home?.permissions).toEqual({
      mode: 'manual',
      always: ['command'],
    });
    // 有一轮在做：不能换地方；做完换到云端，下一轮从头开始
    const cloud = { workplace: { kind: 'cloud' as const }, permissions: { mode: 'auto' as const } };
    await expect(place.setHome(owner, group.id, cloud)).rejects.toMatchObject({
      code: 'turn_active',
    });
    activity.confirmations = [];
    finish(runId, '整理好了');
    await idle(group.id);
    await place.setHome(owner, group.id, cloud);
    await say(owner, group.id, '再看看', 'claude');
    expect(fake.starts[1]).toMatchObject({ workplace: { kind: 'cloud' } });
    expect(fake.starts[1]!.continueFrom).toBeUndefined();
  });
});
