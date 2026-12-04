// 群里的 AI 的测试共用（group-turns-postgres、group-seats-postgres）：一个临时库，真的群、名单、群文件、分工单，
// 假的 harness / agent / model-gateway / canvas（turn-fixture.ts）；建群、说话、让一轮做完、等 AI 都空下来这些帮手。
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import pg from 'pg';
import { pino } from 'pino';
import { afterAll, beforeAll } from 'vitest';
import { createConversationRepo } from '../../src/repo/conversation-repo.ts';
import { createGroupRepo } from '../../src/repo/group-repo.ts';
import { createGroupSeats } from '../../src/repo/group-seats.ts';
import type { GroupPlace } from '../../src/service/group-place.ts';
import { createGroupService, type GroupService } from '../../src/service/group-service.ts';
import { createPurge } from '../../src/service/purge.ts';
import { createTurns, type Turns } from '../../src/service/turns.ts';
import {
  befriend,
  fakeProfiles,
  fakeVault,
  groupAssign,
  groupFiles,
  groupPlaceOf,
  groupTurnsOf,
} from './group-fixture.ts';
import { client, event, fake, harnessUrl, othersUrl, until } from './turn-fixture.ts';

/** 在 describe 里调用：起一个临时库和群服务（beforeAll），用完删掉（afterAll） */
export function groupAis(name: string) {
  const schema = `${name}_${randomUUID().replaceAll('-', '')}`;
  const pool = new pg.Pool({
    connectionString: process.env.TEST_DATABASE_URL,
    options: `-c search_path=${schema}`,
  });
  const owner = randomUUID(),
    member = randomUUID();
  const store = createConversationRepo(pool);
  const nudged: string[] = [];
  const vault = fakeVault();
  const ctx = {
    pool,
    store,
    owner,
    member,
    nudged,
    vault,
    turns: undefined as unknown as Turns,
    groups: undefined as unknown as GroupService,
    place: undefined as unknown as GroupPlace,
  };
  beforeAll(async () => {
    await pool.query(`create schema ${schema}`);
    const root = new URL('../../migrations/', import.meta.url);
    for (const file of (await readdir(root)).filter((item) => item.endsWith('.sql')).sort()) {
      const sql = await readFile(new URL(file, root), 'utf8');
      await pool.query(sql.split('-- migrate:up')[1]!.split('-- migrate:down')[0]!);
    }
    const harness = client('harness', harnessUrl),
      canvas = client('canvas', othersUrl),
      modelGateway = client('model-gateway', othersUrl),
      agent = client('agent', othersUrl),
      logger = pino({ level: 'silent' });
    ctx.turns = createTurns({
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
    ctx.place = groupPlaceOf(pool, { repo, store, modelGateway });
    const groupTurns = groupTurnsOf(pool, { store, turns: ctx.turns });
    ctx.groups = createGroupService({
      repo,
      seats: createGroupSeats(pool),
      store,
      turns: ctx.turns,
      groupTurns,
      agent,
      profiles: fakeProfiles(
        new Map([
          [owner, '阿杰'],
          [member, '林夏'],
        ]),
      ),
      files: groupFiles(pool, canvas),
      assign: groupAssign(pool, { store, turns: ctx.turns, groupTurns }),
      speak: { nudge: (groupId) => void nudged.push(groupId) },
      purge: createPurge({ harness, modelGateway, canvas }),
      vault,
      logger,
    });
  });
  afterAll(async () => {
    await ctx.turns.close();
    await pool.query(`drop schema ${schema} cascade`);
    await pool.end();
  });

  const mentionsOf = (keys: string[]) =>
    keys.map((key) => (key === 'all' ? { kind: 'all' as const } : { kind: 'ai' as const, key }));
  return {
    ctx,
    mentionsOf,
    /** 群主建一个带两个 AI 的群，再拉一个成员 */
    async setup() {
      const group = await ctx.groups.create(
        owner,
        { title: '发布会', ais: ['claude', 'glm'], members: [], light: 'mint', speak: 'mention' },
        'r',
      );
      await befriend(pool, owner, member);
      await ctx.groups.addMember(owner, group.id, member, 'r');
      return group;
    },
    say: (who: string, id: string, content: string, ...keys: string[]) =>
      ctx.groups.send(who, id, content, randomUUID(), mentionsOf(keys)),
    ai: async (id: string, key: string, who = owner) =>
      (await ctx.groups.get(who, id)).ais.find((item) => item.key === key)!,
    /** 群里这个 AI 那一行（它的会话） */
    seatOf: async (groupId: string, key: string) =>
      (
        await pool.query<{ id: string }>(
          "select id from conversations where parent_id=$1 and kind='seat' and model_key=$2",
          [groupId, key],
        )
      ).rows[0]!.id,
    /** 这一轮说一句话、做完 */
    finish(runId: unknown, text: string) {
      fake.events.set(String(runId), [event(0, 'assistant_text', { text })]);
      Object.assign(fake.runs.get(String(runId))!, {
        status: 'succeeded',
        finishedAt: new Date().toISOString(),
      });
    },
    /** 等群里的 AI 都空下来 */
    idle: (id: string) =>
      until(async () => {
        const { rows } = await pool.query(
          "select 1 from conversations where parent_id=$1 and kind='seat' and turn is not null",
          [id],
        );
        return rows.length === 0 ? true : undefined;
      }),
    /** 第 n 个开的那一轮（等它开） */
    started: (n: number) => until(() => fake.starts[n]),
    /** 这一轮是哪个 AI 做的（群里它说的话记在它名下） */
    whoRan: async (runId: unknown) =>
      (
        await pool.query<{ author_id: string }>(
          "select author_id from messages where author_kind='ai' and kind='text' and data->>'runId'=$1 limit 1",
          [String(runId)],
        )
      ).rows[0]?.author_id,
  };
}
