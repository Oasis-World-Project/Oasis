-- phase: expand
-- contract-plan: 不适用（只新增一列和一张新表，没有被替换的旧结构需要收缩）
-- migrate:up
-- 「云端派送」：用户打开开关发的事，做它的那一轮可以租云端机器（cloud = true）。
alter table runs add column cloud boolean not null default false;

-- 云端机器：一段对话最多一台，按那段对话记（删对话、开新话题时一起删）。新建一张表：机器不是一轮，
-- 跨好几轮留着（歇着不收钱）；也不是会话的持久工作目录（那份在执行器上，机器在 E2B 另开）。
-- running_since、hold_call_id：正在跑的这一段从什么时候起、算力冻结是哪一笔（歇下时按时长结算）；
-- run_id、payer_id、actor_id：这一段记在哪一轮、花谁的钱。
create table machines (
  conversation_id uuid primary key,
  size text not null check (size in ('standard', 'medium', 'large')),
  machine_id text not null,
  running_since timestamptz,
  hold_call_id uuid,
  run_id uuid,
  payer_id uuid,
  actor_id uuid,
  last_used_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- migrate:down
drop table machines;
alter table runs drop column cloud;
