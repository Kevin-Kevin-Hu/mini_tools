// 目标模块共用的日期与数值小工具。
// 单独成文件是为了让 goalTree（进度）和 goalRelate（关系/徽章）都能用，
// 又不互相 require（否则会形成循环依赖）。
const DAY_MS = 86400000;

// "YYYY-MM-DD" → UTC 毫秒；非法/越界（如 2026-02-30）返回 null。
// 走 UTC 构造 + 回读校验，避免本地时区把日子挪一天（与 dailyPlanLogic 一致）。
function dateMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const d = Number(m[3]);
  const t = Date.UTC(y, mo, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo || back.getUTCDate() !== d) return null;
  return t;
}

function num(v, d) {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// 日期差（b - a，天）。任一非法返回 null。
function daysBetween(a, b) {
  const x = dateMs(a);
  const y = dateMs(b);
  if (x == null || y == null) return null;
  return Math.round((y - x) / DAY_MS);
}

module.exports = { DAY_MS, dateMs, num, clamp, todayStr, daysBetween };
