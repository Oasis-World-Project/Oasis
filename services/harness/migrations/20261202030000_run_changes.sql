-- phase: expand
-- contract-plan: 不适用（只新增一列）
-- migrate:up
-- 在用户电脑上的一轮：结束时记下项目里改了、新建了哪些文件（相对项目文件夹，桌面版按修改时间报上来）。
-- 用户 2026-12-02 定：本地修 bug 这类活也是一个任务；能直接看的进画布，代码这类只在任务里列出来。
alter table runs add column changes jsonb not null default '[]'::jsonb;

-- migrate:down
alter table runs drop column changes;
