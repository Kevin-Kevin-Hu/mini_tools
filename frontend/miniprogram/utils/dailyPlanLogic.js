// ============================================================
// daily_plan 核心纯逻辑 —— 小程序主线自用（网页端已停止维护，无需两边同步）
// 任务计时（三态状态机 / 事件 / 老数据迁移）见 utils/taskTiming.js。
// ============================================================
const timing = require("./taskTiming");

const KIND_LABEL = { task: "任务", break: "休息", meal: "用餐" };

// 科目标签：语文 / 数学 / 英语 / 运动。
// **科目是选填项**：不选就存空串 ""，统计时归入「未分类」，不污染任何一科。
// 仅对 kind=task 的学习任务有意义；休息/用餐不计入科目统计。
const SUBJECTS = ["语文", "数学", "英语", "运动"];

// 未选科目时的取值（空串）。用空串而不是 null/undefined，
// 便于 WXML 直接比较、JSON 序列化也稳定。
const NO_SUBJECT = "";

// 任务分类：学习 / 兴趣 / 生活。只是个标签（区别于 SUBJECTS 管时长统计），
// 用于给孩子区分任务性质，如「兴趣」的画画、乐高。与 subject 并存、语义不同。
const CATEGORIES = ["学习", "兴趣", "生活"];

// 完成任务奖励的默认星星数（2026-11-14 用户拍板：由 4 改为 1）
// 只影响新建任务 / 无 reward 字段的常用任务；已有任务与老数据保持不变。
const DEFAULT_REWARD = 1;

// 任务「可爱图片」：用 emoji 充当 avatar，无需打包图片资源，天然适配小程序/打印。
// 每个头像自带专属粉彩底色，凑成一套 20 个可爱 avatar，编辑页可替换。
const AVATARS = [
  { icon: "📖", bg: "#eaf1ff" },
  { icon: "✏️", bg: "#fdf3e2" },
  { icon: "🔢", bg: "#e8f4fd" },
  { icon: "🔤", bg: "#f3ecfe" },
  { icon: "📚", bg: "#e9f7f2" },
  { icon: "🎨", bg: "#fdeaf2" },
  { icon: "🎹", bg: "#efe9fe" },
  { icon: "🎵", bg: "#e3f2fd" },
  { icon: "⚽", bg: "#eafaf1" },
  { icon: "🏀", bg: "#fdf0e2" },
  { icon: "🏊", bg: "#e5f6fc" },
  { icon: "🧩", bg: "#fff7e0" },
  { icon: "🔬", bg: "#e6f7ef" },
  { icon: "🌟", bg: "#fff4d6" },
  { icon: "🌈", bg: "#fdeaf6" },
  { icon: "🐱", bg: "#fff3d9" },
  { icon: "🐰", bg: "#fce8f0" },
  { icon: "🦊", bg: "#fdeade" },
  { icon: "🐼", bg: "#eef1f6" },
  { icon: "🚀", bg: "#e8ecfe" },
];

// 由 icon 找完整 avatar（icon+bg）；不在预置列表的老数据/脏数据回退 🌟。
function avatarOf(icon) {
  return AVATARS.filter((a) => a.icon === icon)[0] || { icon: "🌟", bg: "#fff4d6" };
}

// 自定义任务图标：按码点截断（emoji 代理对不能被劈开），去换行/制表，限 1~4 个码点。
function normalizeCustomIcon(raw) {
  const s = String(raw || "").replace(/[\r\n\t]/g, "").trim();
  return Array.from(s).slice(0, 4).join("");
}

// 头像选择面板的数据：预置头像 + 当前选中标记（WXML 不方便写比较表达式，统一预算好）
function avatarOptions(icon) {
  const cur = icon || "🌟";
  return AVATARS.map((a) => ({ ic: a.icon, bg: a.bg, on: a.icon === cur }));
}

// 孩子头像：只取「脸」类 emoji（和任务图标那些物什区分开），头像页可替换。
// 存在 child_users.meta.avatar 里，无需新字段/迁移。
const CHILD_AVATARS = [
  "👧",
  "👦",
  "🧒",
  "👶",
  "🐱",
  "🐰",
  "🐻",
  "🦊",
  "🐼",
  "🐨",
  "🐯",
  "🦁",
  "🐸",
  "🐵",
  "🦄",
  "🐧",
];

// 没设过头像时，按名字稳定地挑一个（同名永远同一个，不会每次刷新都变）
function childAvatarOf(name) {
  const s = String(name || "");
  if (!s) return CHILD_AVATARS[0];
  let sum = 0;
  for (const ch of s) sum += ch.codePointAt(0);
  return CHILD_AVATARS[sum % CHILD_AVATARS.length];
}

// 按科目挑一个默认图标；非语数英运/缺省回退 🌟
function defaultIconFor(subject) {
  return { 语文: "📖", 数学: "🔢", 英语: "🔤", 运动: "⚽" }[subject] || "🌟";
}

// 科目选择 chips：只有 4 个科目，**没有「不设」按钮**。
// 取消就是再点一次已选中的科目（把 subject 清成空串），统计时归「未分类」。
// 返回 {v, label, on}，选中态在 JS 里算好，WXML 不用写比较表达式。
function subjectChips(cur) {
  const c = cur || NO_SUBJECT;
  return SUBJECTS.map((s) => ({ v: s, label: s, on: s === c }));
}

// 点已选科目 = 取消选中（空串）；点别的科目 = 换选；非法值忽略。
function toggleSubject(cur, s) {
  if (SUBJECTS.indexOf(s) < 0) return cur || NO_SUBJECT;
  return (cur || NO_SUBJECT) === s ? NO_SUBJECT : s;
}

// 任务列表上方的科目切换按钮：4 个科目 + 未分类，单选开关。
// 没有「全部」按钮：**一个都不选 = 不过滤（显示全部）**；点某科选中，再点一次取消。
// 筛选值用 ASCII 常量（WXML dataset 友好），显示文案单独放在 label。
const SUBJECT_FILTER_OTHER = "other";

function validSubjectFilter(v) {
  return v === SUBJECT_FILTER_OTHER || SUBJECTS.indexOf(v) >= 0;
}

// 兼容单个字符串（老数据/误传）与数组；去重、丢脏值，空数组就是「显示全部」。
function normalizeSubjectFilters(v) {
  const input = Array.isArray(v) ? v : typeof v === "string" && v ? [v] : [];
  const out = [];
  input.forEach((x) => {
    if (validSubjectFilter(x) && out.indexOf(x) < 0) out.push(x);
  });
  return out;
}

// 单选开关：点新按钮自动取消上一个；点同一个按钮才取消选中（恢复全部显示）。
// 用单元素数组表示「当前选中」，空数组表示没选，WXML / refresh 的口径不变。
function toggleSubjectFilter(selected, v) {
  const cur = normalizeSubjectFilters(selected);
  if (!validSubjectFilter(v)) return cur;
  return cur.length === 1 && cur[0] === v ? [] : [v];
}

// 一条任务归属哪个筛选桶：休息/用餐和没选科目（含脏数据）都进「未分类」，
// 这样按科目查看时它们既不会乱入某科，也不会因为筛选而永久消失。
function subjectBucket(t) {
  return t && t.subject && SUBJECTS.indexOf(t.subject) >= 0
    ? t.subject
    : SUBJECT_FILTER_OTHER;
}

// 未选中任何科目时全部显示；选中后只显示该科目的任务。
function matchesSubjectFilters(t, filters) {
  const list = normalizeSubjectFilters(filters);
  return list.length === 0 || list.indexOf(subjectBucket(t)) >= 0;
}

// 按钮上的数量随当天任务实时算；选项永远齐全，空科目也会显示（数量 0）。
function subjectFilterOptions(tasks, selected) {
  const list = Array.isArray(tasks) ? tasks : [];
  const cur = normalizeSubjectFilters(selected);
  const counts = {};
  SUBJECTS.forEach((s) => {
    counts[s] = 0;
  });
  counts[SUBJECT_FILTER_OTHER] = 0;
  list.forEach((t) => {
    counts[subjectBucket(t)] += 1;
  });
  return SUBJECTS.map((s) => ({ v: s, label: s, count: counts[s], on: cur.indexOf(s) >= 0 })).concat([
    {
      v: SUBJECT_FILTER_OTHER,
      label: "未分类",
      count: counts[SUBJECT_FILTER_OTHER],
      on: cur.indexOf(SUBJECT_FILTER_OTHER) >= 0,
    },
  ]);
}

const PRESETS = [
  { kind: "break", title: "休息", detail: "", duration_min: 20, rest_after_min: 0, is_preset: 1 },
  { kind: "meal", title: "午餐", detail: "", duration_min: 60, rest_after_min: 0, is_preset: 1 },
  { kind: "meal", title: "晚餐", detail: "", duration_min: 60, rest_after_min: 0, is_preset: 1 },
];

const DEFAULT_REST = 20;

// duration_min = 预计时长（创建时填）；实际用时由计时事件派生，不存在任务定义里。
// rest_after_min / first_start 属「隐藏保留」字段：数据仍在、UI 不再编辑/展示，随时可回退。
// 新任务默认**不选科目**（NO_SUBJECT）：科目是选填项，不能让默认科目把统计带偏。
function blankTask() {
  return {
    kind: "task",
    title: "",
    detail: "",
    subject: NO_SUBJECT,
    category: "学习",
    reward: DEFAULT_REWARD,
    icon: defaultIconFor(NO_SUBJECT),
    duration_min: 45,
    rest_after_min: DEFAULT_REST,
    is_preset: 0,
    done: 0,
    tid: timing.newTid(),
    ...timing.freshFields(),
  };
}

function fromCommon(c) {
  const subj = c.subject || NO_SUBJECT;
  return {
    kind: c.kind || "task",
    title: c.title || "",
    detail: c.detail || "",
    subject: subj,
    category: c.category || "学习",
    // 0 是合法的「不给星星」，不能让 || 把它换成默认值
    reward: c.reward === 0 ? 0 : Number(c.reward) || DEFAULT_REWARD,
    icon: c.icon || defaultIconFor(subj),
    // 模板可预关联目标；插入当天任务时带上，完成即推进目标进度。空串视为不关联。
    goal_id: c.goal_id || null,
    duration_min: c.duration_min || 30,
    rest_after_min: c.kind === "task" ? DEFAULT_REST : 0,
    is_preset: 0,
    done: 0,
    tid: timing.newTid(),
    ...timing.freshFields(),
  };
}

// 各科统计桶：科目全集 + 「未分类」（没选科目 / 非法值的任务都进这里）。
function emptySubjectSums() {
  const sums = { 未分类: 0 };
  SUBJECTS.forEach((s) => {
    sums[s] = 0;
  });
  return sums;
}

// 按科目汇总时长（分钟）。只统计 kind=task 的学习任务；
// 休息/用餐不计入科目，subject 非法/为空归入「未分类」。
// 返回结构由 SUBJECTS 动态生成（加科目不用改这里）。
function subjectMinutes(tasks) {
  const sums = emptySubjectSums();
  (tasks || []).forEach((t) => {
    if (!t || t.kind !== "task") return;
    const s = t.subject && SUBJECTS.indexOf(t.subject) >= 0 ? t.subject : "未分类";
    sums[s] += Math.max(0, Number(t.duration_min) || 0);
  });
  return sums;
}

// 按科目汇总「实际用时」（分钟，仅任务计入，未计时/脏数据按 0）。
// 与 subjectMinutes（预计时长）并列，统计卡同时展示两个口径。
function subjectActualMinutes(tasks, now) {
  const sums = emptySubjectSums();
  (tasks || []).forEach((t) => {
    if (!t || t.kind !== "task") return;
    const s = t.subject && SUBJECTS.indexOf(t.subject) >= 0 ? t.subject : "未分类";
    sums[s] += timing.elapsedMinutes(t, now) || 0;
  });
  return sums;
}

// 统计已完成任务数。优先看三态 status，兼容只有 done 影子字段的老数据。
// 日期条 ✓ / 计划列表 / 打印绿√ 都走这里，改任务模型时不必逐个改。
function doneCount(tasks) {
  return (tasks || []).filter(
    (t) => t && (timing.normalizeStatus(t) === timing.STATUS.DONE || t.done)
  ).length;
}

// 打卡结算：把任务 done 从 oldDone 翻到对面时，应加减的星星数。
// 完成（0→1）加 reward；取消（1→0）扣 reward；reward 取非负数。
// 抽成纯函数便于单测；UI 层 toggleDone / 改已完成任务的 reward 都复用它。
function rewardDeltaOnToggle(oldDone, reward) {
  const r = Math.max(0, Number(reward) || 0);
  if (r === 0) return 0; // 避免返回 -0（Object.is(-0,0) 为 false，单测会挂）
  return oldDone ? -r : r;
}

function parseTimeToMin(t) {
  if (!t) return 0;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t).trim());
  if (!m) return 0;
  return +m[1] * 60 + +m[2];
}

function minToTime(min) {
  const dayOffset = Math.floor(min / 1440);
  const mm = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(mm / 60);
  const m = mm % 60;
  return {
    text: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
    dayOffset,
  };
}

function fmtRange(startMin, endMin) {
  const s = minToTime(startMin);
  const e = minToTime(endMin);
  let txt = `${s.text} – ${e.text}`;
  if (e.dayOffset > s.dayOffset) txt += " (+1天)";
  return txt;
}

function computeSchedule(tasks, firstStart) {
  let cur = parseTimeToMin(firstStart);
  return tasks.map((t, i) => {
    const dur = Math.max(0, Number(t.duration_min) || 0);
    const start = cur;
    const end = cur + dur;
    const isLast = i === tasks.length - 1;
    const rest = isLast ? 0 : Math.max(0, Number(t.rest_after_min) || 0);
    cur = end + rest;
    return Object.assign({}, t, { startMin: start, endMin: end, _isLast: isLast });
  });
}

function fmtDuration(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h && r) return `${h} 小时 ${r} 分钟`;
  if (h) return `${h} 小时`;
  return `${r} 分钟`;
}

function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// 由 YYYY-MM-DD 求星期几，返回「周日」「周一」…；非法日期返回 ""。
// 同样走 UTC 构造 + getUTCDay，避免本地时区把星期算错（与 addDays 一致）。
// 与网页版 src/tools/dailyPlanLogic.js 的 weekdayStr 一一对应，改请两边同步。
function weekdayStr(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim());
  if (!m) return "";
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const day = Number(m[3]);
  const d = new Date(Date.UTC(y, mo, day));
  if (Number.isNaN(d.getTime())) return "";
  // 回读校验：JS 会把 2026-13-01 / 2026-02-30 这类非法日期「滚」成合法日期，
  // 这里要求毫厘不差，避免把越界值显示成一个错误的星期
  if (d.getUTCFullYear() !== y || d.getUTCMonth() !== mo || d.getUTCDate() !== day) {
    return "";
  }
  const names = ["日", "一", "二", "三", "四", "五", "六"];
  return `周${names[d.getUTCDay()]}`;
}

// 日期加减：入参/出参均为 YYYY-MM-DD，n 可为负数。
// 走 UTC 构造 + UTC 读回，避开夏令时/时区把「加一天」算错（本地时区在部分日期会少/多一小时）。
function addDays(dateStr, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim());
  let base;
  if (m) base = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  else {
    const d = new Date();
    base = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  }
  const t = new Date(base + (Number(n) || 0) * 86400000);
  const y = t.getUTCFullYear();
  const mo = String(t.getUTCMonth() + 1).padStart(2, "0");
  const day = String(t.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${day}`;
}

// 星期几的序号：周一=0 … 周日=6；非法日期返回 -1。
// 顶部「本周日期条」要靠它算这天所在周的周一。同样走 UTC，避免时区把日子挪一天。
function weekdayIndex(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || "").trim());
  if (!m) return -1;
  const y = Number(m[1]);
  const mo = Number(m[2]) - 1;
  const day = Number(m[3]);
  const d = new Date(Date.UTC(y, mo, day));
  if (Number.isNaN(d.getTime())) return -1;
  if (d.getUTCFullYear() !== y || d.getUTCMonth() !== mo || d.getUTCDate() !== day) return -1;
  const g = d.getUTCDay(); // 0=周日
  return g === 0 ? 6 : g - 1;
}

// 某天所在周的 7 天（周一 → 周日）。入参非法时回退到今天所在周，永不返回空数组。
function weekDates(dateStr) {
  const base = weekdayIndex(dateStr) >= 0 ? dateStr : todayStr();
  const monday = addDays(base, -weekdayIndex(base));
  return [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(monday, i));
}

module.exports = {
  KIND_LABEL,
  SUBJECTS,
  NO_SUBJECT,
  CATEGORIES,
  DEFAULT_REWARD,
  AVATARS,
  avatarOf,
  avatarOptions,
  normalizeCustomIcon,
  CHILD_AVATARS,
  childAvatarOf,
  defaultIconFor,
  subjectChips,
  toggleSubject,
  SUBJECT_FILTER_OTHER,
  normalizeSubjectFilters,
  toggleSubjectFilter,
  matchesSubjectFilters,
  subjectFilterOptions,
  PRESETS,
  DEFAULT_REST,
  blankTask,
  fromCommon,
  subjectMinutes,
  subjectActualMinutes,
  doneCount,
  rewardDeltaOnToggle,
  parseTimeToMin,
  minToTime,
  fmtRange,
  computeSchedule,
  fmtDuration,
  todayStr,
  weekdayStr,
  addDays,
  weekdayIndex,
  weekDates,
};
