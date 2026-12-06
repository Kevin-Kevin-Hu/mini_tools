-- 常用任务模板：孩子级别归属 + 预关联目标（2026-12-06 用户明确批准执行）。
-- 原 common_tasks 是账号/家庭共享（16 条：两 owner 同属家庭 26FJQS），
-- 现改成每个孩子一套：child_user_id 归属当前孩子，goal_id 预关联目标。
-- RLS 不变（家庭内共享），child_user_id / goal_id 只是业务过滤字段。
-- 已执行并回读核对：16 条全部归琪琪（言言暂不需要，列表为空）。

ALTER TABLE public.common_tasks ADD COLUMN IF NOT EXISTS child_user_id text NOT NULL DEFAULT '';

ALTER TABLE public.common_tasks ADD COLUMN IF NOT EXISTS goal_id text NOT NULL DEFAULT '';

-- 存量迁移：家庭 26FJQS 的 16 条全部归琪琪。
-- 用 owner_id IN (家庭成员) 而不是写死单个 owner：两账号共享，任一方建的模板都归孩子。
UPDATE public.common_tasks
SET child_user_id = 'ff482865-c0d8-4f0b-9a0e-46e825dba539'
WHERE child_user_id = ''
  AND owner_id IN (SELECT owner_id FROM public.family_members WHERE family_code = '26FJQS');

CREATE INDEX IF NOT EXISTS common_tasks_child_idx ON public.common_tasks (child_user_id);
