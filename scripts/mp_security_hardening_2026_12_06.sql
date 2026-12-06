-- =====================================================================
-- 商业化前置安全加固（2026-12-06 已执行）
-- 应用：wbapp_05aJ7qUN2BFYi0c3ZA7Om3（EduPace 小程序）
--
-- 背景：只读 review 发现两个 P0：
--   1) families_read 是 SELECT ... USING(true)，全表家庭码可读；
--      family_members 插入不校验 family_code 是否存在 → 自助加入任意家庭。
--   2) 线上 authenticated 对 star_ledger 拥有 UPDATE/DELETE/TRUNCATE，
--      append-only 账本可被客户端直接改；且客户端可直接 INSERT 伪造流水。
--   3) save_task_items 等 RPC 不校验 p_child_id 可见性（切面层一起修）。
--
-- 执行：每条语句单独一次 exec_sql(mode=migrate)，已按本文件顺序执行完毕。
-- 前置核对（只读）：family_members 2 行，family_code 全部命中 families.code；
--                  无重复 (owner_id, family_code)，profiles 无重复 owner_id。
-- =====================================================================

-- ---------- 1. 家庭可见性：撤掉全表可读，只允许成员读自己家庭 ----------
DROP POLICY IF EXISTS families_read ON public.families;

CREATE POLICY families_member_read ON public.families FOR SELECT TO anon, authenticated
USING (
  owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.family_members fm
    WHERE fm.family_code = families.code AND fm.owner_id = auth.uid()
  )
);

-- ---------- 2. 成员关系：家庭码必须真实存在，且一人一家一条 ----------
ALTER TABLE public.family_members
  ADD CONSTRAINT family_members_family_code_fkey
  FOREIGN KEY (family_code) REFERENCES public.families(code) ON DELETE CASCADE;

ALTER TABLE public.family_members
  ADD CONSTRAINT family_members_owner_family_key UNIQUE (owner_id, family_code);

-- ---------- 3. 积分账本：收回写权限，拦截客户端直插 ----------
REVOKE UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.star_ledger FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.ledger_trusted_write() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF current_setting('app.ledger_write', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'star_ledger 只能由账本函数写入';
  END IF;
  RETURN NEW;
END; $fn$;

DROP TRIGGER IF EXISTS star_ledger_trusted_write ON public.star_ledger;
CREATE TRIGGER star_ledger_trusted_write BEFORE INSERT ON public.star_ledger
FOR EACH ROW EXECUTE FUNCTION public.ledger_trusted_write();

-- ---------- 4. 统一访问切面：UUID 格式 + 孩子可见性（SECURITY INVOKER，RLS 照常生效） ----------
CREATE OR REPLACE FUNCTION public.assert_child_access(
  p_child_id text, p_lock boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql VOLATILE AS $fn$
DECLARE
  v_row public.child_users%ROWTYPE;
  v_rel text;
BEGIN
  IF p_child_id IS NULL OR btrim(p_child_id) = '' THEN
    RAISE EXCEPTION 'child id required';
  END IF;
  BEGIN
    IF p_lock THEN
      SELECT * INTO v_row FROM public.child_users WHERE id = p_child_id::uuid FOR UPDATE;
    ELSE
      SELECT * INTO v_row FROM public.child_users WHERE id = p_child_id::uuid;
    END IF;
  EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'invalid child id';
  END;
  IF NOT FOUND THEN RAISE EXCEPTION 'child not found or not visible'; END IF;
  v_rel := CASE WHEN v_row.owner_id = auth.uid() THEN 'owner' ELSE 'family' END;
  RETURN jsonb_build_object('child_id', v_row.id::text, 'relation', v_rel);
END; $fn$;

REVOKE EXECUTE ON FUNCTION public.assert_child_access(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assert_child_access(text, boolean) TO anon, authenticated;

-- 所有 RPC 入口先用切面校验 p_child_id；apply_star_event / redeem_gift 传 p_lock=true
-- 顺便拿到行锁；写账本前 set_config('app.ledger_write','1',true) 放行触发器。
-- 函数体见线上 pg_get_functiondef，本文件只列关键改动点：
--   save_task_items / delete_task_item / delete_day_tasks / postpone_task /
--   patch_child_meta : PERFORM public.assert_child_access(p_child_id);
--   apply_star_event / redeem_gift : PERFORM public.assert_child_access(p_child_id, true);
--                                    PERFORM set_config('app.ledger_write', '1', true);

-- ---------- 5. 第二批（2026-12-06 晚 同日执行）----------
-- 背景：review 的 P1/P2 清单里还有「数据不一致 / 留孤儿 / 全量拉取」三类问题，
-- 都要在数据库侧补原子语义，前端才有得靠。
--   6) profiles 没有 owner_id 唯一约束 → 并发写 profile 会造重复行
--   7) 删孩子只删 task_items + child_users → goals / star_ledger 留孤儿
--   8) 心愿 / 勋章 / 徽章 / 兑换记录都是「整份数组 patch」→ 双端并发互相覆盖
--
-- 前置核对（只读）：孤儿行查询全为 0；profiles 无重复 owner_id；
--                  star_ledger 现有余额与账本合计对平。

-- ---------- 6. profiles：owner_id 唯一 + 改成 upsert 写 ----------
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_owner_id_key UNIQUE (owner_id);

-- ---------- 7. 账本级联删除：放行 DELETE，但仍要求可信标记 ----------
GRANT DELETE ON TABLE public.star_ledger TO authenticated;

CREATE OR REPLACE FUNCTION public.ledger_trusted_delete() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF current_setting('app.ledger_write', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'star_ledger 只能由账本函数写入';
  END IF;
  RETURN OLD;
END; $fn$;

DROP TRIGGER IF EXISTS star_ledger_trusted_delete ON public.star_ledger;
CREATE TRIGGER star_ledger_trusted_delete BEFORE DELETE ON public.star_ledger
FOR EACH ROW EXECUTE FUNCTION public.ledger_trusted_delete();

-- ---------- 8. 删孩子：一次事务清干净，不留孤儿 ----------
-- ⚠️ child_user_id 在各表都是 text（child_users.id 才是 uuid），
--    比较时不要写成 p_child_id::uuid —— text = uuid 没有运算符会直接报错。
CREATE OR REPLACE FUNCTION public.delete_child_cascade(p_child_id text)
RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_counts jsonb;
  v_n integer;
BEGIN
  -- 先做归属校验：只能删自己可见的孩子（owner 或同家庭）
  PERFORM public.assert_child_access(p_child_id);
  -- 账本行也一起清：删孩子要连带清空积分流水，否则留下孤儿记录
  PERFORM set_config('app.ledger_write', '1', true);
  DELETE FROM public.star_ledger WHERE child_user_id = p_child_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM public.task_items WHERE child_user_id = p_child_id;
  DELETE FROM public.goals WHERE child_user_id = p_child_id;
  DELETE FROM public.common_tasks WHERE child_user_id = p_child_id;
  DELETE FROM public.child_users WHERE id = p_child_id::uuid;
  RETURN jsonb_build_object('ledger_deleted', v_n);
END; $fn$;

REVOKE EXECUTE ON FUNCTION public.delete_child_cascade(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_child_cascade(text) TO anon, authenticated;

-- ---------- 9. 兑换记录：只 append 本次这一条，不再整份覆盖 ----------
CREATE OR REPLACE FUNCTION public.redeem_gift(
  p_event_id text, p_child_id text, p_cost integer,
  p_redeemed jsonb DEFAULT '[]'::jsonb, p_ref jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_meta jsonb;
  v_balance integer;
  v_cost integer;
  v_prev jsonb;
  v_next jsonb;
  v_item jsonb;
  v_merged jsonb;
BEGIN
  PERFORM public.assert_child_access(p_child_id, true);
  SELECT meta INTO v_meta FROM public.child_users WHERE id = p_child_id::uuid FOR UPDATE;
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
  PERFORM set_config('app.ledger_write', '1', true);
  INSERT INTO public.star_ledger
    (id, child_user_id, owner_id, kind, delta, balance_after, ref)
  VALUES (p_event_id, p_child_id, auth.uid(), 'redeem', -v_cost, v_balance, COALESCE(p_ref, '{}'::jsonb));
  -- 兑换记录：只 append 本次新增的一条，绝不整份覆盖 meta.redeemed
  v_prev := COALESCE(v_meta->'redeemed', '[]'::jsonb);
  IF jsonb_typeof(v_prev) <> 'array' THEN v_prev := '[]'::jsonb; END IF;
  v_item := COALESCE(p_ref->'record', '{}'::jsonb);
  IF jsonb_typeof(v_item) = 'object' AND v_item <> '{}'::jsonb THEN
    IF NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_prev) e
       WHERE COALESCE(e->>'eventId','') = p_event_id
    ) THEN
      v_merged := v_prev || jsonb_build_array(v_item || jsonb_build_object('eventId', p_event_id));
    ELSE
      v_merged := v_prev;
    END IF;
  ELSE
    v_merged := v_prev;
  END IF;
  UPDATE public.child_users
     SET meta = jsonb_set(jsonb_set(COALESCE(meta, '{}'::jsonb), '{stars}', to_jsonb(v_balance), true), '{redeemed}', v_merged, true)
   WHERE id = p_child_id::uuid;
  RETURN jsonb_build_object('balance', v_balance, 'applied', true, 'redeemed', v_merged);
END; $fn$;

REVOKE EXECUTE ON FUNCTION public.redeem_gift(text, text, integer, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_gift(text, text, integer, jsonb, jsonb) TO anon, authenticated;

-- ---------- 10. meta 数组原子变更（wishes / medals / badges） ----------
-- 行锁串行化：同一个孩子的并发写在这里排队，不会互相覆盖。
-- op：add（按 match 幂等追加）/ upsert（按 match 替换）/ prepend（新在前、同 key 旧的剔除）
--     / remove（按 match 剔除）/ seed（仅当数组为空时写入）
CREATE OR REPLACE FUNCTION public.mutate_meta_array(
  p_child_id text, p_key text, p_op text,
  p_item jsonb DEFAULT '{}'::jsonb, p_match jsonb DEFAULT '{}'::jsonb, p_limit integer DEFAULT 0
) RETURNS jsonb LANGUAGE plpgsql AS $fn$
DECLARE
  v_meta jsonb;
  v_arr jsonb;
  v_out jsonb;
  v_has boolean;
  v_i integer;
BEGIN
  IF p_key NOT IN ('wishes', 'medals', 'badges') THEN
    RAISE EXCEPTION 'unsupported meta array key: %', p_key;
  END IF;
  IF p_op NOT IN ('add', 'upsert', 'prepend', 'remove', 'seed') THEN
    RAISE EXCEPTION 'unsupported op: %', p_op;
  END IF;
  IF p_op <> 'seed' AND (p_match IS NULL OR p_match = '{}'::jsonb) THEN
    RAISE EXCEPTION 'match required for op: %', p_op;
  END IF;
  PERFORM public.assert_child_access(p_child_id, true);
  SELECT meta INTO v_meta FROM public.child_users WHERE id = p_child_id::uuid FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'child_user not found or not visible'; END IF;
  v_arr := COALESCE(v_meta->p_key, '[]'::jsonb);
  IF jsonb_typeof(v_arr) <> 'array' THEN v_arr := '[]'::jsonb; END IF;

  IF p_op = 'seed' THEN
    IF jsonb_array_length(v_arr) = 0 THEN
      v_out := COALESCE(p_item, '[]'::jsonb);
      IF jsonb_typeof(v_out) <> 'array' THEN v_out := '[]'::jsonb; END IF;
    ELSE
      v_out := v_arr;
    END IF;
  ELSIF p_op = 'add' THEN
    SELECT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_arr) e
       WHERE e @> p_match OR (p_match ? 'goalId' AND e->>'id' = p_match->>'goalId')
    ) INTO v_has;
    IF v_has THEN
      v_out := v_arr;
    ELSE
      v_out := v_arr || jsonb_build_array(p_item);
    END IF;
  ELSIF p_op = 'upsert' THEN
    v_out := '[]'::jsonb;
    FOR v_i IN 1..jsonb_array_length(v_arr) LOOP
      IF (v_arr->v_i) @> p_match THEN
        v_out := v_out || jsonb_build_array(p_item);
      ELSE
        v_out := v_out || jsonb_build_array(v_arr->v_i);
      END IF;
    END LOOP;
  ELSIF p_op = 'prepend' THEN
    v_out := '[]'::jsonb;
    FOR v_i IN 1..jsonb_array_length(v_arr) LOOP
      IF NOT ((v_arr->v_i) @> p_match OR (p_match ? 'goalId' AND (v_arr->v_i)->>'id' = p_match->>'goalId')) THEN
        v_out := v_out || jsonb_build_array(v_arr->v_i);
      END IF;
    END LOOP;
    v_out := jsonb_build_array(p_item) || v_out;
    IF p_limit > 0 AND jsonb_array_length(v_out) > p_limit THEN
      v_out := (SELECT jsonb_agg(t.x) FROM (SELECT e AS x FROM jsonb_array_elements(v_out) e LIMIT p_limit) t);
    END IF;
  ELSE
    v_out := COALESCE((
      SELECT jsonb_agg(e) FROM jsonb_array_elements(v_arr) e
       WHERE NOT (e @> p_match OR (p_match ? 'goalId' AND e->>'id' = p_match->>'goalId'))
    ), '[]'::jsonb);
  END IF;

  UPDATE public.child_users
     SET meta = jsonb_set(COALESCE(meta, '{}'::jsonb), ARRAY[p_key], v_out, true)
   WHERE id = p_child_id::uuid;
  RETURN v_out;
END; $fn$;

REVOKE EXECUTE ON FUNCTION public.mutate_meta_array(text, text, text, jsonb, jsonb, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mutate_meta_array(text, text, text, jsonb, jsonb, integer) TO anon, authenticated;

-- ---------- 11. 回滚（按需，逐条执行） ----------
-- DROP POLICY IF EXISTS families_member_read ON public.families;
-- CREATE POLICY families_read ON public.families FOR SELECT TO anon, authenticated USING (true);
-- ALTER TABLE public.family_members DROP CONSTRAINT IF EXISTS family_members_family_code_fkey;
-- ALTER TABLE public.family_members DROP CONSTRAINT IF EXISTS family_members_owner_family_key;
-- DROP TRIGGER IF EXISTS star_ledger_trusted_write ON public.star_ledger;
-- DROP FUNCTION IF EXISTS public.ledger_trusted_write();
-- GRANT UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.star_ledger TO anon, authenticated;
-- 恢复函数请重放 scripts/mp_flat_plan.sql 与 scripts/mp_star_ledger.sql 的 CREATE OR REPLACE 段
--（注意：那两个归档版本不含 assert_child_access 与账本可信标记，等于回到加固前状态）。
--
-- 第二批回滚：
-- ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_owner_id_key;
-- DROP TRIGGER IF EXISTS star_ledger_trusted_delete ON public.star_ledger;
-- DROP FUNCTION IF EXISTS public.ledger_trusted_delete();
-- REVOKE DELETE ON TABLE public.star_ledger FROM authenticated;
-- DROP FUNCTION IF EXISTS public.delete_child_cascade(text);
-- DROP FUNCTION IF EXISTS public.redeem_gift(text, text, integer, jsonb, jsonb);
-- DROP FUNCTION IF EXISTS public.mutate_meta_array(text, text, text, jsonb, jsonb, integer);
