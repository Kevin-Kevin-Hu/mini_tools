-- =====================================================================
-- 目标系统上线自检（只读，不改任何数据）
-- 用途：执行 mp_goals.sql 之后逐条跑一遍，确认表 / RLS / 策略 / 索引都对。
-- 每条单独一次 exec_sql（只读查询，任何 mode 都行）。
-- =====================================================================

-- 1. 列定义：重点看 child_user_id / start_date / due_date 是 text，
--    weight / target_count 是 integer，parent_id 是 uuid 且有 ON DELETE CASCADE。
SELECT ordinal_position, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'goals'
ORDER BY ordinal_position;

-- 2. RLS 是否真的开了（注意：describe_table 的 RLSOn 字段是工具 bug，要看这里）
SELECT c.relname, c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'public' AND c.relname = 'goals';

-- 3. 策略必须是两条（owner + family），且 family 的 USING / WITH CHECK 都带
--    owner_id = auth.uid() OR 前缀；少一条就会出现「没家庭的人建不了目标」。
SELECT policyname, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'goals'
ORDER BY policyname;

-- 4. 索引：goals_child_parent_ord_idx 用于「某孩子的某父目标下的子目标」列表
SELECT indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename = 'goals'
ORDER BY indexname;

-- 5. 数据体检（建了目标之后再看）：
--    每个孩子的目标数、一级目标数、以及有多少子目标（应为 0，建表后本来就空）
SELECT child_user_id,
       count(*) AS total,
       count(*) FILTER (WHERE parent_id IS NULL) AS roots,
       count(*) FILTER (WHERE parent_id IS NOT NULL) AS children,
       count(*) FILTER (WHERE status = 'done') AS done
FROM public.goals
GROUP BY child_user_id
ORDER BY total DESC;

-- 6. 脏数据检查：parent_id 指向不存在的目标（应为 0 行）
SELECT g.id, g.title, g.parent_id
FROM public.goals g
LEFT JOIN public.goals p ON p.id = g.parent_id
WHERE g.parent_id IS NOT NULL AND p.id IS NULL;
