// conversation：私聊和群聊。私聊里的 AI 就是干活的主 AI：用户说一句开一轮（harness 的一次运行），
// 一轮进行中说的话是插话；这里跟进每一轮，把 AI 说的话和做的步骤写进消息，结束时成品登记进画布。
// 群里的每个 AI 有一个席位，它的一轮和私聊的是同一套，消息写进群里。好友和人与人的私聊也在这里。
import { fileURLToPath } from 'node:url';
import { OASIS_HEADERS } from '@oasis/contracts/common';
import { AiUsage } from '@oasis/contracts/model-gateway';
import { createPostgres, createServiceClient, startService } from '@oasis/service-kit';
import { registerFriendRoutes } from './api/friend-routes.ts';
import { registerGroupFileRoutes } from './api/group-file-routes.ts';
import { registerGroupRoutes } from './api/group-routes.ts';
import { registerRoutes } from './api/routes.ts';
import { conversationEnv } from './config.ts';
import { createConversationRepo } from './repo/conversation-repo.ts';
import { createFriendRepo } from './repo/friend-repo.ts';
import { createGroupAssignRepo } from './repo/group-assign-repo.ts';
import { createGroupFilesRepo } from './repo/group-files-repo.ts';
import { createGroupRepo } from './repo/group-repo.ts';
import { createRoomEditRepo } from './repo/room-edit-repo.ts';
import { createGroupSeats } from './repo/group-seats.ts';
import { createGroupTalk } from './repo/group-talk.ts';
import { createLeases } from './repo/leases.ts';
import { createConfirmations } from './service/confirmations.ts';
import { createDmService } from './service/dm-service.ts';
import { createFriendService } from './service/friend-service.ts';
import { createGroupAssign } from './service/group-assign.ts';
import { createGroupBrief } from './service/group-brief.ts';
import { createGroupFiles } from './service/group-files.ts';
import { createGroupPlace } from './service/group-place.ts';
import { createGroupService } from './service/group-service.ts';
import { createGroupSpeak } from './service/group-speak.ts';
import { createGroupTurns } from './service/group-turns.ts';
import { createProfiles } from './service/profiles.ts';
import { createPurge } from './service/purge.ts';
import { createRoomEdit } from './service/room-edit.ts';
import { createRoomWake } from './service/room-wake.ts';
import { createTaskRemove } from './service/task-remove.ts';
import { createTurns } from './service/turns.ts';
import { createVault } from './service/vault.ts';

/** 多久看一次有没有别的实例丢下的一轮（它的跟进租约过期后接手） */
const SWEEP_MS = 30_000;

await startService({
  name: 'conversation',
  env: conversationEnv,
  resources: async ({ config, logger }) => ({
    postgres: createPostgres(config.DATABASE_URL, logger),
  }),
  migrationsDir: fileURLToPath(new URL('../migrations', import.meta.url)),
  routes: (app, { config, resources, logger }) => {
    const repo = createConversationRepo(resources.postgres.pool);
    const agent = createServiceClient('agent', config.AGENT_URL, { timeoutMs: 5_000 });
    const modelGateway = createServiceClient('model-gateway', config.MODEL_GATEWAY_URL, {
      timeoutMs: 10_000,
    });
    // 登记成品要从 harness 复制文件，可能要一会儿
    const canvas = createServiceClient('canvas', config.CANVAS_URL, { timeoutMs: 600_000 });
    const harness = createServiceClient('harness', config.HARNESS_URL, { timeoutMs: 30_000 });
    const vault = createVault(
      createServiceClient('billing', config.BILLING_URL, { timeoutMs: 10_000 }),
    );
    const groupFilesRepo = createGroupFilesRepo(resources.postgres.pool);
    const files = createGroupFiles({
      repo: groupFilesRepo,
      canvas,
      harness,
      logger,
      maxFiles: config.GROUP_FILES_MAX,
      handoverBytes: config.GROUP_FILES_HANDOVER_BYTES,
    });
    const rooms = createRoomWake();
    const turns = createTurns({
      repo,
      agent,
      harness,
      canvas,
      modelGateway,
      logger,
      changed: rooms.wake,
      pollMs: config.TURN_POLL_MS,
      funded: vault.funded,
    });
    const purge = createPurge({ harness, modelGateway, canvas });
    const dms = createDmService({
      repo,
      agent,
      harness,
      canvas,
      modelGateway,
      turns,
      purge,
      logger,
    });
    registerRoutes(
      app,
      dms,
      createTaskRemove({ store: repo, groupFiles: groupFilesRepo, canvas, changed: rooms.wake }),
      (userId, since) =>
        modelGateway.json('GET', `/internal/v1/usage?since=${encodeURIComponent(since)}`, {
          headers: { [OASIS_HEADERS.payerId]: userId },
          schema: AiUsage,
        }),
    );
    const groupRepo = createGroupRepo(resources.postgres.pool, {
      members: config.GROUP_MAX_MEMBERS,
      groups: config.GROUP_MAX_PER_USER,
      messagesPerMinute: config.GROUP_MESSAGES_PER_MINUTE,
      ais: config.GROUP_MAX_AIS,
    });
    const profiles = createProfiles({
      identity: createServiceClient('identity', config.IDENTITY_URL, { timeoutMs: 5_000 }),
      logger,
      onName: (profile) => groupRepo.syncName(profile.id, profile.name),
    });
    const seats = createGroupSeats(resources.postgres.pool);
    const brief = createGroupBrief({ files, seats, agent, logger });
    const groupTurns = createGroupTurns({ store: repo, seats, turns, brief, logger });
    /** 每个群在这一份服务上现在有几条推送连着；「有人开着这个群」要几份服务一起认，隔一会儿记进库里 */
    const watching = new Map<string, number>();
    const leases = createLeases(resources.postgres.pool);
    const speak = createGroupSpeak({
      talk: createGroupTalk(resources.postgres.pool),
      groupTurns,
      agent,
      modelGateway,
      logger,
      model: config.GROUP_JUDGE_MODEL,
      quietMs: config.GROUP_QUIET_MS,
      watched: (groupId) => leases.alive(groupId),
    });
    const assign = createGroupAssign({
      repo: createGroupAssignRepo(resources.postgres.pool),
      seats,
      store: repo,
      turns,
      groupTurns,
      speak,
      logger,
    });
    registerGroupRoutes(
      app,
      createGroupService({
        repo: groupRepo,
        seats,
        store: repo,
        turns,
        groupTurns,
        agent,
        profiles,
        files,
        brief,
        speak,
        assign,
        purge,
        vault,
        logger,
      }),
      createGroupPlace({
        repo: groupRepo,
        store: repo,
        seats,
        files: groupFilesRepo,
        confirmations: createConfirmations({ repo, modelGateway }),
        logger,
      }),
      createRoomEdit({
        repo: createRoomEditRepo(resources.postgres.pool),
        store: repo,
        purge,
        files,
        changed: rooms.wake,
      }),
      config.GROUP_STREAMS_PER_USER,
      watching,
      rooms,
    );
    registerGroupFileRoutes(app, files);
    registerFriendRoutes(
      app,
      createFriendService({
        repo: createFriendRepo(resources.postgres.pool, {
          friends: config.FRIEND_MAX,
          pending: config.FRIEND_REQUESTS_PENDING,
        }),
        profiles,
        files,
      }),
    );
    const resume = () =>
      void turns
        .resumeAll()
        .catch((err: unknown) => logger.warn({ err }, '接着跟进没结束的轮失败，稍后再试'));
    /**
     * 隔一会儿的那一遍。接着跟进没结束的轮：每一份服务都做（每个对话有自己的租约，不会重复）。
     * 看群里谁想开口、推进分工单：开几份服务也只让一份做（不然「自己起话头」会各掷一次骰子）。
     */
    const rounds = async () => {
      await leases.touch([...watching.keys()], SWEEP_MS * 2.5);
      if (!(await leases.tick('group-rounds', SWEEP_MS * 0.8))) return;
      await leases.prune();
      await speak
        .sweep(SWEEP_MS)
        .catch((err: unknown) => logger.warn({ err }, '看群里有没有 AI 想开口失败，稍后再试'));
      await assign
        .sweep()
        .catch((err: unknown) => logger.warn({ err }, '推进分工单失败，稍后再试'));
    };
    const sweep = setInterval(() => {
      resume();
      void rounds().catch((err: unknown) => logger.warn({ err }, '隔一会儿的那一遍没做成'));
    }, SWEEP_MS);
    sweep.unref();
    app.addHook('onReady', async () => resume());
    app.addHook('onClose', async () => {
      clearInterval(sweep);
      speak.close();
      await turns.close();
    });
  },
});
