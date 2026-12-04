// 回归场景共用的小工具：开私聊说第一句话、等一轮做完（出错了说「继续」）、按一轮找消息、
// harness 里的每一轮、模拟持久卷被清掉。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { literal, query } from '../db.mjs';
import { marker } from '../fake-provider.mjs';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * 模拟持久卷被清掉（docker volume prune、换了机器）：删掉这个会话的工作目录和 dsh 会话。
 * 一轮做完沙箱会空着留一会儿、还挂着卷，先连它一起删掉
 */
export function dropWorkspace(sessionId) {
  const listed = spawnSync(
    'docker',
    ['ps', '-aq', '--filter', `label=oasis.session-id=${sessionId}`],
    { encoding: 'utf8' },
  );
  const containers = listed.stdout.split('\n').filter(Boolean);
  if (containers.length) spawnSync('docker', ['rm', '-f', ...containers], { stdio: 'ignore' });
  for (const name of [`oasis-workspace-${sessionId}`, `oasis-sessions-${sessionId}`]) {
    const result = spawnSync('docker', ['volume', 'rm', name], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`删不掉持久卷 ${name}：${result.stderr.trim()}`);
  }
}

/** 现在开着的沙箱容器（给了 sessionId 只要这份会话的） */
export const sandboxes = (sessionId) =>
  spawnSync(
    'docker',
    [
      'ps',
      '-q',
      '--no-trunc',
      '--filter',
      sessionId ? `label=oasis.session-id=${sessionId}` : 'label=oasis.component=harness-sandbox',
    ],
    { encoding: 'utf8' },
  )
    .stdout.split('\n')
    .filter(Boolean);

/** 这个会话的持久工作目录还在不在（群里几个 AI 共用的那一个按群的 ID 认） */
export const workspaceExists = (sessionId) =>
  spawnSync('docker', ['volume', 'inspect', `oasis-workspace-${sessionId}`], { stdio: 'ignore' })
    .status === 0;
/** 共用工作目录里的一份会话（群里一个 AI 的）它自己那部分还在不在 */
export const sessionExists = (sessionId) =>
  spawnSync('docker', ['volume', 'inspect', `oasis-sessions-${sessionId}`], { stdio: 'ignore' })
    .status === 0;

/** 群里各个 AI 在群的工作目录里做的每一轮（按开始的先后） */
export const runsIn = (placeId) =>
  query(
    'harness',
    `select id, status, session_id, conversation_id, error from runs where place_id = ${literal(placeId)} order by created_at`,
  );

/** 这个对话在 harness 里的每一轮（按开始的先后） */
export const runsOf = (conversationId) =>
  query(
    'harness',
    `select id, status, session_id, continue_from, cloud, error from runs where conversation_id = ${literal(conversationId)} order by created_at`,
  );

/**
 * 开一个私聊、说第一句话（带上场景标记），返回对话 ID（场景结束时删掉）。extra 是随这句话带的东西：
 * 要它是一个任务（有任务卡）就带 `{ dispatch: 'local' }`——是不是任务由用户定，派送出去的才是
 */
export async function start(t, scenario, text, extra = {}) {
  const conversationId = await t.user.openDm();
  t.track(conversationId);
  await t.user.say(conversationId, `${text} ${marker(scenario, 1)}`, extra);
  return conversationId;
}

/** 等这一轮做完；出错了就像用户一样说「继续」（第 say 句话的脚本），再等一次。返回全部消息 */
export async function settle(t, conversationId, label, scenario, say) {
  let messages = await t.user.waitTurn(conversationId, label);
  const last = aiOf(messages).at(-1);
  if (last?.status === 'failed') {
    t.log(`这一轮出错了（${last.error}），说「继续」`);
    await t.user.say(conversationId, `继续 ${marker(scenario, say)}`);
    messages = await t.user.waitTurn(conversationId, `${label}（继续）`);
  }
  return messages;
}

/** AI 说的话（一轮插过话会分成几条）；给了 runId 只要这一轮的 */
export const aiOf = (messages, runId) =>
  messages.filter(
    (m) =>
      m.role === 'assistant' &&
      m.kind === 'text' &&
      (runId === undefined || m.data.runId === runId),
  );

/** 一轮的任务卡（派送出去的那一轮才有） */
export const cardOf = (messages, runId) =>
  messages.find((m) => m.kind === 'task' && m.data.runId === runId);
