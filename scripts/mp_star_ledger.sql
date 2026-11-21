-- =====================================================================
-- 任务建模 + 积分账本化（2026-11-14 执行）
-- 应用：wbapp_05aJ7qUN2BFYi0c3ZA7Om3（EduPace 小程序）
--
-- 背景：此前所有任务塞在 plans.tasks 一个 jsonb 数组里，积分余额在
-- child_users.meta.stars，由前端防抖「整包覆盖」；两处是独立 HTTP 请求、
-- 无事务，且各页面缓存的整份 meta 会互相冲掉。实测「完成→撤销」后状态
-- 回滚成功、余额没回滚，琪琪余额 12 而理论应得 10。
--
-- 用户拍板：① 可以建表；② 积分修改必须与触发事件在同一事务内；
--           ③ task 要独立建模，但只列化关键字段、其余放 JSON 便于扩展。
--
-- 方案：
--   · task_items：一行一个任务。关键字段列化（plan_id/tid/ord/status/
--     started_at/finished_at/reward/title/subject），其余全部（含完整原始
--     task 对象）放 data jsonb。时间用 bigint 毫秒，沿用前端口径避时区坑。
--   · star_ledger：唯一真相（append-only 流水，id 为幂等键）。
--   · meta.stars 降级为派生缓存，只允许本文件里的函数写。
--   · 一次 cloud.database.rpc() = 一个数据库事务，事务内完成
--     「单行更新 task_items 的状态事件 → 插流水 → 更新余额」。
--     SECURITY INVOKER（默认）：RLS 仍生效、auth.uid() 是调用者，
--     不用 SECURITY DEFINER（绕过 RLS，官方列为危险操作）。
--   · 函数内对 child_users 行 SELECT ... FOR UPDATE 加行锁，同一孩子的
--     积分操作串行化；先拿锁再查重，重试/重复点击不会重复加扣。
--   · plans.tasks 保留为迁移源 / 回滚备份，前端不再读写它（不删列）。
--
-- 执行方式：每条语句单独一次 exec_sql(mode=migrate)；
--           GRANT 必须先于 CREATE POLICY（两道独立门）。
-- 回滚：DROP FUNCTION ×4 / DROP TABLE task_items, star_ledger，
--       plans.tasks 与 meta.stars 都还在。
-- =====================================================================

-- ---------- 1. task_items：任务独立建模 ----------
CREATE TABLE IF NOT EXISTS public.task_items (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id      uuid NOT NULL REFERENCES public.plans(id) ON DELETE CASCADE,
  tid          text NOT NULL,                  -- 前端生成的稳定业务 id，事件/幂等键都用它
  owner_id     text NOT NULL DEFAULT auth.uid(),
  ord          integer NOT NULL DEFAULT 0,     -- 列表顺序
  status       text NOT NULL DEFAULT 'pending',-- pending / running / done
  started_at   bigint,                        -- 毫秒时间戳（与前端一致）
  finished_at  bigint,
  reward       integer NOT NULL DEFAULT 1,
  title        text NOT NULL DEFAULT '',
  subject      text,
  data         jsonb NOT NULL DEFAULT '{}'::jsonb, -- 其余字段 + 完整原始 task
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plan_id, tid)
);
CREATE INDEX IF NOT EXISTS task_items_plan_ord_idx ON public.task_items (plan_id, ord);
ALTER TABLE public.task_items ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.task_items TO anon, authenticated;

-- ⚠️ USING / WITH CHECK 都必须带 `owner_id = auth.uid() OR` 前缀，
--    否则未加入家庭的用户连自己的任务都写不进去（历史踩过的坑）。
CREATE POLICY task_items_owner ON public.task_items FOR ALL TO anon, authenticated
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid());
CREATE POLICY task_items_family ON public.task_items FOR ALL TO anon, authenticated
USING (
  owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.family_members fm
    WHERE fm.owner_id = task_items.owner_id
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
    WHERE fm.owner_id = task_items.owner_id
      AND fm.family_code IN (
        SELECT fm2.family_code FROM public.family_members fm2
        WHERE fm2.owner_id = auth.uid()
      )
  )
);

-- 迁移现有 plans.tasks → task_items（data 存完整原始对象，零信息损失）
INSERT INTO public.task_items
  (plan_id, tid, owner_id, ord, status, started_at, finished_at, reward, title, subject, data)
SELECT p.id,
       COALESCE(NULLIF(t.value->>'tid', ''), md5(p.id::text || ':' || t.ordinality::text)),
       p.owner_id,
       (t.ordinality - 1)::integer,
       CASE
         WHEN t.value->>'status' IN ('pending','running','done') THEN t.value->>'status'
         WHEN COALESCE((t.value->>'done')::integer, 0) = 1 THEN 'done'
         ELSE 'pending'
       END,
       NULLIF(t.value->>'started_at', '')::bigint,
       NULLIF(t.value->>'finished_at', '')::bigint,
       COALESCE((t.value->>'reward')::integer, 1),
       COALESCE(t.value->>'title', ''),
       t.value->>'subject',
       t.value
FROM public.plans p, jsonb_array_elements(p.tasks) WITH ORDINALITY AS t(value, ordinality)
ON CONFLICT (plan_id, tid) DO NOTHING;

-- ---------- 2. star_ledger：积分流水 ----------
CREATE TABLE IF NOT EXISTS public.star_ledger (
  id             text PRIMARY KEY,
  child_user_id  text NOT NULL,
  owner_id       text NOT NULL DEFAULT auth.uid(),
  kind           text NOT NULL,              -- init / earn / undo / adjust / redeem
  delta          integer NOT NULL,
  balance_after  integer NOT NULL,
  ref            jsonb NOT NULL DEFAULT '{}'::jsonb,
  at             timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS star_ledger_child_at_idx
  ON public.star_ledger (child_user_id, at DESC);
ALTER TABLE public.star_ledger ENABLE ROW LEVEL SECURITY;
-- 前端只读（对账）；写入只经函数，故意不给 UPDATE/DELETE（append-only）
GRANT SELECT, INSERT ON public.star_ledger TO anon, authenticated;
CREATE POLICY star_ledger_owner ON public.star_ledger FOR ALL TO anon, authenticated
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid());
CREATE POLICY star_ledger_family ON public.star_ledger FOR ALL TO anon, authenticated
USING (
  owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.family_members fm
    WHERE fm.owner_id = star_ledger.owner_id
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
    WHERE fm.owner_id = star_ledger.owner_id
      AND fm.family_code IN (
        SELECT fm2.family_code FROM public.family_members fm2
        WHERE fm2.owner_id = auth.uid()
      )
  )
);

-- ---------- 3. 任务状态事件 + 积分：一个事务、单行更新 ----------
CREATE OR REPLACE FUNCTION public.apply_star_event(
  p_event_id text,
  p_child_id text,
  p_plan_id  uuid,
  p_tid      text,
  p_task     jsonb,
  p_delta    integer,
  p_kind     text,
  p_ref      jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE
  v_meta    jsonb;
  v_balance integer;
BEGIN
  -- 行锁必须在幂等检查之前：并发请求先排队拿锁，第二个才看得到第一条流水
  SELECT meta INTO v_meta
    FROM public.child_users WHERE id = p_child_id::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'child_user not found or not visible'; END IF;
  v_balance := GREATEST(0, COALESCE((v_meta->>'stars')::integer, 0));

  IF EXISTS (SELECT 1 FROM public.star_ledger WHERE id = p_event_id) THEN
    RETURN jsonb_build_object('balance', v_balance, 'applied', false);
  END IF;

  -- 只更新这一个任务行，不整包覆盖，别的任务不受影响
  UPDATE public.task_items SET
      status      = COALESCE(p_task->>'status', 'pending'),
      started_at  = NULLIF(p_task->>'started_at', '')::bigint,
      finished_at = NULLIF(p_task->>'finished_at', '')::bigint,
      reward      = COALESCE((p_task->>'reward')::integer, 0),
      title       = COALESCE(p_task->>'title', ''),
      subject     = p_task->>'subject',
      data        = p_task
   WHERE plan_id = p_plan_id AND tid = p_tid;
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
$$;

-- ---------- 4. 兑换核销：验余额 + 扣星 + 兑换记录，同一事务 ----------
CREATE OR REPLACE FUNCTION public.redeem_gift(
  p_event_id text,
  p_child_id text,
  p_cost     integer,
  p_redeemed jsonb DEFAULT '[]'::jsonb,
  p_ref      jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE
  v_meta    jsonb;
  v_balance integer;
  v_cost    integer;
BEGIN
  SELECT meta INTO v_meta
    FROM public.child_users WHERE id = p_child_id::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'child_user not found or not visible'; END IF;
  v_balance := GREATEST(0, COALESCE((v_meta->>'stars')::integer, 0));
  v_cost := GREATEST(0, COALESCE(p_cost, 0));

  IF EXISTS (SELECT 1 FROM public.star_ledger WHERE id = p_event_id) THEN
    RETURN jsonb_build_object('balance', v_balance, 'applied', false);
  END IF;
  IF v_balance < v_cost THEN
    RETURN jsonb_build_object('balance', v_balance, 'applied', false, 'reason', 'insufficient');
  END IF;

  v_balance := v_balance - v_cost;
  INSERT INTO public.star_ledger
    (id, child_user_id, owner_id, kind, delta, balance_after, ref)
  VALUES (p_event_id, p_child_id, auth.uid(), 'redeem', -v_cost, v_balance, COALESCE(p_ref, '{}'::jsonb));
  UPDATE public.child_users
     SET meta = jsonb_set(
           jsonb_set(COALESCE(meta, '{}'::jsonb), '{stars}', to_jsonb(v_balance), true),
           '{redeemed}', COALESCE(p_redeemed, '[]'::jsonb), true)
   WHERE id = p_child_id::uuid;
  RETURN jsonb_build_object('balance', v_balance, 'applied', true);
END;
$$;

-- ---------- 5. 其它页面写 meta：顶层 patch，禁止碰 stars ----------
CREATE OR REPLACE FUNCTION public.patch_child_meta(p_child_id text, p_patch jsonb)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE v_meta jsonb;
BEGIN
  UPDATE public.child_users
     SET meta = COALESCE(meta, '{}'::jsonb) || (COALESCE(p_patch, '{}'::jsonb) - 'stars')
   WHERE id = p_child_id::uuid
  RETURNING meta INTO v_meta;
  IF NOT FOUND THEN RAISE EXCEPTION 'child_user not found or not visible'; END IF;
  RETURN v_meta;
END;
$$;

-- ---------- 6. 任务写入：逐条 upsert + 显式删除 ----------
-- ⚠️ 2026-11-18 事故修复：原实现带 DELETE ... tid NOT IN（全量同步语义），
-- 前端传空数组就把整份计划的任务删光。现改为纯 upsert：传什么写什么，
-- 绝不以「没传」为由删行；删除只能走下面的 delete_task_item(plan_id, tid)。
CREATE OR REPLACE FUNCTION public.save_task_items(p_plan_id uuid, p_items jsonb)
RETURNS integer
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE v_rows jsonb; v_cnt integer;
BEGIN
  v_rows := COALESCE(p_items, '[]'::jsonb);
  INSERT INTO public.task_items
    (plan_id, tid, owner_id, ord, status, started_at, finished_at, reward, title, subject, data)
  SELECT p_plan_id,
         COALESCE(NULLIF(e.value->>'tid', ''), md5(p_plan_id::text || ':' || e.ordinality::text)),
         auth.uid(), COALESCE((e.value->>'ord')::integer, (e.ordinality - 1)::integer),
         COALESCE(e.value->>'status', 'pending'),
         NULLIF(e.value->>'started_at', '')::bigint,
         NULLIF(e.value->>'finished_at', '')::bigint,
         COALESCE((e.value->>'reward')::integer, 0),
         COALESCE(e.value->>'title', ''), e.value->>'subject', e.value
  FROM jsonb_array_elements(v_rows) WITH ORDINALITY AS e(value, ordinality)
  ON CONFLICT (plan_id, tid) DO UPDATE SET
      ord = EXCLUDED.ord, status = EXCLUDED.status,
      started_at = EXCLUDED.started_at, finished_at = EXCLUDED.finished_at,
      reward = EXCLUDED.reward, title = EXCLUDED.title,
      subject = EXCLUDED.subject, data = EXCLUDED.data;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt;
END;
$$;

-- 唯一允许删除任务的入口：显式指定一条 tid（SECURITY INVOKER，RLS 照常生效）
CREATE OR REPLACE FUNCTION public.delete_task_item(p_plan_id uuid, p_tid text)
RETURNS boolean
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE v_cnt integer;
BEGIN
  DELETE FROM public.task_items WHERE plan_id = p_plan_id AND tid = p_tid;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  RETURN v_cnt > 0;
END;
$$;

-- ---------- 7. 函数执行权限 ----------
REVOKE EXECUTE ON FUNCTION public.apply_star_event(text,text,uuid,text,jsonb,integer,text,jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.redeem_gift(text,text,integer,jsonb,jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.patch_child_meta(text,jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.save_task_items(uuid,jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.delete_task_item(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.apply_star_event(text,text,uuid,text,jsonb,integer,text,jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_gift(text,text,integer,jsonb,jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.patch_child_meta(text,jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_task_items(uuid,jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_task_item(uuid,text) TO anon, authenticated;

-- ---------- 8. 一次性校正（mode=migrate，单条 CTE 保证同事务） ----------
-- 理论应得 = 已完成任务 reward 合计 = 10；旧余额 12（撤销未回滚的 2 颗）。
-- WITH ins AS (
--   INSERT INTO public.star_ledger (id, child_user_id, owner_id, kind, delta, balance_after, ref)
--   VALUES ('init:ff482865-c0d8-4f0b-9a0e-46e825dba539',
--           'ff482865-c0d8-4f0b-9a0e-46e825dba539',
--           (SELECT owner_id FROM public.child_users WHERE id = 'ff482865-c0d8-4f0b-9a0e-46e825dba539'::uuid),
--           'init', 10, 10, '{"basis":"历史已完成任务 reward 合计","corrected_from":12}'::jsonb)
--   ON CONFLICT (id) DO NOTHING RETURNING balance_after
-- )
-- UPDATE public.child_users
--    SET meta = jsonb_set(meta, '{stars}',
--          to_jsonb(COALESCE((SELECT balance_after FROM ins), 10)), true)
--  WHERE id = 'ff482865-c0d8-4f0b-9a0e-46e825dba539'::uuid;
-- =====================================================================
