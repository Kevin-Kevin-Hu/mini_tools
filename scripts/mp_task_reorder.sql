-- =====================================================================
-- 任务排序：事件驱动的服务端挪位（2026-12-20，最终抽象版）
--
-- 规则（用户拍板）：
--   三段固定次序：running（最上）→ pending（中间）→ done（最下）。
--   除人工拖动外，任何状态变更都把变更对象插到「变更后状态所在组的第一位」：
--     running → 列表最顶
--     pending → 进行中之后、所有待办之前
--     done    → 所有待办之后、其他已完成之前（完成倒序）
--   其余任务的相对顺序一律不动，最后整段重编号 ord=0..n-1。
--
-- 完全抽象（用户要求）：
--   - apply_star_event 只判「状态是否变化」(IS DISTINCT FROM)，不枚举任何状态转换；
--   - reorder_task 用状态组顺序数组算秩，插入点 = 第一个秩 ≥ 目标秩的其余任务位置，
--     没有就末尾。加组/改组序只改 GROUP_ORDER 一处，不再写 if 分支。
--
-- 关键约束：
--   - 服务端比对「更新前后 status」自己判定，不信前端 action：
--     改奖励(kind=adjust)、补录时间(action=manual) 状态不变 → 绝不挪位。
--   - 并发挪位用 FOR UPDATE 把当天任务行锁住串行；谁后调整谁生效。
--   - 幂等：apply_star_event 重复事件直接返回，不重复挪位。
--   - 人工拖动直接写 ord，不经过本脚本任何逻辑。
--
-- 执行：每条语句各自一次 exec_sql(mode=migrate)。
--   因 reorder_task 参数名变更（p_event_type → p_target_status）不能 CREATE OR REPLACE，
--   先 DROP 两个调用方函数，再 DROP reorder_task，然后依次重建三者。
-- =====================================================================

-- ---------- 0. 先 DROP 三个旧函数（重建前置） ----------
DROP FUNCTION IF EXISTS public.apply_star_event(text, text, text, text, jsonb, integer, text, jsonb);
DROP FUNCTION IF EXISTS public.save_task_items(text, text, jsonb);
DROP FUNCTION IF EXISTS public.reorder_task(text, text, text, text);

-- ---------- 1. 统一挪位函数（完全抽象） ----------
-- p_target_status = 变更后的状态（running / pending / done）。
-- 只改 ord，不改 status / 时间 / 积分；调用方负责先把 status 写好。
CREATE OR REPLACE FUNCTION public.reorder_task(
  p_child_id       text,
  p_plan_date      text,
  p_tid            text,
  p_target_status  text
) RETURNS void
LANGUAGE plpgsql VOLATILE
AS $function$
DECLARE
  GROUP_ORDER text[] := ARRAY['running', 'pending', 'done'];  -- 组序：只改这里
  v_target_rank integer;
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
  v_target_rank := array_position(GROUP_ORDER, p_target_status);
  IF v_target_rank IS NULL THEN RETURN; END IF;  -- 未知状态不挪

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

  -- 抽象插入点：第一个「秩 ≥ 目标秩」的其余任务之前；没有就末尾。
  -- running(1) → 秩全 ≥1 → 插到最顶；
  -- pending(2) → 第一个 pending/done 之前；done(3) → 第一个 done 之前。
  v_ins := v_m + 1;
  FOR v_i IN 1..v_m LOOP
    IF COALESCE(array_position(GROUP_ORDER, v_rest_st[v_i]), 0) >= v_target_rank THEN
      v_ins := v_i; EXIT;
    END IF;
  END LOOP;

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

-- ---------- 2. apply_star_event：状态变化即按新状态归位 ----------
-- 基于线上真实版（pg_get_functiondef 回读）：
--   assert_child_access —— 越权防护，绝不能丢；
--   set_config('app.ledger_write','1',true) —— 账本触发器守卫，漏掉则加分全失败。
-- 只判 IS DISTINCT FROM，不枚举任何状态转换。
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

  -- 完全抽象：只要状态变了，就按变更后状态归位；manual / adjust / 纯编辑不动
  v_new_st := COALESCE(p_task->>'status', 'pending');
  IF v_old_st IS DISTINCT FROM v_new_st THEN
    PERFORM public.reorder_task(p_child_id, p_plan_date, p_tid, v_new_st);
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

-- ---------- 3. save_task_items：新增行按自身状态归位 ----------
-- 基于 mp_quota_enforce.sql 的额度门禁版；额外收集新增 tid+status 并在 upsert 后归位。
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
  v_new_sts  text[] := '{}';
  v_i        integer;
BEGIN
  v_rows := COALESCE(p_items, '[]'::jsonb);

  -- 收集本次真正新增的 tid 及其状态（额度门禁通道之外也要收，migrate 直写同样归位）
  FOR r IN
    SELECT COALESCE(NULLIF(e.value->>'tid', ''),
                    md5(p_child_id || ':' || p_plan_date || ':' || e.ordinality::text)) AS tid,
           COALESCE(NULLIF(e.value->>'status', ''), 'pending') AS st
      FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS e(value, ordinality)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.task_items ti
       WHERE ti.child_user_id = p_child_id
         AND ti.plan_date = p_plan_date
         AND ti.tid = r.tid
    ) THEN
      v_new_tids := array_append(v_new_tids, r.tid);
      v_new_sts  := array_append(v_new_sts, r.st);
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

  -- 新增行按「自身状态所在组第一位」归位；多条按传入顺序依次归位
  FOR v_i IN 1..COALESCE(array_length(v_new_tids, 1), 0) LOOP
    PERFORM public.reorder_task(p_child_id, p_plan_date, v_new_tids[v_i], v_new_sts[v_i]);
  END LOOP;

  RETURN v_cnt;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.save_task_items(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_task_items(text, text, jsonb) TO anon, authenticated;

-- ---------- 4. 只读自检 ----------
-- SELECT proname FROM pg_proc WHERE proname IN ('reorder_task','apply_star_event','save_task_items');
-- SELECT prosrc FROM pg_proc WHERE proname = 'reorder_task'; -- GROUP_ORDER 数组 + array_position 比较
-- SELECT prosrc FROM pg_proc WHERE proname = 'apply_star_event'; -- IS DISTINCT FROM + reorder_task(..., v_new_st)
-- SELECT prosrc FROM pg_proc WHERE proname = 'save_task_items'; -- quota_consume 与 reorder_task(..., v_new_sts[i])
-- 手工验证：开始/撤销完成(变running)置顶；撤销开始/新建进待办组首；完成进已完成组首；
--           拖动排序后保持；改奖励/补录时间不变顺序。

-- ---------- 5. 回滚 ----------
-- 用 mp_flat_plan.sql 第 4 节恢复 apply_star_event（注意补回线上真实版的两行安全逻辑）；
-- 用 mp_quota_enforce.sql 第 2 节恢复 save_task_items；
-- DROP FUNCTION IF EXISTS public.reorder_task(text, text, text, text);
-- =====================================================================
