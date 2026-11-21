-- ============================================================
-- 任务写入安全化（2026-11-18 误删事故的根治）
--
-- 事故根因：save_task_items 带 DELETE ... tid NOT IN (传入列表)，
-- 是「全量同步」语义 —— 前端传空数组就把该计划下所有任务删光。
--
-- 改法：任务已拆成 task_items 独立表，一行一个任务、单独编辑。
--   1) save_task_items 只做逐条 upsert，彻底去掉 DELETE。
--      传空数组 = 零写入、零删除，天然不可能误删。
--   2) 删除只能走显式 delete_task_item(plan_id, tid)，一次一条。
--   3) ord 优先取任务自带的 ord（随 serialize 一起传），
--      没有才退回数组顺序 —— 兼容尚未更新的旧版客户端。
--
-- 执行：每条语句各自一次 exec_sql(mode=migrate)。
-- ============================================================

-- 1) 纯 upsert：不再删除任何未传入的任务。
CREATE OR REPLACE FUNCTION public.save_task_items(p_plan_id uuid, p_items jsonb)
RETURNS integer
LANGUAGE plpgsql
AS $function$
DECLARE
  v_rows jsonb;
  v_cnt integer;
BEGIN
  v_rows := COALESCE(p_items, '[]'::jsonb);

  INSERT INTO public.task_items
    (plan_id, tid, owner_id, ord, status, started_at, finished_at, reward, title, subject, data)
  SELECT
    p_plan_id,
    COALESCE(NULLIF(e.value->>'tid', ''), md5(p_plan_id::text || ':' || e.ordinality::text)),
    auth.uid(),
    -- 新前端每条任务都带 ord；旧前端没有 ord 时按数组顺序兜底
    COALESCE((e.value->>'ord')::integer, (e.ordinality - 1)::integer),
    COALESCE(e.value->>'status', 'pending'),
    NULLIF(e.value->>'started_at', '')::bigint,
    NULLIF(e.value->>'finished_at', '')::bigint,
    COALESCE((e.value->>'reward')::integer, 0),
    COALESCE(e.value->>'title', ''),
    e.value->>'subject',
    e.value
  FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS e(value, ordinality)
  ON CONFLICT (plan_id, tid) DO UPDATE SET
    ord = EXCLUDED.ord,
    status = EXCLUDED.status,
    started_at = EXCLUDED.started_at,
    finished_at = EXCLUDED.finished_at,
    reward = EXCLUDED.reward,
    title = EXCLUDED.title,
    subject = EXCLUDED.subject,
    data = EXCLUDED.data;

  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt;
END;
$function$;

-- 2) 唯一允许删除任务的入口：显式指定 plan_id + tid，一次一条。
CREATE OR REPLACE FUNCTION public.delete_task_item(p_plan_id uuid, p_tid text)
RETURNS boolean
LANGUAGE plpgsql
AS $function$
DECLARE
  v_cnt integer;
BEGIN
  DELETE FROM public.task_items WHERE plan_id = p_plan_id AND tid = p_tid;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt > 0;
END;
$function$;

-- 3) 权限：沿用现有函数的授权范围（SECURITY INVOKER，RLS 照常生效）。
REVOKE EXECUTE ON FUNCTION public.save_task_items(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_task_items(uuid, jsonb) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.delete_task_item(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_task_item(uuid, text) TO anon, authenticated;
