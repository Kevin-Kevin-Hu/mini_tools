-- =====================================================================
-- 额度消耗收进服务端写接口（2026-12-06，用户拍板「应该在服务端接口里做」）
-- 应用：wbapp_05aJ7qUN2BFYi0c3ZA7Om3（EduPace 小程序）
--
-- 背景：mp_membership_quota.sql 建好了会员/额度体系（已上线），但消耗原计划
-- 由客户端编排（先 consume 再 save 两次独立请求）——不原子、可绕过、可竞态。
-- 本脚本把「新增才消耗」下沉到服务端：
--
--   ① save_task_items 加额度门禁：按 (child, date, tid) 是否已存在区分
--      新增/修改。新增行逐条 quota_consume('task', 1, ref='task:<tid>')，
--      幂等（同 tid 重试/弱网重放不重复扣）；余额不足 RAISE → 整个保存
--      原子回滚（消耗与插入同一事务，不会出现扣了没存上/存了没扣）。
--      覆盖所有入口：新建任务 / 浮层复制 / 常用任务转当日 / copyPlan 复制计划。
--      修改（改名/改状态/重排/整批重写已存在行）零消耗；延后是 UPDATE 零消耗；
--      删除不退额度（消耗记录 append-only，删了重建 = 重新消耗）。
--
--   ② goals BEFORE INSERT 触发器：goals 此前由客户端直插表，触发器在插入
--      事务内 quota_consume('goal', 1, ref='goal:<uuid>')，不足 RAISE 回滚插入。
--      migrate 管理通道（非 anon/authenticated 角色）不拦，迁移/审计可自由写。
--
--   ③ family_code_of_child：孩子 → 家庭码定位（child_users.owner_id →
--      family_members）。额度池是家庭维度，消耗前先把孩子映射到家庭。
--
-- 前端约定：错误消息带「额度不足：」前缀 → 弹「查看会员」引导（quotaApi.isQuotaError）。
-- 服务端消息模板不要改前缀，前端靠它分类。
--
-- 执行：每条语句单独一次 exec_sql(mode=migrate)。
-- 回滚：DROP TRIGGER goals_quota_enforce + CREATE OR REPLACE 回旧版
--       save_task_items（scripts/mp_flat_plan.sql 第 3 节）即可，无数据变更。
-- =====================================================================

-- ---------- 1. 孩子 → 家庭码（额度池定位；STABLE，触发器/函数内共用） ----------
-- child_users 没有家庭列：家庭 = 创建者的家庭（owner_id → family_members）。
-- id::text 比较避免非法 uuid 直接 cast 炸；找不到返回 ''（额度门禁跳过）。
CREATE OR REPLACE FUNCTION public.family_code_of_child(p_child_id text)
RETURNS text
LANGUAGE plpgsql STABLE
AS $fn$
DECLARE v_owner text; v_family text;
BEGIN
  IF COALESCE(p_child_id, '') = '' THEN RETURN ''; END IF;
  SELECT owner_id INTO v_owner FROM public.child_users WHERE id::text = p_child_id;
  IF NOT FOUND THEN RETURN ''; END IF;
  SELECT fm.family_code INTO v_family
    FROM public.family_members fm
   WHERE fm.owner_id = v_owner
   ORDER BY fm.created_at ASC
   LIMIT 1;
  RETURN COALESCE(v_family, '');
END;
$fn$;

REVOKE EXECUTE ON FUNCTION public.family_code_of_child(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.family_code_of_child(text) TO anon, authenticated;

-- ---------- 2. save_task_items：新增行消耗 task 额度（不足 → 原子回滚） ----------
CREATE OR REPLACE FUNCTION public.save_task_items(
  p_child_id text, p_plan_date text, p_items jsonb
) RETURNS integer
LANGUAGE plpgsql VOLATILE
AS $function$
DECLARE
  v_rows   jsonb;
  v_cnt    integer;
  v_family text;
  v_res    jsonb;
  r        record;
BEGIN
  v_rows := COALESCE(p_items, '[]'::jsonb);

  -- ---------- 额度门禁（2026-12-06 服务端强制，见文件头） ----------
  -- 客户端角色才拦；migrate 管理通道放过（迁移/审计直写不受额度约束）。
  IF current_user IN ('anon', 'authenticated') THEN
    v_family := public.family_code_of_child(p_child_id);
    IF COALESCE(v_family, '') <> '' THEN
      FOR r IN
        SELECT COALESCE(NULLIF(e.value->>'tid', ''),
                        md5(p_child_id || ':' || p_plan_date || ':' || e.ordinality::text)) AS tid
          FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS e(value, ordinality)
      LOOP
        -- 行已存在 = 修改（改名/状态/重排/整批重写），不消耗
        CONTINUE WHEN EXISTS (
          SELECT 1 FROM public.task_items ti
           WHERE ti.child_user_id = p_child_id
             AND ti.plan_date = p_plan_date
             AND ti.tid = r.tid
        );
        -- 新增 = 消耗 1 个 task 额度。ref='task:<tid>' 幂等：弱网重试不重复扣；
        -- quota_consume 内部 FOR UPDATE 行锁批次，并发同家庭消耗天然串行。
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
  RETURN v_cnt;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.save_task_items(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_task_items(text, text, jsonb) TO anon, authenticated;

-- ---------- 3. goals 插入触发器：新增目标消耗 goal 额度（不足 → 回滚插入） ----------
CREATE OR REPLACE FUNCTION public.goals_quota_enforce() RETURNS trigger
LANGUAGE plpgsql
AS $fn$
DECLARE
  v_family text;
  v_res    jsonb;
BEGIN
  -- migrate 管理通道不拦；客户端一律 anon/authenticated
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  v_family := public.family_code_of_child(NEW.child_user_id);
  IF COALESCE(v_family, '') = '' THEN
    RETURN NEW; -- 无家庭的孩子（历史孤儿数据）不拦，可见性由 RLS 管
  END IF;
  -- ref = 'goal:<uuid>'：与行同生共死，天然幂等（重插同 id 只可能是 ON CONFLICT
  -- 场景下不触发本触发器；网络重试会生成新 id = 真的新目标，正常扣）。
  v_res := public.quota_consume(v_family, 'goal', 1, 'goal:' || NEW.id::text, 'goal',
             NEW.id::text,
             jsonb_build_object('child_id', NEW.child_user_id, 'title', NEW.title));
  IF NOT COALESCE((v_res->>'applied')::boolean, false) THEN
    RAISE EXCEPTION '额度不足：本月新建目标次数已用完（剩余 %），升级青铜/钻石会员可获得更多额度',
      COALESCE(v_res->>'balance', '0');
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS goals_quota_enforce ON public.goals;
CREATE TRIGGER goals_quota_enforce
BEFORE INSERT ON public.goals
FOR EACH ROW EXECUTE FUNCTION public.goals_quota_enforce();

REVOKE EXECUTE ON FUNCTION public.goals_quota_enforce() FROM PUBLIC;

-- ---------- 4. 只读自检 ----------
-- SELECT public.family_code_of_child('<child_user_id>');
-- SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.goals'::regclass AND NOT tgisinternal;
-- SELECT prosrc FROM pg_proc WHERE proname = 'save_task_items';  -- 应含 quota_consume
-- 新建第 6 个目标（免费家庭）应报：额度不足：本月新建目标次数已用完…

-- ---------- 5. 回滚 ----------
-- DROP TRIGGER IF EXISTS goals_quota_enforce ON public.goals;
-- DROP FUNCTION public.goals_quota_enforce();
-- 然后用 scripts/mp_flat_plan.sql 第 3 节的旧版 save_task_items 覆盖回来。
-- =====================================================================
