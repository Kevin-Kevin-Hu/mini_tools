// 目标批量排期：按「每周哪几天」从目标开始日起排同名任务，
// 排满计划的次数或到截止日为止。纯计算，无 wx / 无云依赖，方便单测；
// 实际落库在 pages/goal-detail/gdTasks.js 的 submitBatch。
const MAX_SPAN_DAYS = 366; // 跨度超 1 年就停，防止手滑生成几百个任务

// 顺序按中文习惯周一→周日；value 与 Date#getDay() 对齐（0 = 周日）
const WEEKDAYS = [
  { value: 1, label: "一" },
  { value: 2, label: "二" },
  { value: 3, label: "三" },
  { value: 4, label: "四" },
  { value: 5, label: "五" },
  { value: 6, label: "六" },
  { value: 0, label: "日" },
];

// 不用 new Date("YYYY-MM-DD")：部分 iOS 版本解析不稳定，且会按 UTC 处理导致差一天
function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ""));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  // 防止 2026-02-30 被 JS 自动进位成 3 月 2 日
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return dt;
}

function fmtDate(dt) {
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function normCount(v) {
  const n = Math.round(Number(v) || 0);
  return n > 0 ? n : 0;
}

// 渲染用星期 chips：on 标记当前选中
function weekOptions(selected) {
  const arr = (selected || []).map(Number);
  return WEEKDAYS.map((o) => ({ value: o.value, label: o.label, on: arr.indexOf(o.value) >= 0 }));
}

// 多选切换：按周一→周日排序，预览文案才稳定
function toggleWeek(selected, value) {
  const v = Number(value);
  if (!Number.isInteger(v) || v < 0 || v > 6) return (selected || []).slice();
  const arr = (selected || []).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 6);
  const i = arr.indexOf(v);
  if (i >= 0) arr.splice(i, 1);
  else arr.push(v);
  return WEEKDAYS.map((o) => o.value).filter((w) => arr.indexOf(w) >= 0);
}

function weekLabel(selected) {
  const arr = (selected || []).map(Number);
  return WEEKDAYS.filter((o) => arr.indexOf(o.value) >= 0)
    .map((o) => o.label)
    .join("、");
}

// 算出要排哪些日期。truncated 表示因为截止日或 1 年保护而没排满。
function planDates(input) {
  const o = input || {};
  const start = parseDate(o.startDate);
  const due = parseDate(o.dueDate);
  const weeks = (o.weekdays || [])
    .map(Number)
    .filter((w) => Number.isInteger(w) && w >= 0 && w <= 6);
  const count = normCount(o.count);
  const r = {
    dates: [],
    planned: 0,
    truncated: false,
    startAfterDue: false,
    tooLong: false,
    spanDays: 0,
  };
  if (!start || !weeks.length || !count) return r;
  if (due && due.getTime() < start.getTime()) {
    r.startAfterDue = true;
    return r;
  }
  const startT = start.getTime();
  const dueT = due ? due.getTime() : null;
  const cur = new Date(startT);
  let guard = 0;
  while (r.dates.length < count && guard < 1200) {
    guard += 1;
    const t = cur.getTime();
    if (dueT !== null && t > dueT) {
      r.truncated = true;
      break;
    }
    // 用 round 抵消夏令时/毫秒误差（中国无夏令时，但测试环境时区可能不同）
    const span = Math.round((t - startT) / 86400000);
    if (span > MAX_SPAN_DAYS) {
      r.tooLong = true;
      r.truncated = true;
      break;
    }
    if (weeks.indexOf(cur.getDay()) >= 0) r.dates.push(fmtDate(cur));
    cur.setDate(cur.getDate() + 1);
  }
  r.planned = r.dates.length;
  if (r.planned) {
    const last = parseDate(r.dates[r.planned - 1]);
    r.spanDays = Math.round((last.getTime() - startT) / 86400000);
  }
  return r;
}

// 面板上的实时预览文案
function preview(input) {
  const o = input || {};
  const count = normCount(o.count);
  const weeks = (o.weekdays || [])
    .map(Number)
    .filter((w) => Number.isInteger(w) && w >= 0 && w <= 6);
  if (!count) return "先给目标设置「计划做多少次」";
  if (!weeks.length) return "先选每周哪几天做";
  const r = planDates(o);
  if (r.startAfterDue) return "开始日晚于截止日，先检查一下目标日期";
  const title = String(o.title || "").trim();
  const head = title ? `「${title}」` : "";
  let s = `${head}从 ${o.startDate} 起，每周${weekLabel(weeks)}`;
  if (o.dueDate) s += `，到 ${o.dueDate}`;
  s += ` 共可排 ${r.planned} 次（计划 ${count} 次）`;
  if (r.tooLong && r.planned) s += `；跨度超过 1 年，先排到 ${r.dates[r.planned - 1]}`;
  return s;
}

module.exports = {
  WEEKDAYS,
  MAX_SPAN_DAYS,
  parseDate,
  fmtDate,
  normCount,
  weekOptions,
  toggleWeek,
  weekLabel,
  planDates,
  preview,
};
