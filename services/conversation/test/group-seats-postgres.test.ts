// 群里的 AI 的会话怎么停、怎么清：群主和引来这一轮的人能停下；移出正在做的 AI 停下它这一轮、排在它后面的不做了；
// 解散群清掉每个 AI 的会话和群的工作目录；金库空了不开工；群在哪干活由群主定，换地方每个 AI 从头开始、确认卡群主点。
// 真实数据库 + 假 harness / agent / model-gateway / canvas。
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { groupAis } from './support/group-ai-fixture.ts';
import { activity, confirmation, decisions, fake, until } from './support/turn-fixture.ts';

describe.skipIf(!process.env.TEST_DATABASE_URL)(
  '群里的 AI：停下、移出、解散、金库、在哪干活',
  () => {
    const { ctx, setup, mentionsOf, say, seatOf, finish, idle } = groupAis('group_seats_test');
    const { pool, owner, member, vault } = ctx;

    it('停下：群主和引来这一轮的人可以；移出正在做的 AI 停下它这一轮、排在它后面的不做了；解散群清掉每个 AI 的会话和工作目录、成果留着', async () => {
      const group = await setup();
      await say(member, group.id, '做一张海报', 'claude');
      const runId = String(fake.starts[0]!.runId);
      await expect(ctx.groups.stopRun(randomUUID(), group.id, runId)).rejects.toMatchObject({
        statusCode: 404,
      });
      await ctx.groups.stopRun(member, group.id, runId);
      expect(fake.stops).toEqual([runId]);
      await ctx.groups.send(owner, group.id, '再做一张', randomUUID(), mentionsOf(['claude']), {
        attachments: [],
        refs: [],
        dispatch: 'local',
      });
      expect((await ctx.groups.get(owner, group.id)).queue).toHaveLength(1);
      await expect(ctx.groups.removeAi(member, group.id, 'claude')).rejects.toMatchObject({
        statusCode: 403,
      });
      const seats = [await seatOf(group.id, 'claude'), await seatOf(group.id, 'glm')];
      await ctx.groups.removeAi(owner, group.id, 'claude');
      expect((await ctx.groups.get(owner, group.id)).queue).toEqual([]);
      expect(fake.stops).toEqual([runId, runId]);
      await ctx.groups.removeAi(owner, group.id, 'glm');
      expect((await ctx.groups.get(owner, group.id)).ais).toEqual([]);
      fake.purged.length = 0;
      await ctx.groups.destroy(owner, group.id, 'r');
      expect(vault.dissolved).toContain(group.id);
      expect(fake.purged).toEqual(
        expect.arrayContaining([...seats, group.id].map((id) => `harness:${id}`)),
      );
      // 之前做好的成果留在画布里
      expect(fake.purged.some((item) => item.startsWith('canvas:'))).toBe(false);
      expect(
        (
          await pool.query(
            'select count(*)::int n from conversations where id=$1 or parent_id=$1',
            [group.id],
          )
        ).rows[0].n,
      ).toBe(0);
    });

    it('金库空了：叫 AI 不开一轮，它那条消息写着金库空了；存入后就能用', async () => {
      const group = await setup();
      vault.balances.set(group.id, 0);
      await say(member, group.id, '排一下流程', 'claude');
      expect(fake.starts).toHaveLength(0);
      expect((await ctx.groups.get(owner, group.id)).messages.at(-1)).toMatchObject({
        role: 'assistant',
        status: 'failed',
        error: '金库空了，存入后群里的 AI 才能用',
      });
      await expect(ctx.groups.deposit(randomUUID(), group.id, 5)).rejects.toMatchObject({
        statusCode: 404,
      });
      await ctx.groups.deposit(member, group.id, 5_000_000);
      await say(member, group.id, '再排一下流程', 'claude');
      expect(fake.starts.at(-1)).toMatchObject({ payerId: group.id, actorId: member });
    });

    it('群在哪干活：群主定（他的电脑上记着是他的），谁叫 AI 都在那里做；换地方每个 AI 从头开始；确认卡群主点', async () => {
      const group = await setup();
      expect(await ctx.groups.get(owner, group.id)).toMatchObject({
        home: { workplace: { kind: 'cloud' }, permissions: { mode: 'auto' } },
        homeUnset: true,
      });
      expect((await ctx.groups.get(member, group.id)).homeUnset).toBeUndefined();
      const workplace = { kind: 'device' as const, deviceId: 'device-0001', folder: 'D:\\活动' };
      await expect(
        ctx.place.setHome(member, group.id, { workplace, permissions: { mode: 'manual' } }),
      ).rejects.toMatchObject({ statusCode: 403 });
      await ctx.place.setHome(owner, group.id, { workplace, permissions: { mode: 'manual' } });
      const mine = { ...workplace, userId: owner };
      expect(await ctx.groups.get(member, group.id)).toMatchObject({
        home: { workplace: mine, permissions: { mode: 'manual' } },
      });
      // 成员叫 AI：在群主的电脑上做，花的钱记在成员头上
      await say(member, group.id, '整理一下文件夹', 'claude');
      const start = fake.starts[0]!;
      const runId = String(start.runId);
      expect(start).toMatchObject({ actorId: member, workplace: mine, place: group.id });
      // 确认卡：群主点，「以后都允许」记进群的权限
      const card = confirmation();
      activity.confirmations = [card];
      await until(async () =>
        (await ctx.groups.get(member, group.id)).confirmations.length ? true : undefined,
      );
      const press = (userId: string) =>
        ctx.place.confirm({
          userId,
          groupId: group.id,
          confirmationId: card.id,
          decision: 'always',
          requestId: 'r',
        });
      await expect(press(member)).rejects.toMatchObject({ statusCode: 403 });
      expect(await press(owner)).toMatchObject({ id: card.id, status: 'allowed' });
      expect(decisions).toEqual([{ id: card.id, runId, decision: 'always' }]);
      expect((await ctx.groups.get(owner, group.id)).home?.permissions).toEqual({
        mode: 'manual',
        always: ['command'],
      });
      // 有 AI 在做：不能换地方；做完换到云端，每个 AI 下一轮从头开始
      const cloud = {
        workplace: { kind: 'cloud' as const },
        permissions: { mode: 'auto' as const },
      };
      await expect(ctx.place.setHome(owner, group.id, cloud)).rejects.toMatchObject({
        code: 'turn_active',
      });
      activity.confirmations = [];
      finish(runId, '整理好了');
      await idle(group.id);
      await ctx.place.setHome(owner, group.id, cloud);
      await say(owner, group.id, '再看看', 'claude');
      expect(fake.starts[1]).toMatchObject({ workplace: { kind: 'cloud' } });
      expect(fake.starts[1]!.continueFrom).toBeUndefined();
    });
  },
);
