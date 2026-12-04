-- phase: expand
-- contract-plan: 不适用（只新增一列）
-- migrate:up
-- 群里每个 AI 一份会话、干活都在群的那一个工作目录里（用户 2026-12-05 定）：一轮记下它的工作目录是谁的
-- （群的 ID）。空的是这份会话自己一个工作目录（私聊，和以前一样）。
alter table runs add column place_id uuid;

-- migrate:down
alter table runs drop column place_id;
