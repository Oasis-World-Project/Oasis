-- phase: migrate
-- migrate:up
-- 一个群就是一份会话（用户 2026-12-01 定）：群这一行自己开一轮，群里的 AI 轮流在这一份会话、这一个工作目录里做，
-- 不再各有席位、成员的家、云端任务几份会话。
-- 群在哪干活：原来按成员记在 group_members.home，现在记在群这一行（workplace、permissions），用群主的那份；
-- 在他电脑上的记着是他的电脑（userId：谁叫 AI 都在那台电脑上做）。
update conversations g
   set workplace = case
         when m.home->'workplace'->>'kind' = 'device'
           then (m.home->'workplace') || jsonb_build_object('userId', g.owner_id::text)
         else m.home->'workplace'
       end,
       permissions = m.home->'permissions'
  from group_members m
 where g.kind = 'group' and m.conversation_id = g.id and m.user_id = g.owner_id and m.home is not null;
-- 成员的家、群里的云端任务那几份会话不要了（它们的消息本来就写在群上；harness 里的会话由它自己清掉没人用的）
delete from conversations where kind = 'home' or (kind = 'task' and options->>'room' = 'group');
-- 群里的 AI 只是名单：清掉它们当会话时记的东西
update conversations
   set turn = null, last_run_id = null, heard_seq = 0, options = options - 'filesSeen' - 'forget'
 where kind = 'seat';
-- 群里消息上记的哪份会话写的、点名给哪份会话、过程只给谁看：都不要了（任务卡上的 seat 留着：那张卡的成果在
-- 画布里记在那份会话名下）
update messages set data = data - 'session' - 'seat' - 'only'
 where kind <> 'task' and data ?| array['session', 'seat', 'only']
   and conversation_id in (select id from conversations where kind = 'group');

-- migrate:down
-- 删掉的会话、消息上的记号回不来：群在哪干活回到没定过（各人的家也是空的）
update conversations set workplace = null, permissions = null, heard_seq = 0, last_run_id = null
 where kind = 'group';
