// 会员等级的展示元数据与格式化（纯函数，供「我的」页与后续会员面板共用）。
// 等级取值与服务端一致：free / bronze / diamond（scripts/mp_membership_quota.sql 的 quota_plans）。
const LEVEL_META = {
  free: { name: "免费会员", icon: "🆓" },
  bronze: { name: "青铜会员", icon: "🥉" },
  diamond: { name: "钻石会员", icon: "💎" },
};
const FALLBACK = LEVEL_META.free;

function metaOf(level) {
  return LEVEL_META[level] || FALLBACK;
}

function pad2(n) {
  return n < 10 ? "0" + n : "" + n;
}

// expire_at（ISO 串 / 时间戳）→ YYYY-MM-DD；解析失败返回空串
function expireText(expireAt) {
  if (!expireAt) return "";
  const d = new Date(expireAt);
  if (!(d.getTime() > 0)) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// membership_of 的返回 { level, expire_at, active } → 徽章数据。
// 会员是家庭维度的派生状态：服务端不可用/没开通/已到期 → 一律按 free 展示。
function badgeOf(m) {
  const res = m || {};
  const active = !!res.active;
  const meta = metaOf(active ? res.level : "free");
  return {
    level: meta === LEVEL_META.free ? "free" : res.level,
    icon: meta.icon,
    name: meta.name,
    active,
    sub: active ? `${expireText(res.expire_at)} 到期` : "",
  };
}

// 额度类型的展示元数据、排序与周期标签（会员说明页的权益对比表用）
const QUOTA_META = {
  task: { name: "新建任务", icon: "📝" },
  math_gen: { name: "计算题生成", icon: "🧮" },
  goal: { name: "新建目标", icon: "🎯" },
  report: { name: "成长报告", icon: "📊" },
  archive: { name: "成长档案导出", icon: "📚" },
};
const PERIOD_LABEL = { daily: "每天", monthly: "每月", total: "总量" };
const PLAN_ORDER = ["task", "math_gen", "goal", "report", "archive"];

// quota_plans 行数组 → 权益对比行（未知类型忽略；0 = 该等级不开放，显示「—」）
function planRows(plans) {
  const by = {};
  (plans || []).forEach((p) => {
    if (p && p.level && QUOTA_META[p.quota_type]) {
      (by[p.quota_type] = by[p.quota_type] || {})[p.level] = p;
    }
  });
  return PLAN_ORDER.filter((t) => by[t] && by[t].free).map((t) => {
    const f = by[t].free;
    const num = (p) => (p && p.per_period > 0 ? String(p.per_period) : "—");
    return {
      icon: QUOTA_META[t].icon,
      name: QUOTA_META[t].name,
      period: PERIOD_LABEL[f.period] || f.period,
      free: num(f),
      bronze: num(by[t].bronze),
      diamond: num(by[t].diamond),
    };
  });
}

module.exports = { LEVEL_META, metaOf, expireText, badgeOf, QUOTA_META, PERIOD_LABEL, planRows };
