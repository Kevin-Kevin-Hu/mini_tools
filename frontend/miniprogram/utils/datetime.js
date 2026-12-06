// 日期时间纯函数：时间戳 ↔ 可输入文本、跨天展示、按天平移。
// 无 wx / 页面依赖，Node 可直接单测；所有日期都按本地时区解释（与微信小程序一致）。

function pad2(n) {
  return String(n).padStart(2, "0");
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 严格 YYYY-MM-DD，且必须是真实存在的日期（拦住 2 月 30 日这种脏输入）
function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d, 12, 0, 0, 0);
  if (
    dt.getFullYear() !== y ||
    dt.getMonth() !== mo - 1 ||
    dt.getDate() !== d
  ) {
    return null;
  }
  return { y, mo, d };
}

function parseClock(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return null;
  return { h, mi };
}

function dateOf(at) {
  if (!at) return "";
  const d = new Date(Number(at));
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function clockOf(at) {
  if (!at) return "--:--";
  const d = new Date(Number(at));
  if (Number.isNaN(d.getTime())) return "--:--";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// "YYYY-MM-DD HH:MM" → 时间戳；纯 "HH:MM" 时用 fallbackDate（缺省今天）
function toStamp(dateStr, clockStr) {
  const p = parseDate(dateStr);
  const c = parseClock(clockStr);
  if (!p || !c) return 0;
  return new Date(p.y, p.mo - 1, p.d, c.h, c.mi, 0, 0).getTime();
}

// 兼容组件 value：完整日期时间 或 纯 HH:MM。返回 { date, time, stamp }
function parseValue(value, fallbackDate) {
  const raw = String(value || "").trim();
  const parts = raw.split(/\s+/);
  const time = parts.length > 1 ? parts[1] : parts[0];
  const date = parts.length > 1 ? parts[0] : fallbackDate || todayStr();
  return { date, time, stamp: toStamp(date, time) };
}

function shiftDate(dateStr, delta) {
  const p = parseDate(dateStr);
  if (!p) return "";
  const d = new Date(p.y, p.mo - 1, p.d + (Number(delta) || 0), 12, 0, 0, 0);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

// 与任务所属日期同日 → 只显示时刻；跨天 → 带月日，避免 21:30 被误读成当天晚上
function fmtStamp(at, planDate) {
  if (!at) return "--:--";
  const d = new Date(Number(at));
  if (Number.isNaN(d.getTime())) return "--:--";
  const day = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (!planDate || day === planDate) return clock;
  const p = parseDate(day);
  return p ? `${pad2(p.mo)}-${pad2(p.d)} ${clock}` : clock;
}

module.exports = {
  pad2,
  todayStr,
  parseDate,
  parseClock,
  dateOf,
  clockOf,
  toStamp,
  parseValue,
  shiftDate,
  fmtStamp,
};
