-- phase: contract
-- migrate:up
-- 思考档位去掉「关」（用户 2026-12-03 定：dsh 不认这一档，选了它的 AI 每一轮都起不来）：
-- 选过「关」的改回没选（用这个型号最高的一档）。
update user_ai_settings s
   set profiles = (
     select coalesce(jsonb_object_agg(key, case when value->>'thinking' = 'off' then value - 'thinking' else value end), '{}'::jsonb)
       from jsonb_each(s.profiles)
   )
 where exists (select 1 from jsonb_each(s.profiles) where value->>'thinking' = 'off');

-- migrate:down
-- 选过「关」的已经改成没选，回不去；不用做什么
select 1;
