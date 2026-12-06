-- =====================================================================
-- 会员体系 + 统一额度机制（2026-12-06 设计稿，待用户批准后执行）
-- 应用：wbapp_05aJ7qUN2BFYi0c3ZA7Om3（EduPace 小程序）
--
-- 背景与用户拍板：
--   ① 购买只是获得会员身份的一种方式，管理员（家庭 owner）也可以直接添加会员
--     —— 发放来源解耦：purchase / admin / trial / comp 走同一入口。
--   ② 额度管理和消耗分开：
--     · 管理层 = 纯库存语义：增加（批次）、扣减（FIFO 按过期时间）、过期（惰性判定）
--     · 消耗层 = 业务消耗记录 + 同事务委托管理层扣减，记录与扣减原子一致
--   ③ 额度按「类型」管理权益（任务数量 / 计算题生成 / 成长周报 …），
--     每个类型可有独立周期（daily / monthly / total），会员等级决定当期额度数字。
--
-- 设计（对标 star_ledger 的三条铁律）：
--   · 全部 append-only：quota_lots 批次入库后不可变，扣减以流水表达
--     （批次剩余 = granted - 该批次扣减流水合计），所以这几张表只给
--     SELECT, INSERT 权限；唯一可变的是 memberships 派生缓存。
--   · 幂等键：批次 id = 发放 ref（重复发放 ON CONFLICT DO NOTHING）；
--     消耗 id = 业务 ref（重放返回上次结果，不重复扣）。
--   · SECURITY INVOKER（默认）：RLS 照常生效、auth.uid() 是调用者，
--     不用 SECURITY DEFINER；函数内先 FOR UPDATE 行锁再验余额。
--   · 周期额度零定时任务：月度/日度额度 = 懒发放一个当期批次
--     （id = period:<type>:<周期键>，天然幂等），批次带 expires_at，
--     余额与扣减只认未过期批次；过期批次留作审计，不物理删除。
--   · 作用域 = 家庭维度；未加入家庭者沿用 family_gifts 的先例，
--     用 owner_id（openid）当 family_code（个人家庭）。
--   · 等级 → 额度数字的映射在 quota_plans 表（level × quota_type 一行）；
--     会员到期后 effective level 自动回落 free，下个周期按 free 发放。
--
-- 执行方式：每条语句单独一次 exec_sql(mode=migrate)；GRANT 先于 CREATE POLICY。
-- 回滚：见文末（全部 DROP，无存量数据迁移，业务零依赖即可回退）。
-- =====================================================================

-- ---------- 1. memberships：会员身份派生缓存 ----------
-- 真相在 membership_grants 流水；这行只是「当前状态」缓存，仅 grant RPC 写。
CREATE TABLE IF NOT EXISTS public.memberships (
  family_code text PRIMARY KEY,                 -- 家庭码；未入家庭 = owner_id（openid）
  level       text NOT NULL DEFAULT 'free',     -- premium / 未来扩展等级；free 不写行
  expire_at   timestamptz,                      -- NULL = 从未开通
  owner_id    text NOT NULL DEFAULT auth.uid(),
  data        jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS memberships_expire_idx ON public.memberships (expire_at);
ALTER TABLE public.memberships ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.memberships TO anon, authenticated;

-- ---------- 2. membership_grants：会员发放流水（append-only） ----------
CREATE TABLE IF NOT EXISTS public.membership_grants (
  id          text PRIMARY KEY,                 -- 幂等键：发放 ref（客户端生成 / 订单号）
  family_code text NOT NULL,
  kind        text NOT NULL,                    -- admin / purchase / trial / comp
  level       text NOT NULL,                    -- 本次发放的等级
  days        integer NOT NULL,                 -- 顺延天数
  owner_id    text NOT NULL DEFAULT auth.uid(),
  ref         jsonb NOT NULL DEFAULT '{}'::jsonb, -- 备注 / 未来订单信息
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS membership_grants_family_idx
  ON public.membership_grants (family_code, created_at DESC);
ALTER TABLE public.membership_grants ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON public.membership_grants TO anon, authenticated; -- append-only

-- ---------- 3. quota_plans：等级 × 类型 → 当期额度（配置表，只读） ----------
-- period: daily / monthly / total（total = 永久池，不按周期发放）
-- 数字是占位初值，上线前由用户调整；新增类型 = 新增行 + 前端注册，机制不用改。
CREATE TABLE IF NOT EXISTS public.quota_plans (
  level      text NOT NULL,                     -- free / premium
  quota_type text NOT NULL,                     -- task / math_gen / report / …
  per_period integer NOT NULL,                  -- 每周期额度数字（0 = 该等级不可用）
  period     text NOT NULL,                     -- daily / monthly / total
  PRIMARY KEY (level, quota_type)
);
ALTER TABLE public.quota_plans ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.quota_plans TO anon, authenticated;
DROP POLICY IF EXISTS quota_plans_read ON public.quota_plans;
CREATE POLICY quota_plans_read ON public.quota_plans FOR SELECT TO anon, authenticated
USING (true);

INSERT INTO public.quota_plans (level, quota_type, per_period, period) VALUES
  ('free',    'task',     20,  'daily'),
  ('premium', 'task',     100, 'daily'),
  ('free',    'math_gen', 50,  'monthly'),
  ('premium', 'math_gen', 500, 'monthly'),
  ('free',    'report',   1,   'monthly'),
  ('premium', 'report',   8,   'monthly')
ON CONFLICT (level, quota_type) DO NOTHING;

-- ---------- 4. quota_lots：额度批次（入库后不可变） ----------
-- 剩余 = granted - 扣减流水合计；expires_at NULL = 永不过期。
-- id 即发放幂等键：管理员发放用客户端 ref，周期发放固定为 period:<type>:<周期键>。
CREATE TABLE IF NOT EXISTS public.quota_lots (
  id          text PRIMARY KEY,
  family_code text NOT NULL,
  quota_type  text NOT NULL,
  granted     integer NOT NULL CHECK (granted > 0),
  expires_at  timestamptz,
  source      text NOT NULL DEFAULT 'admin',    -- admin / period / purchase / comp
  owner_id    text NOT NULL DEFAULT auth.uid(),
  ref         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quota_lots_scope_idx
  ON public.quota_lots (family_code, quota_type, expires_at);
ALTER TABLE public.quota_lots ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON public.quota_lots TO anon, authenticated; -- 不可变：不给 UPDATE/DELETE

-- ---------- 5. quota_deductions：管理层扣减流水（append-only） ----------
-- 一次扣减可能跨多个批次 → 多行；ref 相同（管理层幂等键）。
CREATE TABLE IF NOT EXISTS public.quota_deductions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lot_id      text NOT NULL REFERENCES public.quota_lots(id),
  family_code text NOT NULL,
  quota_type  text NOT NULL,
  amount      integer NOT NULL CHECK (amount > 0),
  ref         text,
  owner_id    text NOT NULL DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quota_deductions_lot_idx ON public.quota_deductions (lot_id);
CREATE INDEX IF NOT EXISTS quota_deductions_ref_idx ON public.quota_deductions (ref)
  WHERE ref IS NOT NULL;
ALTER TABLE public.quota_deductions ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON public.quota_deductions TO anon, authenticated; -- append-only

-- ---------- 6. quota_consumptions：业务消耗记录（append-only，可当用量历史） ----------
-- 消耗层唯一写入点 quota_consume：幂等 → 委托扣减 → 写本表，同一事务。
-- context 存功能上下文（功能名 / 孩子 / 关联对象），allocation 存批次分配明细。
CREATE TABLE IF NOT EXISTS public.quota_consumptions (
  id          text PRIMARY KEY,                 -- 幂等键 = 业务 ref（如 math_gen:<family>:<日期>:<序号>）
  family_code text NOT NULL,
  quota_type  text NOT NULL,
  amount      integer NOT NULL CHECK (amount > 0),
  context     jsonb NOT NULL DEFAULT '{}'::jsonb,
  allocation  jsonb NOT NULL DEFAULT '[]'::jsonb,
  owner_id    text NOT NULL DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quota_consumptions_scope_idx
  ON public.quota_consumptions (family_code, quota_type, created_at DESC);
ALTER TABLE public.quota_consumptions ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON public.quota_consumptions TO anon, authenticated; -- append-only

-- ---------- 7. RLS：五张业务表统一 owner / 同家庭双策略 ----------
-- ⚠️ USING / WITH CHECK 都带 `owner_id = auth.uid() OR` 前缀（历史踩坑）。
-- 未入家庭的个人家庭（family_code = owner_id 本身）由 owner 策略覆盖。

DROP POLICY IF EXISTS memberships_owner ON public.memberships;
CREATE POLICY memberships_owner ON public.memberships FOR ALL TO anon, authenticated
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid());
DROP POLICY IF EXISTS memberships_family ON public.memberships;
CREATE POLICY memberships_family ON public.memberships FOR ALL TO anon, authenticated
USING (
  owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.family_members fm2
    WHERE fm2.owner_id = auth.uid()
      AND fm2.family_code = memberships.family_code
  )
)
WITH CHECK (
  owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.family_members fm2
    WHERE fm2.owner_id = auth.uid()
      AND fm2.family_code = memberships.family_code
  )
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['membership_grants','quota_lots','quota_deductions','quota_consumptions']
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I_owner ON public.%I', t, t);
    EXECUTE format($p$
      CREATE POLICY %I_owner ON public.%I FOR ALL TO anon, authenticated
      USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid()) $p$, t, t);
    EXECUTE format($p$
      CREATE POLICY %I_family ON public.%I FOR ALL TO anon, authenticated
      USING (
        owner_id = auth.uid()
        OR EXISTS (
          SELECT 1 FROM public.family_members fm2
          WHERE fm2.owner_id = auth.uid()
            AND fm2.family_code = %I.family_code
        )
      )
      WITH CHECK (
        owner_id = auth.uid()
        OR EXISTS (
          SELECT 1 FROM public.family_members fm2
          WHERE fm2.owner_id = auth.uid()
            AND fm2.family_code = %I.family_code
        )
      ) $p$, t, t, t, t);
  END LOOP;
END $$;

-- ---------- 8. 家庭访问切面 ----------
-- p_family_code = auth.uid()（个人家庭）或调用者是其成员；p_owner_only 再要求 role='owner'。
-- 对标 assert_child_access：所有会员/额度 RPC 的第一道门。
CREATE OR REPLACE FUNCTION public.assert_family_access(
  p_family_code text,
  p_owner_only  boolean DEFAULT false
) RETURNS void
LANGUAGE plpgsql STABLE
AS $$
BEGIN
  IF COALESCE(p_family_code, '') = '' THEN
    RAISE EXCEPTION 'family_code required';
  END IF;
  IF p_family_code = auth.uid()::text THEN
    RETURN; -- 个人家庭：scope 就是自己
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.family_members fm
    WHERE fm.family_code = p_family_code
      AND fm.owner_id = auth.uid()
      AND (NOT p_owner_only OR fm.role = 'owner')
  ) THEN
    RAISE EXCEPTION 'family not accessible';
  END IF;
END;
$$;

-- ---------- 9. 会员发放（唯一入口，购买/管理员/试用/补偿共用） ----------
-- 幂等：ref 已存在 → 直接返回当前状态，不重复顺延。
-- 续期起点 = max(now, 当前到期)；当前等级若与发放等级不同，新等级立即生效。
CREATE OR REPLACE FUNCTION public.grant_membership(
  p_family_code text,
  p_level       text,
  p_days        integer,
  p_kind        text DEFAULT 'admin',
  p_ref         text DEFAULT ''
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE
  v_expire    timestamptz;
  v_start     timestamptz;
  v_new       timestamptz;
BEGIN
  IF p_kind NOT IN ('admin', 'purchase', 'trial', 'comp') THEN
    RAISE EXCEPTION 'unsupported grant kind: %', p_kind;
  END IF;
  IF p_level IS NULL OR p_level = '' OR p_level = 'free' THEN
    RAISE EXCEPTION 'grant level must be a paid level';
  END IF;
  IF COALESCE(p_days, 0) <= 0 THEN
    RAISE EXCEPTION 'days must be positive';
  END IF;
  IF p_kind = 'admin' THEN
    PERFORM public.assert_family_access(p_family_code, true); -- 只有家庭 owner 能手动送会员
  ELSE
    PERFORM public.assert_family_access(p_family_code);
  END IF;

  IF p_ref <> '' AND EXISTS (
    SELECT 1 FROM public.membership_grants WHERE id = p_ref
  ) THEN
    SELECT level, expire_at INTO p_level, v_expire FROM public.memberships
      WHERE family_code = p_family_code;
    RETURN jsonb_build_object('level', p_level, 'expire_at', v_expire, 'applied', false);
  END IF;

  INSERT INTO public.memberships (family_code) VALUES (p_family_code)
  ON CONFLICT (family_code) DO NOTHING;
  SELECT expire_at INTO v_expire FROM public.memberships
    WHERE family_code = p_family_code FOR UPDATE;

  v_start := CASE WHEN v_expire IS NULL OR v_expire <= now() THEN now() ELSE v_expire END;
  v_new   := v_start + make_interval(days => p_days);

  INSERT INTO public.membership_grants (id, family_code, kind, level, days, ref)
  VALUES (COALESCE(NULLIF(p_ref, ''), 'grant:' || gen_random_uuid()::text),
          p_family_code, p_kind, p_level, p_days, '{}'::jsonb);

  UPDATE public.memberships
     SET level = p_level, expire_at = v_new, updated_at = now()
   WHERE family_code = p_family_code;

  RETURN jsonb_build_object('level', p_level, 'expire_at', v_new, 'applied', true);
END;
$$;

-- ---------- 10. 会员状态查询 ----------
CREATE OR REPLACE FUNCTION public.membership_of(p_family_code text)
RETURNS jsonb
LANGUAGE plpgsql STABLE
AS $$
DECLARE r public.memberships%ROWTYPE;
BEGIN
  PERFORM public.assert_family_access(p_family_code);
  SELECT * INTO r FROM public.memberships WHERE family_code = p_family_code;
  IF NOT FOUND OR r.expire_at IS NULL OR r.expire_at <= now() THEN
    RETURN jsonb_build_object('level', 'free', 'expire_at', NULL, 'active', false);
  END IF;
  RETURN jsonb_build_object('level', r.level, 'expire_at', r.expire_at, 'active', true);
END;
$$;

-- ---------- 11. 管理层：额度增加（批次） ----------
-- source='admin' 仅家庭 owner；period/purchase/comp 允许家庭成员（周期发放由 consume 内部调）。
-- 幂等：ref 即批次 id，ON CONFLICT DO NOTHING。
CREATE OR REPLACE FUNCTION public.quota_grant(
  p_family_code text,
  p_quota_type  text,
  p_amount      integer,
  p_expires_at  timestamptz DEFAULT NULL,
  p_source      text DEFAULT 'admin',
  p_ref         text DEFAULT ''
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE v_id text;
BEGIN
  IF p_source NOT IN ('admin', 'period', 'purchase', 'comp') THEN
    RAISE EXCEPTION 'unsupported quota source: %', p_source;
  END IF;
  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'amount must be positive';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.quota_plans WHERE quota_type = p_quota_type) THEN
    RAISE EXCEPTION 'unknown quota type: %', p_quota_type;
  END IF;
  IF p_source = 'admin' THEN
    PERFORM public.assert_family_access(p_family_code, true);
  ELSE
    PERFORM public.assert_family_access(p_family_code);
  END IF;

  v_id := COALESCE(NULLIF(p_ref, ''), 'lot:' || gen_random_uuid()::text);
  INSERT INTO public.quota_lots
    (id, family_code, quota_type, granted, expires_at, source, ref)
  VALUES (v_id, p_family_code, p_quota_type, p_amount, p_expires_at, p_source, '{}'::jsonb)
  ON CONFLICT (id) DO NOTHING;

  RETURN jsonb_build_object('lot_id', v_id, 'amount', p_amount,
                            'applied', true);
END;
$$;

-- ---------- 12. 管理层：额度扣减（FIFO 按过期时间，跨批次） ----------
-- 先行锁再验总额：并发扣减串行化，不会双双看到「还够」。
-- 幂等：ref 已出现在扣减流水 → 返回 applied:false。
CREATE OR REPLACE FUNCTION public.quota_deduct(
  p_family_code text,
  p_quota_type  text,
  p_amount      integer,
  p_ref         text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE
  v_avail  integer;
  v_need   integer;
  v_take   integer;
  v_alloc  jsonb := '[]'::jsonb;
  r        record;
BEGIN
  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'amount must be positive';
  END IF;
  PERFORM public.assert_family_access(p_family_code);

  IF p_ref IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.quota_deductions WHERE ref = p_ref
  ) THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'dup');
  END IF;

  -- 行锁所有有效批次（先过期的先拿锁，扣减顺序确定）
  PERFORM l.id FROM public.quota_lots l
    WHERE l.family_code = p_family_code AND l.quota_type = p_quota_type
      AND (l.expires_at IS NULL OR l.expires_at > now())
    ORDER BY l.expires_at ASC NULLS LAST, l.created_at ASC
    FOR UPDATE;

  SELECT COALESCE(sum(l.granted - COALESCE(d.used, 0)), 0) INTO v_avail
    FROM public.quota_lots l
    LEFT JOIN LATERAL (
      SELECT sum(x.amount) AS used FROM public.quota_deductions x WHERE x.lot_id = l.id
    ) d ON true
    WHERE l.family_code = p_family_code AND l.quota_type = p_quota_type
      AND (l.expires_at IS NULL OR l.expires_at > now());

  IF v_avail < p_amount THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'insufficient',
                              'balance', v_avail);
  END IF;

  v_need := p_amount;
  FOR r IN
    SELECT l.id, l.granted,
           COALESCE((SELECT sum(x.amount) FROM public.quota_deductions x
                     WHERE x.lot_id = l.id), 0) AS used
      FROM public.quota_lots l
      WHERE l.family_code = p_family_code AND l.quota_type = p_quota_type
        AND (l.expires_at IS NULL OR l.expires_at > now())
      ORDER BY l.expires_at ASC NULLS LAST, l.created_at ASC
  LOOP
    EXIT WHEN v_need <= 0;
    v_take := LEAST(r.granted - r.used, v_need);
    IF v_take <= 0 THEN CONTINUE; END IF;
    INSERT INTO public.quota_deductions (lot_id, family_code, quota_type, amount, ref)
    VALUES (r.id, p_family_code, p_quota_type, v_take, p_ref);
    v_alloc := v_alloc || jsonb_build_object('lot_id', r.id, 'amount', v_take);
    v_need  := v_need - v_take;
  END LOOP;

  RETURN jsonb_build_object('applied', true, 'balance', v_avail - p_amount,
                            'allocation', v_alloc);
END;
$$;

-- ---------- 13. 管理层：余额 + 批次明细 ----------
CREATE OR REPLACE FUNCTION public.quota_balance(p_family_code text, p_quota_type text)
RETURNS jsonb
LANGUAGE plpgsql STABLE
AS $$
DECLARE v_balance integer; v_lots jsonb;
BEGIN
  PERFORM public.assert_family_access(p_family_code);
  SELECT COALESCE(sum(l.granted - COALESCE(d.used, 0)), 0), jsonb_agg(jsonb_build_object(
           'lot_id', l.id, 'granted', l.granted,
           'remaining', l.granted - COALESCE(d.used, 0),
           'expires_at', l.expires_at, 'source', l.source
         ) ORDER BY l.expires_at ASC NULLS LAST)
    INTO v_balance, v_lots
    FROM public.quota_lots l
    LEFT JOIN LATERAL (
      SELECT sum(x.amount) AS used FROM public.quota_deductions x WHERE x.lot_id = l.id
    ) d ON true
    WHERE l.family_code = p_family_code AND l.quota_type = p_quota_type
      AND (l.expires_at IS NULL OR l.expires_at > now());
  RETURN jsonb_build_object('balance', v_balance, 'lots', COALESCE(v_lots, '[]'::jsonb));
END;
$$;

-- ---------- 14. 消耗层：记录 + 委托扣减（原子） ----------
-- ① ref 幂等（重放返回上次结果）→ ② 懒发放当期额度批次（等级变化下期自动生效）
-- → ③ 委托 quota_deduct（不足整体返回，不留记录）→ ④ 写消耗记录。
CREATE OR REPLACE FUNCTION public.quota_consume(
  p_family_code text,
  p_quota_type  text,
  p_amount      integer,
  p_ref         text,
  p_context     jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE
  v_level    text;
  v_plan     public.quota_plans%ROWTYPE;
  v_period   text;
  v_lot_id   text;
  v_lot_exp  timestamptz;
  v_deduct   jsonb;
BEGIN
  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'amount must be positive';
  END IF;
  IF p_ref IS NULL OR p_ref = '' THEN
    RAISE EXCEPTION 'consume ref required'; -- 消耗必须可幂等
  END IF;
  PERFORM public.assert_family_access(p_family_code);

  -- ① 幂等：同 ref 重放直接返回
  SELECT jsonb_build_object('applied', true, 'balance',
           (SELECT COALESCE(sum(l.granted - COALESCE(d.used, 0)), 0)
              FROM public.quota_lots l
              LEFT JOIN LATERAL (
                SELECT sum(x.amount) AS used FROM public.quota_deductions x
                 WHERE x.lot_id = l.id) d ON true
              WHERE l.family_code = p_family_code AND l.quota_type = p_quota_type
                AND (l.expires_at IS NULL OR l.expires_at > now())),
           'idempotent', true)
    INTO v_deduct
    FROM public.quota_consumptions c
   WHERE c.id = p_ref AND c.quota_type = p_quota_type;
  IF v_deduct IS NOT NULL THEN RETURN v_deduct; END IF;

  -- ② 懒发放当期额度：free / 会员都发，数字按 effective level 查 quota_plans
  SELECT CASE WHEN m.expire_at > now() THEN m.level ELSE 'free' END
    INTO v_level FROM public.memberships m WHERE m.family_code = p_family_code;
  v_level := COALESCE(v_level, 'free');

  SELECT * INTO v_plan FROM public.quota_plans
    WHERE level = v_level AND quota_type = p_quota_type;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'unknown quota type: %', p_quota_type;
  END IF;
  IF v_plan.period = 'daily' THEN
    v_period  := to_char(now(), 'YYYY-MM-DD');
    v_lot_exp := date_trunc('day', now()) + interval '1 day';
  ELSIF v_plan.period = 'monthly' THEN
    v_period  := to_char(now(), 'YYYY-MM');
    v_lot_exp := date_trunc('month', now()) + interval '1 month';
  ELSE
    v_period  := NULL; -- total：不按周期发放，靠管理员/购买发放
    v_lot_exp := NULL;
  END IF;
  IF v_period IS NOT NULL THEN
    v_lot_id := 'period:' || p_quota_type || ':' || v_period;
    INSERT INTO public.quota_lots
      (id, family_code, quota_type, granted, expires_at, source, ref)
    VALUES (v_lot_id, p_family_code, p_quota_type, v_plan.per_period, v_lot_exp,
            'period', jsonb_build_object('level', v_level, 'period', v_period))
    ON CONFLICT (id) DO NOTHING;
  END IF;

  -- ③ 委托管理层扣减（同事务；不足时这里返回，消耗记录不会写入）
  v_deduct := public.quota_deduct(p_family_code, p_quota_type, p_amount, p_ref);
  IF NOT COALESCE((v_deduct->>'applied')::boolean, false) THEN
    RETURN v_deduct;
  END IF;

  -- ④ 消耗记录
  INSERT INTO public.quota_consumptions (id, family_code, quota_type, amount, context, allocation)
  VALUES (p_ref, p_family_code, p_quota_type, p_amount,
          COALESCE(p_context, '{}'::jsonb), v_deduct->'allocation');

  RETURN jsonb_build_object('applied', true, 'balance', (v_deduct->>'balance')::integer,
                            'allocation', v_deduct->'allocation');
END;
$$;

-- ---------- 15. 函数执行权限 ----------
REVOKE EXECUTE ON FUNCTION public.assert_family_access(text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.grant_membership(text, text, integer, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.membership_of(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.quota_grant(text, text, integer, timestamptz, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.quota_deduct(text, text, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.quota_balance(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.quota_consume(text, text, integer, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assert_family_access(text, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_membership(text, text, integer, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.membership_of(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quota_grant(text, text, integer, timestamptz, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quota_deduct(text, text, integer, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quota_balance(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quota_consume(text, text, integer, text, jsonb) TO anon, authenticated;

-- ---------- 16. 只读自检 ----------
-- SELECT level, quota_type, per_period, period FROM public.quota_plans ORDER BY level, quota_type;
-- SELECT family_code, level, expire_at FROM public.memberships;
-- SELECT family_code, quota_type, sum(granted) AS granted_total FROM public.quota_lots GROUP BY 1,2;
-- 余额自洽：lots granted - deductions 合计 = balance 查询结果
-- SELECT l.family_code, l.quota_type, l.id, l.granted,
--        l.granted - COALESCE((SELECT sum(x.amount) FROM public.quota_deductions x WHERE x.lot_id = l.id),0) AS remaining
--   FROM public.quota_lots l ORDER BY 1,2,3;

-- ---------- 17. 回滚 ----------
-- DROP FUNCTION public.quota_consume(text,text,integer,text,jsonb);
-- DROP FUNCTION public.quota_balance(text,text);
-- DROP FUNCTION public.quota_deduct(text,text,integer,text);
-- DROP FUNCTION public.quota_grant(text,text,integer,timestamptz,text,text);
-- DROP FUNCTION public.membership_of(text);
-- DROP FUNCTION public.grant_membership(text,text,integer,text,text);
-- DROP FUNCTION public.assert_family_access(text,boolean);
-- DROP TABLE public.quota_consumptions;
-- DROP TABLE public.quota_deductions;
-- DROP TABLE public.quota_lots;
-- DROP TABLE public.quota_plans;
-- DROP TABLE public.membership_grants;
-- DROP TABLE public.memberships;
-- （前端未接入前回滚零业务影响；接入后回滚需同时下线前端额度调用点）
-- =====================================================================
