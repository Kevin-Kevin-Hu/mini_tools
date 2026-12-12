-- =====================================================================
-- 会员体系 + 统一额度机制 v2（2026-12-06 设计稿，待用户批准后执行）
-- 应用：wbapp_05aJ7qUN2BFYi0c3ZA7Om3（EduPace 小程序）
--
-- v2 相对 v1 的调整（用户反馈）：
--   · 砍掉 quota_deductions：与 quota_consumptions 重复。
--     扣减直接更新发放表的 remaining 列，跨批次分配明细放消耗记录 allocation。
--     发放表加「可信写入」触发器（app.quota_write GUC，对标 star_ledger）。
--   · quota_lots 改名 quota_grants：它就是「额度发放表」——一行 = 一次发放
--     = 一个批次，remaining 在行上；管理员发放/周期懒发放/未来购买发放共用。
--   · 保留 quota_plans 配置表（用户拍板「可以有」）：等级×类型→数字+周期，
--     脚本 INSERT 播种 + 后续人工 UPDATE；周期懒发放实时读它，
--     调数字不用改函数；quota_allowance() 函数只是它的读取封装。
--
-- 背景与用户拍板：
--   ① 购买只是获得会员身份的一种方式，管理员（家庭 owner）也可以直接添加会员
--     —— 发放来源解耦：purchase / admin / trial / comp 走同一入口。
--   ② 额度管理和消耗分开：
--     · 管理层 = 库存语义：增加（quota_grant 插发放批次）、扣减（quota_consume
--       内部 FIFO 更新 remaining）、过期（惰性判定，只认未过期批次）
--     · 消耗层 = 业务消耗记录 + 同事务调用管理层扣减，记录与扣减原子一致
--   ③ 会员与额度都是家庭维度：在家庭设置里开通，家庭内多个孩子共享同一个
--     额度池（task_items 按 child 区分，但额度扣减只认 family_code）。
--   ④ 额度按「类型」管理权益（任务数量 / 计算题生成 / 成长周报 …），
--     每个类型可有独立周期（daily / monthly / total），会员等级决定当期额度数字。
--   ⑤ 额度只管「新增」（2026-12-06 用户拍板）：
--     · 只有创建新数据的操作才调 quota_consume（新建任务 / 生成计算题 / 生成报告…）
--     · 修改（改名 / 改时间 / 改排期 / 延后 / 复制到关联目标等）一律不消耗额度
--       —— 注意：复制计划到某一天是「新增」，每个复制出来的任务都要消耗
--     · 删除不退额度：消耗记录 append-only，没有退回/冲正 RPC；
--       删了重建 = 重新消耗一次
--
-- 设计（对标 star_ledger 的三条铁律）：
--   · 幂等键：发放 id = 发放 ref（ON CONFLICT DO NOTHING）；
--     消耗 id = 业务 ref（重放返回上次结果，不重复扣）。
--   · SECURITY INVOKER（默认）：RLS 照常生效、auth.uid() 是调用者，
--     不用 SECURITY DEFINER；函数内先 FOR UPDATE 行锁再验余额。
--   · 周期额度零定时任务：月度/日度额度 = 懒发放一个当期批次
--     （id = period:<type>:<周期键>，天然幂等），批次带 expires_at，
--     余额与扣减只认未过期批次；过期批次留作审计，不物理删除。
--   · 作用域 = 家庭维度；⚠️ 不允许无家庭用户（2026-12-06 用户拍板，
--     现有数据 2/2 用户均已入家庭）：所有会员/额度操作都要求调用者
--     是 family_members 成员，没有「用 openid 当家庭码」的回退。
--   · 会员到期后 effective level 自动回落 free，下个周期按 free 发放。
--
-- 执行方式：每条语句单独一次 exec_sql(mode=migrate)；GRANT 先于 CREATE POLICY。
-- 回滚：见文末（全部 DROP，无存量数据迁移，业务零依赖即可回退）。
-- =====================================================================

-- ---------- 1. memberships：会员身份派生缓存 ----------
-- 真相在 membership_grants 流水；这行只是「当前状态」缓存，仅 grant RPC 写
-- （membership_trusted_write 触发器拦截直写，防止前端把自己改成钻石会员）。
CREATE TABLE IF NOT EXISTS public.memberships (
  family_code text PRIMARY KEY,                 -- 家庭码；所有用户必须已入家庭
  -- ⚠️ 会员是家庭维度：一人开通全家受益，家庭内所有孩子共享权益
  level       text NOT NULL DEFAULT 'free',     -- diamond / 未来扩展等级；free 不写行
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

-- ---------- 3. quota_grants：额度发放表（一行 = 一次发放 = 一个批次） ----------
-- granted 发放量，remaining 当前剩余；扣减 = UPDATE remaining（仅额度 RPC 可写）。
-- id 即发放幂等键：管理员发放用客户端 ref，周期发放固定为 period:<type>:<周期键>。
-- expires_at NULL = 永不过期；过期批次余额自动不计（惰性判定），留作审计。
CREATE TABLE IF NOT EXISTS public.quota_grants (
  id          text PRIMARY KEY,
  family_code text NOT NULL,
  quota_type  text NOT NULL,                    -- task / math_gen / report / …
  granted     integer NOT NULL CHECK (granted > 0),
  remaining   integer NOT NULL CHECK (remaining >= 0 AND remaining <= granted),
  expires_at  timestamptz,
  source      text NOT NULL DEFAULT 'admin',    -- admin / period / purchase / comp
  owner_id    text NOT NULL DEFAULT auth.uid(),
  ref         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quota_grants_scope_idx
  ON public.quota_grants (family_code, quota_type, expires_at);
ALTER TABLE public.quota_grants ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON public.quota_grants TO anon, authenticated;

-- ---------- 4. quota_consumptions：业务消耗记录（append-only，可当用量历史） ----------
-- 消耗层唯一写入点 quota_consume：幂等 → 懒发放 → 扣 remaining → 写本表，同一事务。
-- target_type + target_id = 消耗依据：本次消耗具体落在哪类业务的哪个对象上
--   （如 worksheet:<练习卷id>、report:<周报id>、task:<任务tid>），
--   凭它可以回答「这个对象消耗过没有/扣了多少」。
-- context 存补充信息（功能名 / 孩子 / 关联对象等）；allocation 存批次分配明细（审计）。
CREATE TABLE IF NOT EXISTS public.quota_consumptions (
  id          text PRIMARY KEY,                 -- 幂等键 = 业务 ref（如 math_gen:<family>:<日期>:<序号>）
  family_code text NOT NULL,
  quota_type  text NOT NULL,
  amount      integer NOT NULL CHECK (amount > 0),
  target_type text NOT NULL DEFAULT '',         -- 消耗对象类型（worksheet / report / task / …）
  target_id   text NOT NULL DEFAULT '',         -- 消耗对象 ID（业务对象主键）
  context     jsonb NOT NULL DEFAULT '{}'::jsonb,
  allocation  jsonb NOT NULL DEFAULT '[]'::jsonb, -- [{lot_id, amount}, …]
  owner_id    text NOT NULL DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS quota_consumptions_scope_idx
  ON public.quota_consumptions (family_code, quota_type, created_at DESC);
-- 按「消耗对象」反查：这个练习卷/周报消耗过没有、扣了多少
CREATE INDEX IF NOT EXISTS quota_consumptions_target_idx
  ON public.quota_consumptions (target_type, target_id) WHERE target_id <> '';
ALTER TABLE public.quota_consumptions ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT ON public.quota_consumptions TO anon, authenticated; -- append-only

-- ---------- 5. quota_plans：会员额度配置表（自动发放的依据） ----------
-- 等级 × 类型 → 当期额度数字 + 周期。周期懒发放读这张表：
-- 该家庭该周期第一次消耗时，按其 effective level 查出 per_period 发一个当期批次，
-- 之后同一周期不再重复发（批次 id = period:<type>:<周期键> 幂等）。
-- 调数字 = UPDATE 这张表（当期已发的批次不追溯，下个周期自动按新数字发）。
-- 数据来源：本脚本的 INSERT 播种 + 后续人工 UPDATE（全局配置，不对前端开放写）。
-- period: daily / monthly / total（total = 永久池，不按周期自动发放）。
CREATE TABLE IF NOT EXISTS public.quota_plans (
  level      text NOT NULL,                     -- free / diamond
  quota_type text NOT NULL,                     -- task / math_gen / report / …
  per_period integer NOT NULL,                  -- 每周期额度数字（0 = 该等级不可用）
  period     text NOT NULL,                     -- daily / monthly / total
  PRIMARY KEY (level, quota_type)
);
ALTER TABLE public.quota_plans ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.quota_plans TO anon, authenticated; -- 前端只读，可展示「会员每月 500 次」
DROP POLICY IF EXISTS quota_plans_read ON public.quota_plans;
CREATE POLICY quota_plans_read ON public.quota_plans FOR SELECT TO anon, authenticated
USING (true);

INSERT INTO public.quota_plans (level, quota_type, per_period, period) VALUES
  -- 免费会员：核心功能不受限，报告每月 1 份作转化入口，档案导出不开放
  -- task=5 是测试值（2026-12-06 用户指定），上线前再调
  ('free',    'task',     5,   'daily'),
  ('free',    'math_gen', 3,   'daily'),
  ('free',    'goal',     5,   'monthly'),
  ('free',    'report',   1,   'monthly'),
  ('free',    'archive',  0,   'monthly'),
  -- 青铜会员：即 2026-12-06 版钻石额度（2026-12-07 新增等级）
  ('bronze',  'task',     10,  'daily'),
  ('bronze',  'math_gen', 30,  'daily'),
  ('bronze',  'goal',     50,  'monthly'),
  ('bronze',  'report',   12,  'monthly'),
  ('bronze',  'archive',  10,  'monthly'),
  -- 钻石会员：2026-12-07 起为青铜的 5 倍
  ('diamond', 'task',     50,  'daily'),
  ('diamond', 'math_gen', 150, 'daily'),
  ('diamond', 'goal',     250, 'monthly'),
  ('diamond', 'report',   60,  'monthly'),
  ('diamond', 'archive',  50,  'monthly')
ON CONFLICT (level, quota_type) DO NOTHING;

-- ---------- 6. 可信写入触发器（对标 star_ledger 的 ledger_trusted_write） ----------
-- 额度表与会员表的写入只能发生在额度/会员 RPC 事务内（set_config 局部标记），
-- 前端直写表会被触发器拒绝；remaining 守恒与批次不可变性也在这里强制。
CREATE OR REPLACE FUNCTION public.quota_trusted_write() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF current_setting('app.quota_write', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'quota 表只能通过额度 RPC 写入';
  END IF;
  IF TG_TABLE_NAME = 'quota_grants' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.remaining IS DISTINCT FROM NEW.granted THEN
        RAISE EXCEPTION '新批次 remaining 必须等于 granted';
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE：除 remaining 外一切不可变
    IF NEW.id IS DISTINCT FROM OLD.id
       OR NEW.family_code IS DISTINCT FROM OLD.family_code
       OR NEW.quota_type IS DISTINCT FROM OLD.quota_type
       OR NEW.granted IS DISTINCT FROM OLD.granted
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.source IS DISTINCT FROM OLD.source
       OR NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
      RAISE EXCEPTION '发放批次不可变，只能扣 remaining';
    END IF;
    IF NEW.remaining < 0 OR NEW.remaining > NEW.granted THEN
      RAISE EXCEPTION 'remaining 越界';
    END IF;
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $fn$;

DROP TRIGGER IF EXISTS quota_grants_trusted_write ON public.quota_grants;
CREATE TRIGGER quota_grants_trusted_write
BEFORE INSERT OR UPDATE ON public.quota_grants
FOR EACH ROW EXECUTE FUNCTION public.quota_trusted_write();

DROP TRIGGER IF EXISTS quota_consumptions_trusted_write ON public.quota_consumptions;
CREATE TRIGGER quota_consumptions_trusted_write
BEFORE INSERT ON public.quota_consumptions
FOR EACH ROW EXECUTE FUNCTION public.quota_trusted_write();

-- 会员表同理：仅 grant_membership RPC 可写（app.membership_write 标记）
CREATE OR REPLACE FUNCTION public.membership_trusted_write() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF current_setting('app.membership_write', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'membership 表只能通过会员 RPC 写入';
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $fn$;

DROP TRIGGER IF EXISTS memberships_trusted_write ON public.memberships;
CREATE TRIGGER memberships_trusted_write
BEFORE INSERT OR UPDATE ON public.memberships
FOR EACH ROW EXECUTE FUNCTION public.membership_trusted_write();

DROP TRIGGER IF EXISTS membership_grants_trusted_write ON public.membership_grants;
CREATE TRIGGER membership_grants_trusted_write
BEFORE INSERT ON public.membership_grants
FOR EACH ROW EXECUTE FUNCTION public.membership_trusted_write();

-- ---------- 7. RLS：四张业务表统一 owner / 同家庭双策略 ----------
-- ⚠️ USING / WITH CHECK 都带 `owner_id = auth.uid() OR` 前缀（历史踩坑）。
-- 所有用户必须已入家庭（family_members 有行）；无「个人家庭」回退。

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
  FOREACH t IN ARRAY ARRAY['membership_grants','quota_grants','quota_consumptions']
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
-- 调用者必须是 p_family_code 的成员；p_owner_only 再要求 role='owner'。
-- 不允许无家庭用户（没有 openid 当家庭码的回退）。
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

-- ---------- 9a. 等级 × 类型 → 额度数字（读 quota_plans 配置表） ----------
-- 返回 { per_period, period }；配置表缺行视为未知类型（抛异常）。
-- 调额度数字 = UPDATE quota_plans，不用改函数。
CREATE OR REPLACE FUNCTION public.quota_allowance(
  p_level      text,
  p_quota_type text
) RETURNS jsonb
LANGUAGE plpgsql STABLE
AS $$
DECLARE r public.quota_plans%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.quota_plans
    WHERE level = p_level AND quota_type = p_quota_type;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no quota plan for level=% type=%', p_level, p_quota_type;
  END IF;
  RETURN jsonb_build_object('per_period', r.per_period, 'period', r.period);
END;
$$;

-- ---------- 10. 会员发放（唯一入口，购买/管理员/试用/补偿共用） ----------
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
  v_expire timestamptz;
  v_start  timestamptz;
  v_new    timestamptz;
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

  PERFORM set_config('app.membership_write', '1', true);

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

-- ---------- 11. 会员状态查询 ----------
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

-- ---------- 12. 管理层：额度发放（增加批次；加/续都是插一行） ----------
-- source='admin' 仅家庭 owner；period/purchase/comp 允许家庭成员
-- （period 的周期懒发放由 quota_consume 内部直接插，不经本 RPC）。
-- 幂等：ref 即批次 id，重复发放返回 applied:false。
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
DECLARE
  v_id     text;
  v_inserted boolean;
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

  PERFORM set_config('app.quota_write', '1', true);
  v_id := COALESCE(NULLIF(p_ref, ''), 'lot:' || gen_random_uuid()::text);
  INSERT INTO public.quota_grants
    (id, family_code, quota_type, granted, remaining, expires_at, source, ref)
  VALUES (v_id, p_family_code, p_quota_type, p_amount, p_amount, p_expires_at,
          p_source, '{}'::jsonb)
  ON CONFLICT (id) DO NOTHING
  RETURNING true INTO v_inserted;

  RETURN jsonb_build_object('lot_id', v_id, 'amount', p_amount,
                            'applied', COALESCE(v_inserted, false));
END;
$$;

-- ---------- 13. 管理层：余额 + 批次明细 ----------
-- 只认未过期批次（惰性过期）；批次明细给前端展示「其中 100 次将于 xx 过期」。
CREATE OR REPLACE FUNCTION public.quota_balance(p_family_code text, p_quota_type text)
RETURNS jsonb
LANGUAGE plpgsql STABLE
AS $$
DECLARE v_balance integer; v_lots jsonb;
BEGIN
  PERFORM public.assert_family_access(p_family_code);
  IF NOT EXISTS (SELECT 1 FROM public.quota_plans WHERE quota_type = p_quota_type) THEN
    RAISE EXCEPTION 'unknown quota type: %', p_quota_type;
  END IF;
  SELECT COALESCE(sum(g.remaining), 0), jsonb_agg(jsonb_build_object(
           'lot_id', g.id, 'granted', g.granted, 'remaining', g.remaining,
           'expires_at', g.expires_at, 'source', g.source
         ) ORDER BY g.expires_at ASC NULLS LAST)
    INTO v_balance, v_lots
    FROM public.quota_grants g
    WHERE g.family_code = p_family_code AND g.quota_type = p_quota_type
      AND (g.expires_at IS NULL OR g.expires_at > now());
  RETURN jsonb_build_object('balance', v_balance, 'lots', COALESCE(v_lots, '[]'::jsonb));
END;
$$;

-- ---------- 14. 消耗层：记录 + 扣减（原子，唯一扣减入口） ----------
-- ① ref 幂等（重放返回上次结果）→ ② 懒发放当期额度批次（等级变化下期自动生效）
-- → ③ FIFO 按过期时间扣 remaining（先行锁再验总额，不足整体返回不留记录）
-- → ④ 写消耗记录（target_type+target_id = 消耗对象；allocation 存批次分配明细）。
-- 管理员手动扣减也走这里：p_context 传 {"source":"admin"}，审计可查。
CREATE OR REPLACE FUNCTION public.quota_consume(
  p_family_code text,
  p_quota_type  text,
  p_amount      integer,
  p_ref         text,
  p_target_type text DEFAULT '',
  p_target_id   text DEFAULT '',
  p_context     jsonb DEFAULT '{}'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql VOLATILE
AS $$
DECLARE
  v_level   text;
  v_plan    jsonb;
  v_period  text;
  v_lot_id  text;
  v_lot_exp timestamptz;
  v_avail   integer;
  v_need    integer;
  v_take    integer;
  v_alloc   jsonb := '[]'::jsonb;
  r         record;
BEGIN
  IF COALESCE(p_amount, 0) <= 0 THEN
    RAISE EXCEPTION 'amount must be positive';
  END IF;
  IF p_ref IS NULL OR p_ref = '' THEN
    RAISE EXCEPTION 'consume ref required'; -- 消耗必须可幂等
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.quota_plans WHERE quota_type = p_quota_type) THEN
    RAISE EXCEPTION 'unknown quota type: %', p_quota_type;
  END IF;
  PERFORM public.assert_family_access(p_family_code);
  PERFORM set_config('app.quota_write', '1', true);

  -- ① 幂等：同 ref 重放直接返回（当前余额，不重复扣）
  IF EXISTS (
    SELECT 1 FROM public.quota_consumptions c
     WHERE c.id = p_ref AND c.quota_type = p_quota_type
  ) THEN
    SELECT COALESCE(sum(g.remaining), 0) INTO v_avail
      FROM public.quota_grants g
      WHERE g.family_code = p_family_code AND g.quota_type = p_quota_type
        AND (g.expires_at IS NULL OR g.expires_at > now());
    RETURN jsonb_build_object('applied', true, 'idempotent', true, 'balance', v_avail);
  END IF;

  -- ② 懒发放当期额度：free / 会员都发，数字按 effective level 查配置
  SELECT CASE WHEN m.expire_at > now() THEN m.level ELSE 'free' END
    INTO v_level FROM public.memberships m WHERE m.family_code = p_family_code;
  v_level := COALESCE(v_level, 'free');
  v_plan  := public.quota_allowance(v_level, p_quota_type);

  IF v_plan->>'period' = 'daily' THEN
    v_period  := to_char(now(), 'YYYY-MM-DD');
    v_lot_exp := date_trunc('day', now()) + interval '1 day';
  ELSIF v_plan->>'period' = 'monthly' THEN
    v_period  := to_char(now(), 'YYYY-MM');
    v_lot_exp := date_trunc('month', now()) + interval '1 month';
  ELSE
    v_period  := NULL; -- total：不按周期发放，靠管理员/购买发放
    v_lot_exp := NULL;
  END IF;
  IF v_period IS NOT NULL AND (v_plan->>'per_period')::integer > 0 THEN
    -- per_period = 0 = 该等级不开放此额度（如免费会员的档案导出）：
    -- 跳过懒发放，余额自然走 insufficient；家庭若有管理员/补偿发放的批次仍可扣。
    v_lot_id := 'period:' || p_quota_type || ':' || v_period;
    INSERT INTO public.quota_grants
      (id, family_code, quota_type, granted, remaining, expires_at, source, ref)
    VALUES (v_lot_id, p_family_code, p_quota_type,
            (v_plan->>'per_period')::integer, (v_plan->>'per_period')::integer,
            v_lot_exp, 'period',
            jsonb_build_object('level', v_level, 'period', v_period))
    ON CONFLICT (id) DO NOTHING;
  END IF;

  -- ③ 行锁所有有效批次（先过期的先扣）→ 验总额 → 逐批次扣 remaining
  PERFORM g.id FROM public.quota_grants g
    WHERE g.family_code = p_family_code AND g.quota_type = p_quota_type
      AND (g.expires_at IS NULL OR g.expires_at > now())
    ORDER BY g.expires_at ASC NULLS LAST, g.created_at ASC
    FOR UPDATE;

  SELECT COALESCE(sum(g.remaining), 0) INTO v_avail
    FROM public.quota_grants g
    WHERE g.family_code = p_family_code AND g.quota_type = p_quota_type
      AND (g.expires_at IS NULL OR g.expires_at > now());

  IF v_avail < p_amount THEN
    RETURN jsonb_build_object('applied', false, 'reason', 'insufficient',
                              'balance', v_avail);
  END IF;

  v_need := p_amount;
  FOR r IN
    SELECT g.id, g.remaining
      FROM public.quota_grants g
      WHERE g.family_code = p_family_code AND g.quota_type = p_quota_type
        AND (g.expires_at IS NULL OR g.expires_at > now())
      ORDER BY g.expires_at ASC NULLS LAST, g.created_at ASC
  LOOP
    EXIT WHEN v_need <= 0;
    v_take := LEAST(r.remaining, v_need);
    IF v_take <= 0 THEN CONTINUE; END IF;
    UPDATE public.quota_grants SET remaining = remaining - v_take
     WHERE id = r.id;
    v_alloc := v_alloc || jsonb_build_object('lot_id', r.id, 'amount', v_take);
    v_need  := v_need - v_take;
  END LOOP;

  -- ④ 消耗记录（扣减成功才写；target_type+target_id 记消耗对象，allocation 审计批次分配）
  INSERT INTO public.quota_consumptions
    (id, family_code, quota_type, amount, target_type, target_id, context, allocation)
  VALUES (p_ref, p_family_code, p_quota_type, p_amount,
          COALESCE(p_target_type, ''), COALESCE(p_target_id, ''),
          COALESCE(p_context, '{}'::jsonb), v_alloc);

  RETURN jsonb_build_object('applied', true, 'balance', v_avail - p_amount,
                            'allocation', v_alloc);
END;
$$;

-- ---------- 15. 函数执行权限 ----------
REVOKE EXECUTE ON FUNCTION public.assert_family_access(text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.quota_allowance(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.grant_membership(text, text, integer, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.membership_of(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.quota_grant(text, text, integer, timestamptz, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.quota_balance(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.quota_consume(text, text, integer, text, text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assert_family_access(text, boolean) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quota_allowance(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.grant_membership(text, text, integer, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.membership_of(text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quota_grant(text, text, integer, timestamptz, text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quota_balance(text, text) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quota_consume(text, text, integer, text, text, text, jsonb) TO anon, authenticated;

-- ---------- 16. 只读自检 ----------
-- SELECT family_code, level, expire_at FROM public.memberships;
-- SELECT family_code, quota_type, sum(granted) AS granted_total, sum(remaining) AS balance
--   FROM public.quota_grants GROUP BY 1,2;
-- 余额自洽：quota_balance 返回 = sum(未过期批次 remaining)
-- SELECT g.family_code, g.quota_type, g.id, g.granted, g.remaining, g.expires_at, g.source
--   FROM public.quota_grants g ORDER BY 1,2,3;
-- SELECT * FROM public.quota_consumptions ORDER BY created_at DESC LIMIT 20;

-- ---------- 17. 回滚 ----------
-- DROP FUNCTION public.quota_consume(text,text,integer,text,text,text,jsonb);
-- DROP FUNCTION public.quota_balance(text,text);
-- DROP FUNCTION public.quota_grant(text,text,integer,timestamptz,text,text);
-- DROP FUNCTION public.quota_allowance(text,text);
-- DROP FUNCTION public.membership_of(text);
-- DROP FUNCTION public.grant_membership(text,text,integer,text,text);
-- DROP FUNCTION public.assert_family_access(text,boolean);
-- DROP TRIGGER IF EXISTS quota_grants_trusted_write ON public.quota_grants;
-- DROP TRIGGER IF EXISTS quota_consumptions_trusted_write ON public.quota_consumptions;
-- DROP TRIGGER IF EXISTS memberships_trusted_write ON public.memberships;
-- DROP TRIGGER IF EXISTS membership_grants_trusted_write ON public.membership_grants;
-- DROP FUNCTION public.quota_trusted_write();
-- DROP FUNCTION public.membership_trusted_write();
-- DROP TABLE public.quota_consumptions;
-- DROP TABLE public.quota_grants;
-- DROP TABLE public.quota_plans;
-- DROP TABLE public.membership_grants;
-- DROP TABLE public.memberships;
-- （前端未接入前回滚零业务影响；接入后回滚需同时下线前端额度调用点）
-- =====================================================================
