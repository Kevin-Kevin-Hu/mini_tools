-- =====================================================================
-- 任务排序：事件驱动的服务端挪位（2026-12-20）
--
-- 规则（用户拍板）：
--   三段固定次序：running（最上）→ pending（中间）→ done（最下）。
--   每次「任务发生状态变更 / 新建」时，当场把那一条挪到目标段：
--     start（pending→running）      → 最顶
--     finish（running→done）        → done 段最前（每次完成都排已完成最前 = 完成倒序）
--     undo（done/running→pending）  → 第一个 done 之前（pending 段末尾）
--     create（新建）                → 第一个 done 之前（pending 段末尾）
--   其余任务的相对顺序一律不动，最后整段重编号 ord=0..n-1。
--
-- 架构（用户明确要求）：
--   1. 一个统一函数 reorder_task(变更类型, 变更对象) 封装全部挪位逻辑；
--   2. 后端事件函数（apply_star_event / save_task_items）完成后自动调用它；
--   3. 前端零感知排序：只管「写成功后重拉」，顺序永远来自服务端 ord。
--
-- 关键约束：
--   - 挪位触发由服务端比对「更新前后 status」自己判定，不信前端 action：
--     改奖励(kind=adjust)、补录时间(action=manual) 状态不变 → 绝不挪位。
--   - 并发挪位用 FOR UPDATE 把当天所有任务行锁住串行化；谁后调整谁生效。
--   - 幂等：apply_star_event 重复事件直接返回，不重复挪位。
--
-- 执行：每条语句各自一次 exec_sql(mode=migrate)。
--   本脚本重建 apply_star_event（基于 mp_flat_plan.sql 的 text 日期版）
--   与 save_task_items（基于 mp_quota_enforce.sql 的额度门禁版），
--   务必两条都整体替换，不要只跑其中一条。
-- =====================================================================

-- ---------- 1. 统一挪位函数 ----------
-- 只改 ord，不改 status / 时间 / 积分；调用方负责先把 status 写好。
-- p_event_type 白名单：start / finish / undo_start / undo_finish / create。
CREATE OR REPLACE FUNCTION public.reorder_task(
  p_child_id   text,
  p_plan_date  text,
  p_tid        text,
  p_event_type text
) RETURNS void
LANGUAGE plpgsql VOLATILE
AS $function$
DECLARE
  v_tids      text[];
  v_statuses  text[];
  v_rest_tids text[] := '{}';
  v_rest_st   text[] := '{}';
  v_final     text[];
  v_n         integer;
  v_m         integer;
  v_cur       integer;
  v_ins       integer;
  v_i         integer;
BEGIN
  IF p_event_type NOT IN ('start', 'finish', 'undo_start', 'undo_finish', 'create') THEN
    RETURN;
  END IF;

  -- 锁当天所有任务行：并发事件串行，第二个会看到第一个挪完的顺序
  PERFORM 1 FROM public.task_items
   WHERE child_user_id = p_child_id AND plan_date = p_plan_date
   FOR UPDATE;

  SELECT array_agg(tid ORDER BY ord), array_agg(status ORDER BY ord)
    INTO v_tids, v_statuses
    FROM public.task_items
   WHERE child_user_id = p_child_id AND plan_date = p_plan_date;

  v_n := COALESCE(array_length(v_tids, 1), 0);
  IF v_n = 0 THEN RETURN; END IF;

  -- 找被挪动任务的当前位置（1-based）
  v_cur := 0;
  FOR v_i IN 1..v_n LOOP
    IF v_tids[v_i] = p_tid THEN v_cur := v_i; EXIT; END IF;
  END LOOP;
  IF v_cur = 0 THEN RETURN; END IF;  -- 并发删除等：任务已不存在，不挪

  -- 摘出被挪动任务，其余保持原相对顺序（同步维护 status，供锚点判断）
  FOR v_i IN 1..v_n LOOP
    IF v_i <> v_cur THEN
      v_rest_tids := array_append(v_rest_tids, v_tids[v_i]);
      v_rest_st   := array_append(v_rest_st, v_statuses[v_i]);
    END IF;
  END LOOP;
  v_m := COALESCE(array_length(v_rest_tids, 1), 0);

  -- 算插入点（1-based，插到 v_ins 之前；= v_m+1 表示末尾）
  IF p_event_type = 'start' THEN
    v_ins := 1;  -- 进行中置顶
  ELSE
    -- finish / undo / create：插到第一个 done 之前；没有 done 就末尾
    v_ins := v_m + 1;
    FOR v_i IN 1..v_m LOOP
      IF v_rest_st[v_i] = 'done' THEN v_ins := v_i; EXIT; END IF;
    END LOOP;
  END IF;

  -- 组装最终顺序并重编号 ord = 0..n-1
  v_final := COALESCE(v_rest_tids[1:v_ins-1], '{}'::text[])
          || ARRAY[p_tid]
          || COALESCE(v_rest_tids[v_ins:v_m], '{}'::text[]);
  FOR v_i IN 1..array_length(v_final, 1) LOOP
    UPDATE public.task_items SET ord = v_i - 1
     WHERE child_user_id = p_child_id AND plan_date = p_plan_date AND tid = v_final[v_i];
  END LOOP;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.reorder_task(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.reorder_task(text, text, text, text) TO anon, authenticated;

-- ---------- 2. apply_star_event：状态更新后自动挪位 ----------
-- 基于线上真实版（pg_get_functiondef 回读，比 mp_flat_plan.sql 多了两行）：
--   assert_child_access —— 越权防护，绝不能丢；
--   set_config('app.ledger_write','1',true) —— 账本触发器守卫，漏掉则加分全失败。
-- 额外加「读旧状态 → 判事件 → 挪位」；child_users 行锁仍在幂等检查之前。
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
  v_meta      jsonb;
  v_balance   integer;
  v_old_st    text;
  v_new_st    text;
  v_move_type text;
BEGIN
  -- 线上真实版就有：越权防护，重建时必须保留
  PERFORM public.assert_child_access(p_child_id, true);
  SELECT meta INTO v_meta
    FROM public.child_users WHERE id = p_child_id::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'child_user not found or not visible'; END IF;
  v_balance := GREATEST(0, COALESCE((v_meta->>'stars')::integer, 0));

  IF EXISTS (SELECT 1 FROM public.star_ledger WHERE id = p_event_id) THEN
    RETURN jsonb_build_object('balance', v_balance, 'applied', false);
  END IF;

  -- 读更新前状态：挪位判定只认它，不信前端 action
  SELECT status INTO v_old_st
    FROM public.task_items
   WHERE child_user_id = p_child_id AND plan_date = p_plan_date AND tid = p_tid;
  IF NOT FOUND THEN RAISE EXCEPTION 'task not found or not visible'; END IF;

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

  -- 仅在状态真的变化时挪位；manual / adjust / 纯编辑都不动顺序
  v_new_st := COALESCE(p_task->>'status', 'pending');
  IF v_old_st IS DISTINCT FROM v_new_st THEN
    IF     v_old_st = 'pending' AND v_new_st = 'running' THEN v_move_type := 'start';
    ELSIF  v_old_st = 'running' AND v_new_st = 'done'    THEN v_move_type := 'finish';
    ELSIF  v_old_st = 'done'    AND v_new_st = 'pending' THEN v_move_type := 'undo_finish';
    ELSIF  v_old_st = 'running' AND v_new_st = 'pending' THEN v_move_type := 'undo_start';
    END IF;
  END IF;
  IF v_move_type IS NOT NULL THEN
    PERFORM public.reorder_task(p_child_id, p_plan_date, p_tid, v_move_type);
  END IF;

  v_balance := GREATEST(0, v_balance + COALESCE(p_delta, 0));
  -- 线上真实版就有：账本触发器守卫，漏掉则 INSERT star_ledger 被拒
  PERFORM set_config('app.ledger_write', '1', true);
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

REVOKE EXECUTE ON FUNCTION public.apply_star_event(text, text, text, text, jsonb, integer, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_star_event(text, text, text, text, jsonb, integer, text, jsonb) TO anon, authenticated;

-- ---------- 3. save_task_items：新增行自动插到已完成之前 ----------
-- 基于 mp_quota_enforce.sql 的额度门禁版；额外收集新增 tid 并在 upsert 后挪位。
-- 已存在的行（改名/拖动/整批重写）不触发挪位，尊重手动排序。
CREATE OR REPLACE FUNCTION public.save_task_items(
  p_child_id text, p_plan_date text, p_items jsonb
) RETURNS integer
LANGUAGE plpgsql VOLATILE
AS $function$
DECLARE
  v_rows     jsonb;
  v_cnt      integer;
  v_family   text;
  v_res      jsonb;
  r          record;
  v_new_tids text[] := '{}';
  v_tid      text;
BEGIN
  v_rows := COALESCE(p_items, '[]'::jsonb);

  -- 收集本次真正新增的 tid（额度门禁通道之外也要收，migrate 直写同样挪位）
  FOR r IN
    SELECT COALESCE(NULLIF(e.value->>'tid', ''),
                    md5(p_child_id || ':' || p_plan_date || ':' || e.ordinality::text)) AS tid
      FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS e(value, ordinality)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.task_items ti
       WHERE ti.child_user_id = p_child_id
         AND ti.plan_date = p_plan_date
         AND ti.tid = r.tid
    ) THEN
      v_new_tids := array_append(v_new_tids, r.tid);
    END IF;
  END LOOP;

  -- 额度门禁（2026-12-06 服务端强制）：客户端角色才拦；migrate 管理通道放过
  IF current_user IN ('anon', 'authenticated') THEN
    v_family := public.family_code_of_child(p_child_id);
    IF COALESCE(v_family, '') <> '' THEN
      FOR r IN
        SELECT COALESCE(NULLIF(e.value->>'tid', ''),
                        md5(p_child_id || ':' || p_plan_date || ':' || e.ordinality::text)) AS tid
          FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS e(value, ordinality)
      LOOP
        CONTINUE WHEN EXISTS (
          SELECT 1 FROM public.task_items ti
           WHERE ti.child_user_id = p_child_id
             AND ti.plan_date = p_plan_date
             AND ti.tid = r.tid
        );
        v_res := public.quota_consume(v_family, 'task', 1, 'task:' || r.tid, 'task', r.tid,
                   jsonb_build_object('child_id', p_child_id, 'date', p_plan_date));
        IF NOT COALESCE((v_res->>'applied')::boolean, false) THEN
          RAISE EXCEPTION '额度不足：今日新建任务次数已用完（剩余 %），升级青铜/钻石会员可获得更多额度',
            COALESCE(v_res->>'balance', '0');
        END IF;
      END LOOP;
    END IF;
  END IF;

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

  -- 新增行插到「第一个已完成任务之前」；多条按传入顺序依次归位
  FOREACH v_tid IN ARRAY v_new_tids LOOP
    PERFORM public.reorder_task(p_child_id, p_plan_date, v_tid, 'create');
  END LOOP;

  RETURN v_cnt;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.save_task_items(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_task_items(text, text, jsonb) TO anon, authenticated;

-- ---------- 4. 只读自检 ----------
-- SELECT proname FROM pg_proc WHERE proname IN ('reorder_task','apply_star_event','save_task_items');
-- SELECT prosrc FROM pg_proc WHERE proname = 'apply_star_event' AND proargtypes::text LIKE '%25%'; -- 应含 reorder_task
-- SELECT prosrc FROM pg_proc WHERE proname = 'save_task_items'; -- 应含 quota_consume 与 reorder_task
-- 手工验证：新建任务应插在第一个已完成之前；完成任务应排到已完成段最前；
--           拖动排序后任务顺序应保持；改奖励/补录时间不应改变顺序。

-- ---------- 5. 回滚 ----------
-- 用 mp_flat_plan.sql 第 4 节恢复 apply_star_event；
-- 用 mp_quota_enforce.sql 第 2 节恢复 save_task_items；
-- DROP FUNCTION IF EXISTS public.reorder_task(text, text, text, text);
-- =====================================================================
