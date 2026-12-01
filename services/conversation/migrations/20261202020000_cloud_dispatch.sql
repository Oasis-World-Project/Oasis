-- phase: migrate
-- migrate:up
-- 「云端派送」（用户 2026-12-02 定）：私聊的「在云端做」、群里的「作为任务发布」都换成它。以前那样发的话
-- 都是派到云端的（各开一份云端任务的会话），消息上的记号 task 改叫 cloud。
update messages set data = (data - 'task') || '{"cloud": true}'::jsonb where data->>'task' = 'true';
update messages set data = data - 'task' where data ? 'task';
-- 早先的成员的家、云端任务那几行留着等删对话、解散群时清：取值范围里要有 home（20261201120100 的早先一版
-- 拿掉过它，这里放回，各处一致）
alter table conversations drop constraint conversations_kind_check;
alter table conversations add constraint conversations_kind_check
  check (kind in ('dm', 'group', 'seat', 'direct', 'task', 'home'));

-- migrate:down
update messages set data = (data - 'cloud') || '{"task": true}'::jsonb where data->>'cloud' = 'true';
