// 群里每个 AI 一份自己的会话（用户 2026-12-05 定）：@ 谁谁马上开一轮，别的 AI 在不在忙不影响它；它自己正忙时
// @ 它、没 @ 谁的话马上作为插话送进去（它先回），派给它的新任务、让它改成果先送进去再排在它后面；每个 AI 听得到
// 别的 AI 做的每一段。停下、移出、金库、在哪干活见 group-seats-postgres.test.ts。
// 真实数据库 + 假 harness / agent / model-gateway / canvas。
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { groupAis } from './support/group-ai-fixture.ts';
import { event, fake, POSTER, until } from './support/turn-fixture.ts';

describe.skipIf(!process.env.TEST_DATABASE_URL)('群里的 AI：每个 AI 一份会话', () => {
  const { ctx, setup, mentionsOf, say, ai, seatOf, finish, idle, started, whoRan } =
    groupAis('group_turns_test');
  const { store, owner, member } = ctx;

  it('打开群备好干活的地方（第一个 AI 的会话、群的工作目录）；之后 @ 它开的那一轮设置和运行 ID 跟备的一字不差', async () => {
    const group = await setup();
    await ctx.groups.prepare(member, group.id, 'r');
    expect(fake.prepares).toHaveLength(1);
    expect(fake.prepares[0]).toMatchObject({
      conversationId: await seatOf(group.id, 'claude'),
      place: group.id,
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

  it('@ 一个 AI：它自己的会话开一轮（花群的金库、在群的工作目录里）；它在做时 @ 另一个 AI 不用等，马上开，听得到前一个在做什么', async () => {
    const group = await setup();
    await say(owner, group.id, '先随便聊一句');
    expect(fake.starts).toHaveLength(0);
    const sent = await say(owner, group.id, '预算按 60 人算', 'glm');
    const start = fake.starts[0]!;
    const glm = await seatOf(group.id, 'glm');
    expect(start).toMatchObject({
      conversationId: glm,
      place: group.id,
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
    fake.events.set(String(start.runId), [
      event(0, 'tool_call', { callId: 's1', name: 'bash', label: '算预算' }),
      event(1, 'assistant_text', { text: '按 60 人重算中' }),
    ]);
    await until(async () =>
      (await ctx.groups.get(owner, group.id)).messages.some((m) => m.content === '按 60 人重算中')
        ? true
        : undefined,
    );
    // 它还在做：@ 另一个 AI 马上开它自己的一轮，交给它群里新的话，连同前一个 AI 到目前为止做的
    await say(member, group.id, '你核对一下', 'claude');
    const next = await started(1);
    expect(next).toMatchObject({
      conversationId: await seatOf(group.id, 'claude'),
      place: group.id,
    });
    expect(next.continueFrom).toBeUndefined();
    expect(await whoRan(next.runId)).toBe('claude');
    expect(String(next.persona)).toContain('群里的 AI：DeepSeek（你）、DeepSeek');
    const heard = String(next.prompt);
    expect(heard).toContain('林夏 @DeepSeek：你核对一下');
    expect(heard).toContain('DeepSeek（AI）：按 60 人重算中（这一段还在做，下面是到目前为止的）');
    expect(heard).toContain('  - 算预算（在做）');
    // 两个 AI 同时在做：成员和群主看到的一样
    expect(await ai(group.id, 'glm', member)).toMatchObject({
      runId: start.runId,
      callers: [owner],
    });
    expect(await ai(group.id, 'claude', member)).toMatchObject({
      runId: next.runId,
      callers: [member],
    });
    // 前一个做完了；再插话给还在做的那个：做完的那一段再给它一次（不再标还在做）
    fake.events.set(String(start.runId), [
      event(0, 'tool_call', { callId: 's1', name: 'bash', label: '算预算' }),
      event(1, 'assistant_text', { text: '按 60 人重算中' }),
      event(2, 'tool_result', { callId: 's1', ok: true, text: 'ok' }),
      event(3, 'assistant_text', { text: '算好了' }),
    ]);
    Object.assign(fake.runs.get(String(start.runId))!, {
      status: 'succeeded',
      finishedAt: new Date().toISOString(),
    });
    await until(async () => (!(await store.find(glm))?.turn ? true : undefined));
    await say(owner, group.id, '还要多久', 'claude');
    const told = fake.interjections.at(-1)!;
    expect(told.runId).toBe(next.runId);
    expect(told.text).toContain('DeepSeek（AI）：按 60 人重算中');
    expect(told.text).toContain('算好了');
    expect(told.text).not.toContain('这一段还在做');
    expect(told.text).toContain('阿杰 在你做的时候 @ 了你。');
    finish(next.runId, '核对过了');
    await idle(group.id);
    // 每个 AI 接着自己的会话：只交给它没听过的，它自己说的不再给
    await say(owner, group.id, '再看看', 'glm');
    const again = await started(2);
    expect(again).toMatchObject({ conversationId: glm, continueFrom: start.runId });
    expect(String(again.prompt)).toContain('核对过了');
    expect(String(again.prompt)).not.toContain('预算按 60 人算');
    expect(String(again.prompt)).not.toContain('算好了');
    finish(again.runId, '看过了');
    await idle(group.id);
    expect((await store.find(group.id))?.options.lastKey).toBe('glm');
  });

  it('AI 正忙：@ 它、没 @ 谁的话马上插进它这一轮（正在做的每个都听到）；派给它的新任务先插话让它回、再排在它后面，做完接着单开一轮', async () => {
    const group = await setup();
    await say(owner, group.id, '写活动流程', 'claude');
    await say(owner, group.id, '算预算', 'glm');
    const [a, b] = [fake.starts[0]!.runId, fake.starts[1]!.runId];
    await say(member, group.id, '做到哪一步了');
    expect(fake.starts).toHaveLength(2);
    expect(fake.interjections.map((item) => item.runId).sort()).toEqual([a, b].sort());
    for (const item of fake.interjections) {
      expect(item.text).toContain('林夏：做到哪一步了');
      expect(item.text).toContain('林夏 在你做的时候在群里说的（没有 @ 谁）。');
    }
    await say(owner, group.id, '还要多久', 'claude');
    expect(fake.interjections.at(-1)).toMatchObject({ runId: a });
    expect(fake.interjections.at(-1)!.text).toContain('阿杰 在你做的时候 @ 了你。');
    expect(fake.interjections).toHaveLength(3);
    // 派给正忙的 AI 一个新任务：先送进去让它回一句，再排在它后面
    await ctx.groups.send(owner, group.id, '再做一张海报', randomUUID(), mentionsOf(['claude']), {
      attachments: [],
      refs: [],
      dispatch: 'local',
    });
    expect(fake.starts).toHaveLength(2);
    expect(fake.interjections.at(-1)).toMatchObject({ runId: a });
    expect(fake.interjections.at(-1)!.text).toContain(
      '阿杰 在你做的时候@ 了你，用「本地派送」派了一个新任务。这件事要单开一轮来做：等你手上这件做完接着做。',
    );
    const seen = await ctx.groups.get(member, group.id);
    expect(seen.queue).toEqual([{ key: 'claude', seq: seen.messages.at(-1)!.seq }]);
    finish(a, '流程写好了');
    const queued = await started(2);
    expect(queued).toMatchObject({ continueFrom: a, actorId: owner });
    expect(await whoRan(queued.runId)).toBe('claude');
    expect(String(queued.prompt)).toContain(
      '这句你上一轮做的时候已经看过、回过了，现在单开这一轮来做。',
    );
    expect((await ctx.groups.get(member, group.id)).queue).toEqual([]);
    finish(b, '预算好了');
    finish(queued.runId, '海报好了');
    await idle(group.id);
    // 一句话 @ 两个：两个同时开
    await say(owner, group.id, '你俩各提一个意见', 'glm', 'claude');
    expect(fake.starts).toHaveLength(5);
    expect(
      new Set([await whoRan(fake.starts[3]!.runId), await whoRan(fake.starts[4]!.runId)]),
    ).toEqual(new Set(['glm', 'claude']));
    finish(fake.starts[3]!.runId, '意见一');
    finish(fake.starts[4]!.runId, '意见二');
    await idle(group.id);
  });

  it('插话赶上那一轮在收尾送不进去：它做完马上接着看这句；@ 全体在闲着的 AI 里挑一个先出来', async () => {
    const group = await setup();
    const sent = await say(member, group.id, '大家各介绍一句', 'all');
    expect(sent.messages.find((m) => m.role === 'user')).toMatchObject({
      data: { lead: 'claude' },
    });
    const first = String(fake.starts[0]!.runId);
    expect(String(fake.starts[0]!.prompt)).toContain(
      '轮到你了：林夏 @ 了全体 AI，判断下来你最对口，由你先出来负责。',
    );
    // claude 正忙：再对全体说的话由闲着的 glm 先出来
    const busy = await say(owner, group.id, '谁来写个开场白', 'all');
    expect(busy.messages.find((m) => m.role === 'user')).toMatchObject({ data: { lead: 'glm' } });
    expect(await whoRan(fake.starts[1]!.runId)).toBe('glm');
    fake.interjectStatus = 409;
    await say(owner, group.id, '顺便说下预算');
    fake.interjectStatus = 202;
    expect(fake.interjections).toHaveLength(0);
    finish(first, '我先来');
    const after = await started(2);
    expect(await whoRan(after.runId)).toBe('claude');
    expect(String(after.prompt)).toContain('阿杰（群主）：顺便说下预算');
    expect(String(after.prompt)).toContain('当时没能送进你那一轮');
    finish(after.runId, '预算是 5 万');
    // glm 当时也在做、也没送进去：它做完也马上接着看这句
    finish(fake.starts[1]!.runId, '开场白写好了');
    const glm = await started(3);
    expect(await whoRan(glm.runId)).toBe('glm');
    expect(String(glm.prompt)).toContain('阿杰（群主）：顺便说下预算');
    finish(glm.runId, '收到');
    await idle(group.id);
    expect(fake.starts).toHaveLength(4);
  });

  it('云端派送、让 AI 改成果：都是它自己会话里的一轮（云端派送的能租云端机器）；它正忙时先插话让它回、再排着', async () => {
    const group = await setup();
    await ctx.groups.send(owner, group.id, '渲染一段动画', randomUUID(), [], {
      attachments: [],
      refs: [],
      dispatch: 'cloud',
    });
    const first = fake.starts[0]!;
    expect(first).toMatchObject({
      conversationId: await seatOf(group.id, 'claude'),
      cloud: true,
    });
    expect(String(first.prompt)).toContain(
      '用「云端派送」派出一个任务，判断下来你最对口，由你先出来负责',
    );
    expect(String(first.prompt)).toContain('「云端派送」：重活放到租来的云端机器上做');
    await ctx.groups.send(owner, group.id, '标题再大一点', randomUUID(), mentionsOf(['claude']), {
      attachments: [],
      refs: [],
      artifacts: [POSTER],
    });
    expect(fake.interjections).toHaveLength(1);
    expect(fake.interjections[0]!.text).toContain('阿杰 在你做的时候让你改一个任务的成果。');
    finish(first.runId, '动画做好了');
    const revise = await started(1);
    expect(String(revise.prompt)).toContain('轮到你了：阿杰 让你改这个任务的成果。');
    expect(String(revise.prompt)).toContain('要改的成果');
    finish(revise.runId, '改好了');
    await idle(group.id);
  });

  it('一次派送叫了两个 AI：同时开工、同一个任务箱（箱子跟任务走）；在箱子里接着说没点名的，交给最近做它的那个 AI', async () => {
    const group = await setup();
    await ctx.groups.send(
      owner,
      group.id,
      '做一张海报',
      randomUUID(),
      mentionsOf(['claude', 'glm']),
      {
        attachments: [],
        refs: [],
        dispatch: 'local',
      },
    );
    expect(fake.starts).toHaveLength(2);
    const cards = async () =>
      (await ctx.groups.get(owner, group.id, { after: 0 })).messages.filter(
        (m) => m.kind === 'task',
      );
    expect(await cards()).toHaveLength(1);
    // 一个做完了、另一个还在做：任务还在进行中，两轮都记在卡上
    finish(fake.starts[0]!.runId, '图做好了');
    const firstSeat = await seatOf(group.id, String(await whoRan(fake.starts[0]!.runId)));
    await until(async () => (!(await store.find(firstSeat))?.turn ? true : undefined));
    const [half] = await cards();
    expect(half!.data).toMatchObject({ status: 'running', finishedAt: null, runs: { length: 2 } });
    finish(fake.starts[1]!.runId, '字写好了');
    await idle(group.id);
    const [card] = await cards();
    expect(card!.data).toMatchObject({
      status: 'done',
      via: 'local',
      ais: ['claude', 'glm'],
      runs: [fake.starts[0]!.runId, fake.starts[1]!.runId],
    });
    await ctx.groups.send(owner, group.id, '标题再大一点', randomUUID(), [], {
      attachments: [],
      refs: [],
      box: card!.id,
    });
    const boxed = await started(2);
    expect(await whoRan(boxed.runId)).toBe('glm');
    expect(String(boxed.prompt)).toContain('在任务箱里接着说这个任务的事');
    const [again] = await cards();
    expect(again!.data).toMatchObject({ status: 'running', runs: { length: 3 } });
    // 这一轮还在做时在箱子里再说一句：作为插话送进去，写明是在它做的这个任务箱里说给它的（没有 @ 它）
    await ctx.groups.send(owner, group.id, '字体换成黑体', randomUUID(), [], {
      attachments: [],
      refs: [],
      box: card!.id,
    });
    expect(fake.interjections.at(-1)).toMatchObject({ runId: boxed.runId });
    expect(fake.interjections.at(-1)!.text).toContain(
      '阿杰 最后这句是点开你正在做的这个任务、在任务箱里说的：任务箱里没 @ 谁的话是说给做这个任务的 AI 的。',
    );
    finish(boxed.runId, '改好了');
    await idle(group.id);
    await expect(
      ctx.groups.send(owner, group.id, '说给不存在的箱子', randomUUID(), [], {
        attachments: [],
        refs: [],
        box: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'task_not_found' });
  });
});
