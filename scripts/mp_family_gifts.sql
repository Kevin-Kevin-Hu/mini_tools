-- =====================================================================
-- 家庭维度礼物清单（2026-11-29 待执行 → 用户已拍板「搞」）
-- 应用：wbapp_05aJ7qUN2BFYi0c3ZA7Om3（EduPace 小程序）
--
-- 背景：礼物此前是「每个孩子一份」，存在 child_users.meta.gifts。
-- 用户拍板：礼物清单改成**家庭维度共享一份**，心愿单/兑换记录仍归孩子。
--
-- 设计：
--   · family_gifts 一行一件礼物；(family_code, gift_id) 与
--     (family_code, name_key) 双唯一，防止多孩子各塞一份重复礼物。
--   · 未加入家庭的用户用 owner_id 当 family_code（个人家庭），行为不变。
--   · gift_id 沿用 meta.gifts[].id（如 icecream / gift-xxx），心愿/兑换
--     里的 giftId 引用不会失效；同名不同 id 的礼物合并时，former_ids
--     记在 data 里，不改写孩子的 wishes/redeemed 历史。
--   · 空表 ≠ 没初始化：家长主动删光礼物后不能又被种子补回。
--     前端用 child_users.meta.familyGiftsSeeded = 家庭码 作标记（仍走 patch_child_meta）。
--   · owner_id 默认 auth.uid()，RLS 仍是 owner / 同家庭 OR 并存，
--     USING 与 WITH CHECK 都带 `owner_id = auth.uid() OR` 前缀
--     （历史踩坑：漏了前缀，未入家庭者连自己的行都写不进去）。
--
-- 迁移去重规则（同名 = lower(btrim(name)) 相同）：
--   1) 保留被心愿/兑换引用次数最多的那条（giftId 历史不失效）；
--   2) 引用数相同则取最早创建的孩子、再按 gift_id 字典序；
--   3) 被合并掉的 id 写进 data.former_ids，不删除任何孩子数据。
--
-- ⚠️ child_users.meta.gifts 原样保留作回滚源，本脚本不 UPDATE/DELETE 它，
--    也不碰 meta.stars / wishes / redeemed。
--
-- 执行：每条语句单独一次 exec_sql(mode=migrate)；GRANT 先于 CREATE POLICY。
-- 回滚：DROP TABLE public.family_gifts（旧版代码读 meta.gifts，立即恢复）。
-- =====================================================================

-- ---------- 1. 表 ----------
CREATE TABLE IF NOT EXISTS public.family_gifts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_code text NOT NULL DEFAULT '',           -- 家庭码；未入家庭 = owner_id
  gift_id     text NOT NULL,                      -- 前端稳定业务 id，历史引用靠它
  name        text NOT NULL DEFAULT '',
  name_key    text NOT NULL DEFAULT '',           -- lower(btrim(name))，去重键
  cost        integer NOT NULL DEFAULT 0,
  icon        text NOT NULL DEFAULT '🎁',
  ord         integer NOT NULL DEFAULT 0,
  owner_id    text NOT NULL DEFAULT auth.uid(),
  data        jsonb NOT NULL DEFAULT '{}'::jsonb, -- former_ids / migrated_from
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (family_code, gift_id),
  UNIQUE (family_code, name_key)
);

CREATE INDEX IF NOT EXISTS family_gifts_family_ord_idx
  ON public.family_gifts (family_code, ord);
CREATE INDEX IF NOT EXISTS family_gifts_owner_idx
  ON public.family_gifts (owner_id);

-- ---------- 2. RLS：两道门（GRANT 必须在 POLICY 之前） ----------
ALTER TABLE public.family_gifts ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.family_gifts TO anon, authenticated;

DROP POLICY IF EXISTS family_gifts_owner ON public.family_gifts;
CREATE POLICY family_gifts_owner ON public.family_gifts FOR ALL TO anon, authenticated
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid());

DROP POLICY IF EXISTS family_gifts_family ON public.family_gifts;
CREATE POLICY family_gifts_family ON public.family_gifts FOR ALL TO anon, authenticated
USING (
  owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.family_members fm
    WHERE fm.family_code = family_gifts.family_code
      AND fm.owner_id = auth.uid()
  )
)
WITH CHECK (
  owner_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.family_members fm
    WHERE fm.family_code = family_gifts.family_code
      AND fm.owner_id = auth.uid()
  )
);

-- ---------- 3. 迁移：孩子 meta.gifts → 家庭一份（只 INSERT，不改源数据） ----------
WITH child_family AS (
  SELECT c.id, c.owner_id, c.created_at, c.meta,
         COALESCE(NULLIF(fm.family_code, ''), c.owner_id) AS family_code
  FROM public.child_users c
  LEFT JOIN LATERAL (
    SELECT fm2.family_code FROM public.family_members fm2
    WHERE fm2.owner_id = c.owner_id
    ORDER BY fm2.created_at
    LIMIT 1
  ) fm ON true
),
refs AS (
  SELECT cf.family_code, x.value->>'giftId' AS gift_id, count(*)::integer AS n
  FROM child_family cf
  CROSS JOIN LATERAL jsonb_array_elements(
    COALESCE(cf.meta->'wishes', '[]'::jsonb) || COALESCE(cf.meta->'redeemed', '[]'::jsonb)
  ) AS x(value)
  WHERE x.value->>'giftId' IS NOT NULL
  GROUP BY 1, 2
),
raw AS (
  SELECT cf.family_code, cf.id AS child_id, cf.owner_id, cf.created_at AS child_created_at,
         g.value->>'id' AS gift_id,
         NULLIF(btrim(g.value->>'name'), '') AS name,
         lower(btrim(g.value->>'name')) AS name_key,
         CASE WHEN (g.value->>'cost') ~ '^[0-9]+$' THEN (g.value->>'cost')::integer ELSE 0 END AS cost,
         COALESCE(NULLIF(g.value->>'icon', ''), '🎁') AS icon,
         (g.ordinality - 1)::integer AS ord
  FROM child_family cf
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(cf.meta->'gifts') = 'array'
         THEN cf.meta->'gifts' ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS g(value, ordinality)
  WHERE g.value->>'id' IS NOT NULL
    AND NULLIF(btrim(g.value->>'name'), '') IS NOT NULL
),
ranked AS (
  SELECT r.*,
         row_number() OVER (
           PARTITION BY r.family_code, r.name_key
           ORDER BY COALESCE(t.n, 0) DESC, r.child_created_at ASC, r.gift_id ASC
         ) AS rn,
         min(r.ord) OVER (PARTITION BY r.family_code, r.name_key) AS ord_min
  FROM raw r
  LEFT JOIN refs t ON t.family_code = r.family_code AND t.gift_id = r.gift_id
),
aliases AS (
  -- 去重后的旧 id 列表：用 DISTINCT 子查询 + 普通聚合，
  -- 云数据库不支持窗口函数里的 DISTINCT（DATABASE_0A000）
  SELECT d.family_code, d.name_key, jsonb_agg(d.gift_id ORDER BY d.gift_id) AS former_ids
  FROM (SELECT DISTINCT family_code, name_key, gift_id FROM raw) d
  GROUP BY d.family_code, d.name_key
)
INSERT INTO public.family_gifts
  (family_code, gift_id, name, name_key, cost, icon, ord, owner_id, data)
SELECT r.family_code, r.gift_id, r.name, r.name_key, GREATEST(0, r.cost), r.icon,
       r.ord_min, r.owner_id,
       jsonb_build_object('former_ids', a.former_ids, 'migrated_from', r.child_id)
FROM ranked r
LEFT JOIN aliases a ON a.family_code = r.family_code AND a.name_key = r.name_key
WHERE r.rn = 1
ON CONFLICT DO NOTHING;

-- ---------- 4. 只读自检 ----------
-- SELECT family_code, count(*) AS gifts FROM public.family_gifts GROUP BY 1 ORDER BY 1;
-- SELECT family_code, name_key, count(*) FROM public.family_gifts GROUP BY 1,2 HAVING count(*) > 1; -- 必须为空
-- SELECT count(*) FROM public.child_users
--   WHERE jsonb_typeof(meta->'gifts') = 'array'; -- 迁移后仍应等于迁移前，源数据没动

-- ---------- 5. 回滚 ----------
-- DROP TABLE public.family_gifts;  -- child_users.meta.gifts 原封不动，旧版代码直接恢复
