-- 常用任务模板支持完整编辑（与每日任务编辑浮层同款字段）。
-- 原 common_tasks 只有 title/detail/duration_min/rest_after_min/kind，
-- 这里补上科目、图标、星星、分类四列；均为可空默认值，老数据无需回填即可正常工作。
-- 2026-11-29 用户明确批准「4 个字段」后执行。

ALTER TABLE public.common_tasks ADD COLUMN IF NOT EXISTS subject text NOT NULL DEFAULT '';

ALTER TABLE public.common_tasks ADD COLUMN IF NOT EXISTS icon text NOT NULL DEFAULT '🌟';

ALTER TABLE public.common_tasks ADD COLUMN IF NOT EXISTS reward integer NOT NULL DEFAULT 1;

ALTER TABLE public.common_tasks ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT '学习';
