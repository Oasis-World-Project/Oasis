-- phase: expand
-- contract-plan: 不适用（只加一个有默认值的列，没有旧结构需要收缩）
-- migrate:up
-- 这次调用是不是被模型服务拒绝了这个型号（地区、账号、型号下架）：不再按报错原文认。原来只认
-- 「not available in your region」这一句，2026-11-28 线上 OpenRouter 换成别的说法后就认不出了，用户看到的是原始报文。
alter table calls add column refused boolean not null default false;

-- migrate:down
alter table calls drop column refused;
