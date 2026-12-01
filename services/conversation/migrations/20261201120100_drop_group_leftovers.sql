-- phase: contract
-- migrate:up
-- 一个群一份会话以后（20261201120000）：成员的家这一种会话、按成员记的「家在哪」都不用了；AI 做的文件不再
-- 交进群文件，群文件上按来源记的「登记过哪一版」也不用了。
drop index if exists conversations_home_once;
alter table conversations drop constraint conversations_kind_check;
alter table conversations add constraint conversations_kind_check
  check (kind in ('dm', 'group', 'seat', 'direct', 'task'));
alter table group_members drop column home;
alter table group_files drop column seen;

-- migrate:down
alter table group_files add column seen jsonb not null default '{}';
alter table group_members add column home jsonb;
alter table conversations drop constraint conversations_kind_check;
alter table conversations add constraint conversations_kind_check
  check (kind in ('dm', 'group', 'seat', 'direct', 'task', 'home'));
create unique index conversations_home_once
  on conversations (parent_id, model_key, (options->>'member')) where kind = 'home';
