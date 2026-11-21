-- =====================================================================
-- 目标树（2026-11-16 待执行）
-- 应用：wbapp_05aJ7qUN2BFYi0c3ZA7Om3（EduPace 小程序）
--
-- 背景：现有链路是「孩子 → 计划(一天一份) → 任务(task_items)」。
-- 目标系统不另起一套平行系统，而是挂在这条链上做**派生汇总层**：
--   · goals 只存结构与权重，完成度永远现算、不落库（无一致性风险）；
--   · 任务通过 task_items.data.goal_id 关联（零表结构改动、零函数改动）；
--   · 父目标进度 = Σ(子进度 × 子权重) ÷ Σ权重。
--
-- 两个刻意的设计：
--   1) child_user_id 用 text：plans.child_user_id 就是 text（存 uuid 字符串、
--      无外键）。跟着它走，前端两个模块才能拿同一个值直接比对。
--   2) start_date / due_date 用 text（YYYY-MM-DD）：与 plans.plan_date 一致，
--      前端全链路按字符串处理，不引入 date → Date 的时区坑。
--
-- target_count（重要）：预设「这件事打算做多少次」。>0 时作为进度的固定分母，
--   解决习惯型目标（每天新增任务、分母天天变大、进度永远上不去）以及
--   「删掉没做的任务 → 分母变小 → 进度虚涨」两个失真问题。0 = 未设定，
--   回退为「按当前关联任务数」。
--
-- 执行方式：每条语句单独一次 exec_sql(mode=migrate)；
--           GRANT 必须先于 CREATE POLICY（两道独立门）。
-- 回滚：DROP TABLE public.goals（task_items 不受影响，goal_id 在 data jsonb 里）。
-- =====================================================================

-- ---------- 1. goals：目标树 ----------
CREATE TABLE IF NOT EXISTS public.goals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  child_user_id text NOT NULL DEFAULT '',        -- 与 plans.child_user_id 同类型（存 uuid 字符串）
  owner_id      text NOT NULL DEFAULT auth.uid(),
  parent_id     uuid REFERENCES public.goals(id) ON DELETE CASCADE, -- NULL = 一级目标
  title         text NOT NULL DEFAULT '',
  note          text NOT NULL DEFAULT '',
  icon          text NOT NULL DEFAULT '🎯',
  weight        integer NOT NULL DEFAULT 1,      -- 相对兄弟的权重（1~10，不必凑 100）
  status        text NOT NULL DEFAULT 'active',  -- active / done / archived
  progress_mode text NOT NULL DEFAULT 'auto',    -- auto（任务/子目标汇总）/ manual
  manual_pct    integer NOT NULL DEFAULT 0,      -- 无任务时的手动进度 0~100
  target_count  integer NOT NULL DEFAULT 0,      -- >0 时作固定分母
  created_by    text NOT NULL DEFAULT 'parent',  -- parent / child（孩子是否认领）
  start_date    text NOT NULL DEFAULT '',        -- YYYY-MM-DD
  due_date      text NOT NULL DEFAULT '',
  ord           integer NOT NULL DEFAULT 0,
  data          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goals_no_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);

CREATE INDEX IF NOT EXISTS goals_child_parent_ord_idx
  ON public.goals (child_user_id, parent_id, ord);
CREATE INDEX IF NOT EXISTS goals_owner_idx ON public.goals (owner_id);

ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.goals TO anon, authenticated;

-- ⚠️ USING / WITH CHECK 都必须带 `owner_id = auth.uid() OR` 前缀，
--    否则未加入家庭的用户连自己建的目标都写不进去（历史踩过的坑）。
DROP POLICY IF EXISTS goals_owner ON public.goals;
CREATE POLICY goals_owner ON public.goals FOR ALL TO anon, authenticated
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid());

-- 同家庭成员可互相读写（与 child_users / plans 的 family 策略保持同一形态）
DROP POLICY IF EXISTS goals_family ON public.goals;
CREATE POLICY goals_family ON public.goals FOR ALL TO anon, authenticated
USING (
  owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.family_members fm
    WHERE fm.owner_id = goals.owner_id
      AND fm.family_code IN (
        SELECT fm2.family_code FROM public.family_members fm2
        WHERE fm2.owner_id = auth.uid()
      )
  )
)
WITH CHECK (
  owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.family_members fm
    WHERE fm.owner_id = goals.owner_id
      AND fm.family_code IN (
        SELECT fm2.family_code FROM public.family_members fm2
        WHERE fm2.owner_id = auth.uid()
      )
  )
);
