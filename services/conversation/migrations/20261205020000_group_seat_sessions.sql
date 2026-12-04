-- phase: migrate
-- migrate:up
-- 群里每个 AI 一份自己的会话（用户 2026-12-05 定）：正在做的一轮、接着哪一轮、听到群里第几条、排在它后面的事记在
-- 名单上它那一行（kind = 'seat'），不再记在群这一行。
-- 原来全群共用的那份会话不接着用了：群这一行上的这几样清掉；每个 AI 第一次开工时开一份新会话，把群里最近的话交给它
-- （它那一行的 heard_seq 归零）。群里的消息、任务卡、群文件、在哪干活都不动；群的工作目录里还拿到过哪些群文件
-- 不再算（下一个 AI 开工时全部拷一遍）。正在做的那一轮（部署时在跑的）跟不上了，由 harness 自己做完。
update conversations
   set turn = null, last_run_id = null, heard_seq = 0,
       options = options - 'queue' - 'filesSeen'
 where kind = 'group';
update conversations
   set turn = null, last_run_id = null, heard_seq = 0,
       options = options - 'queue' - 'partial'
 where kind = 'seat';

-- migrate:down
-- 共用的那份会话回不来：回退后每个群下一轮开一份新的共用会话（群这一行上本来就清空了）；AI 各自那一行清掉
update conversations
   set turn = null, last_run_id = null, heard_seq = 0,
       options = options - 'queue' - 'partial'
 where kind = 'seat';
