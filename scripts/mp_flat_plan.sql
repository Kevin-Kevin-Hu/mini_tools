-- =====================================================================
-- 干掉 plans 中间层：task_items 直接挂 child_user_id + plan_date
--
-- 背景（2026-11-29）：延后1天走「查/建计划 → 算 ord → UPDATE」四段独立请求，
-- 出现「这边没了、那边没出来」的丢任务。根因是 plans 这层：
--   1) 目标计划查不到就新建，重复请求会造出同一天的两份计划（实测 11-30 两份）；
--   2) UPDATE 匹配 0 行不算错，前端照常移除本地任务。
--
-- 改法：
--   - task_items 加 child_user_id / plan_date 两列，从 plans 回填；任务直接属于「孩子 + 日期」。
--   - 延后收敛成单个 RPC postpone_task：行锁 + 存在性校验 + 一次 UPDATE，
--     0 行立即抛异常回滚，绝不出现半截状态。
--   - plans 表原样保留、task_items.plan_id 保留（改为可空）作为历史映射与回滚兜底，
--     代码不再读写它们。回滚 = 让前端恢复旧版 + 按 plan_id 回填即可。
--
-- 执行：每条语句各自一次 exec_sql(mode=migrate)。
-- =====================================================================

-- ---------- 1. 加列 + 回填 ----------
ALTER TABLE public.task_items ADD COLUMN IF NOT EXISTS child_user_id text;
ALTER TABLE public.task_items ADD COLUMN IF NOT EXISTS plan_date text;

UPDATE public.task_items ti
   SET child_user_id = p.child_user_id,
       plan_date = p.plan_date
  FROM public.plans p
 WHERE ti.plan_id = p.id
   AND (ti.child_user_id IS NULL OR ti.plan_date IS NULL);

-- 有孤儿行就中止，不允许带着 NULL 往下走
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.task_items WHERE child_user_id IS NULL OR plan_date IS NULL) THEN
    RAISE EXCEPTION '存在未回填 task_items（plan_id 无对应计划），请先人工处理';
  END IF;
END $$;

ALTER TABLE public.task_items ALTER COLUMN child_user_id SET NOT NULL;
ALTER TABLE public.task_items ALTER COLUMN plan_date SET NOT NULL;
-- plan_id 保留作回滚映射，但新行不再有它
ALTER TABLE public.task_items ALTER COLUMN plan_id DROP NOT NULL;

-- ---------- 2. 唯一约束 / 索引切换 ----------
ALTER TABLE public.task_items DROP CONSTRAINT IF EXISTS task_items_plan_id_tid_key;
ALTER TABLE public.task_items
  ADD CONSTRAINT task_items_child_date_tid_key UNIQUE (child_user_id, plan_date, tid);
DROP INDEX IF EXISTS public.task_items_plan_ord_idx;
CREATE INDEX IF NOT EXISTS task_items_child_date_ord_idx
  ON public.task_items (child_user_id, plan_date, ord);

-- ---------- 3. 写入函数改造（参数从 plan_id uuid → child_user_id + plan_date） ----------
DROP FUNCTION IF EXISTS public.save_task_items(uuid, jsonb);
CREATE OR REPLACE FUNCTION public.save_task_items(
  p_child_id text, p_plan_date text, p_items jsonb
) RETURNS integer
LANGUAGE plpgsql VOLATILE
AS $function$
DECLARE v_rows jsonb; v_cnt integer;
BEGIN
  v_rows := COALESCE(p_items, '[]'::jsonb);
  INSERT INTO public.task_items
    (child_user_id, plan_date, tid, owner_id, ord, status,
     started_at, finished_at, reward, title, subject, data)
  SELECT p_child_id, p_plan_date,
         COALESCE(NULLIF(e.value->>'tid', ''), md5(p_child_id || ':' || p_plan_date || ':' || e.ordinality::text)),
         auth.uid(),
         COALESCE((e.value->>'ord')::integer, (e.ordinality - 1)::integer),
         COALESCE(e.value->>'status', 'pending'),
         NULLIF(e.value->>'started_at', '')::bigint,
         NULLIF(e.value->>'finished_at', '')::bigint,
         COALESCE((e.value->>'reward')::integer, 0),
         COALESCE(e.value->>'title', ''),
         e.value->>'subject',
         e.value
  FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS e(value, ordinality)
  ON CONFLICT (child_user_id, plan_date, tid) DO UPDATE SET
     ord = EXCLUDED.ord, status = EXCLUDED.status,
     started_at = EXCLUDED.started_at, finished_at = EXCLUDED.finished_at,
     reward = EXCLUDED.reward, title = EXCLUDED.title,
     subject = EXCLUDED.subject, data = EXCLUDED.data;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt;
END;
$function$;

DROP FUNCTION IF EXISTS public.delete_task_item(uuid, text);
CREATE OR REPLACE FUNCTION public.delete_task_item(
  p_child_id text, p_plan_date text, p_tid text
) RETURNS boolean
LANGUAGE plpgsql VOLATILE
AS $function$
DECLARE v_cnt integer;
BEGIN
  DELETE FROM public.task_items
   WHERE child_user_id = p_child_id AND plan_date = p_plan_date AND tid = p_tid;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt > 0;
END;
$function$;

-- 删整天任务：dp-select 的「删除计划」要一次性清掉某天（仍先二次确认）
CREATE OR REPLACE FUNCTION public.delete_day_tasks(
  p_child_id text, p_plan_date text
) RETURNS integer
LANGUAGE plpgsql VOLATILE
AS $function$
DECLARE v_cnt integer;
BEGIN
  DELETE FROM public.task_items WHERE child_user_id = p_child_id AND plan_date = p_plan_date;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt;
END;
$function$;

-- ---------- 4. 状态事件函数：p_plan_id uuid → p_plan_date text ----------
DROP FUNCTION IF EXISTS public.apply_star_event(text, text, uuid, text, jsonb, integer, text, jsonb);
CREATE OR REPLACE FUNCTION public.apply_star_event(
  p_event_id text,
  p_child_id text,
  p_plan_date text,
  p_tid      text,
  p_task     jsonb,
  p_delta    integer,
  p_kind     text,
  p_ref      jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $function$
DECLARE
  v_meta    jsonb;
  v_balance integer;
BEGIN
  SELECT meta INTO v_meta
    FROM public.child_users WHERE id = p_child_id::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'child_user not found or not visible'; END IF;
  v_balance := GREATEST(0, COALESCE((v_meta->>'stars')::integer, 0));

  IF EXISTS (SELECT 1 FROM public.star_ledger WHERE id = p_event_id) THEN
    RETURN jsonb_build_object('balance', v_balance, 'applied', false);
  END IF;

  UPDATE public.task_items SET
      status      = COALESCE(p_task->>'status', 'pending'),
      started_at  = NULLIF(p_task->>'started_at', '')::bigint,
      finished_at = NULLIF(p_task->>'finished_at', '')::bigint,
      reward      = COALESCE((p_task->>'reward')::integer, 0),
      title       = COALESCE(p_task->>'title', ''),
      subject     = p_task->>'subject',
      data        = p_task
   WHERE child_user_id = p_child_id AND plan_date = p_plan_date AND tid = p_tid;
  IF NOT FOUND THEN RAISE EXCEPTION 'task not found or not visible'; END IF;

  v_balance := GREATEST(0, v_balance + COALESCE(p_delta, 0));
  INSERT INTO public.star_ledger
    (id, child_user_id, owner_id, kind, delta, balance_after, ref)
  VALUES (p_event_id, p_child_id, auth.uid(), p_kind,
          COALESCE(p_delta, 0), v_balance, COALESCE(p_ref, '{}'::jsonb));
  UPDATE public.child_users
     SET meta = jsonb_set(COALESCE(meta, '{}'::jsonb), '{stars}', to_jsonb(v_balance), true)
   WHERE id = p_child_id::uuid;
  RETURN jsonb_build_object('balance', v_balance, 'applied', true);
END;
$function$;

-- ---------- 5. 延后1天：单事务原子 ----------
-- 幂等：目标日已有同 tid 直接返回成功（弱网重试不会二次挪动）；
-- 源行不存在 / 非 pending / UPDATE 0 行一律抛异常，前端据此重拉云端真相。
CREATE OR REPLACE FUNCTION public.postpone_task(
  p_child_id  text,
  p_from_date text,
  p_tid       text,
  p_to_date   text
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $function$
DECLARE v_ord integer; v_cnt integer; v_status text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.task_items
              WHERE child_user_id = p_child_id AND plan_date = p_to_date AND tid = p_tid) THEN
    RETURN jsonb_build_object('moved', true, 'already', true, 'date', p_to_date);
  END IF;

  -- 行锁：并发延后同一任务时串行，第二个会看到源行已挪走
  SELECT status INTO v_status
    FROM public.task_items
   WHERE child_user_id = p_child_id AND plan_date = p_from_date AND tid = p_tid
   FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION '源任务不存在或已延后'; END IF;
  IF COALESCE(v_status, 'pending') <> 'pending' THEN
    RAISE EXCEPTION '只有未开始的任务才能延后';
  END IF;

  SELECT COALESCE(MAX(ord), -1) + 1 INTO v_ord
    FROM public.task_items WHERE child_user_id = p_child_id AND plan_date = p_to_date;

  UPDATE public.task_items SET plan_date = p_to_date, ord = v_ord
   WHERE child_user_id = p_child_id AND plan_date = p_from_date AND tid = p_tid;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  IF v_cnt <> 1 THEN RAISE EXCEPTION '延后失败：未改动任何任务'; END IF;

  RETURN jsonb_build_object('moved', true, 'already', false, 'date', p_to_date, 'ord', v_ord);
END;
$function$;

-- ---------- 6. 权限（函数签名变了，重新授权） ----------
REVOKE EXECUTE ON FUNCTION public.save_task_items(text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.delete_task_item(text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.delete_day_tasks(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.apply_star_event(text, text, text, text, jsonb, integer, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.postpone_task(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_task_items(text, text, jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_task_item(text, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_day_tasks(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_star_event(text, text, text, text, jsonb, integer, text, jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.postpone_task(text, text, text, text) TO anon, authenticated;
