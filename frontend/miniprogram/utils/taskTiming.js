// 每日计划 · 任务计时纯逻辑（三态状态机 + append-only 事件 + 老数据迁移）。
// 不依赖 wx / 页面 / 存储，可在 Node 直接单测。事件的「存哪里」由 taskEventStore.js 决定。
//
// 状态机（用户拍板：已完成是终态，不支持重新开始第二轮）：
//   待开始 --开始--> 进行中 --完成--> 已完成
//   待开始 ----------直接完成------> 已完成（未计时完成，不编造开始时间）
//   进行中 --撤销开始--> 待开始     已完成 --撤销完成--> 进行中 / 待开始
//   撤销完成后再次完成：沿用原完成时间（last_finished_at），不产生新一轮计时。
// 每次转换都追加一条事件，撤销不删历史；事件序列可重放校准状态。

const dt = require("./datetime");

const STATUS = { PENDING: "pending", RUNNING: "running", DONE: "done" };
const ACTION = {
  START: "start",
  FINISH: "finish",
  UNDO_START: "undo_start",
  UNDO_FINISH: "undo_finish",
  MANUAL: "manual",
};
const STALE_MS = 12 * 60 * 60 * 1000; // 进行中超过 12 小时 → 疑似忘点完成

function pad2(n) {
  return String(n).padStart(2, "0");
}

// 稳定任务 id：现在任务只靠数组下标识别，拖动/删除后下标会变，
// 计时记录必须挂在 tid 上才不会错位。
function newTid() {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

// 新任务/复制出来的任务的计时字段（一轮都没跑过）
function freshFields() {
  return {
    status: STATUS.PENDING,
    started_at: null,
    finished_at: null,
    last_finished_at: null,
    timing_source: "",
    events: [],
  };
}

// 兼容老数据：没有 status 就按 done 影子字段推断
function normalizeStatus(task) {
  const s = task && task.status;
  if (s === STATUS.PENDING || s === STATUS.RUNNING || s === STATUS.DONE) return s;
  return task && task.done ? STATUS.DONE : STATUS.PENDING;
}

// 迁移单个老任务。tid 确定性生成（planId:index），保证同一份老计划多次加载结果一致；
// done 影子字段继续同步写，让日期条/计划列表/打印里未改造的读取点在过渡期不炸。
function migrateTask(t, planId, index) {
  if (!t || typeof t !== "object") return null;
  const status = normalizeStatus(t);
  return {
    ...t,
    tid: t.tid || `${planId || "p"}:${index}`,
    status,
    started_at: t.started_at || null,
    finished_at: t.finished_at || null,
    last_finished_at: t.last_finished_at || null,
    timing_source: t.timing_source || (status === STATUS.DONE ? "legacy" : ""),
    events: Array.isArray(t.events) ? t.events : [],
    done: status === STATUS.DONE ? 1 : 0,
  };
}

function migrateTasks(tasks, planId) {
  return (tasks || []).map((t, i) => migrateTask(t, planId, i)).filter((t) => t !== null);
}

// 星星只在「进入 / 离开已完成」时结算。reward=0 显式返回 0，避免 -0。
function rewardDelta(oldStatus, newStatus, reward) {
  const r = Math.max(0, Number(reward) || 0);
  if (r === 0) return 0;
  const was = oldStatus === STATUS.DONE ? 1 : 0;
  const now = newStatus === STATUS.DONE ? 1 : 0;
  return (now - was) * r;
}

// 追加一条 append-only 事件（撤销也追加，绝不删历史）
function withEvent(next, type, at, nonce, patch) {
  const ev = { type, at, nonce: nonce || "" };
  if (patch) ev.patch = patch;
  return { ...next, events: [...(next.events || []), ev] };
}

// 状态转换内核：只算状态，不追加事件（事件重放走它，避免把历史事件再写一遍）。
// 返回 { ok, task, starDelta } 或 { ok:false, reason }。
// at 是毫秒时间戳（由调用方/存储适配层提供，纯逻辑不自己取时钟，方便单测）。
function transitCore(task, action, at, patch) {
  if (!task || typeof task !== "object") return { ok: false, reason: "no-task" };
  const cur = normalizeStatus(task);
  const stamp = Number(at) || 0;
  const base = {
    ...task,
    status: cur,
    started_at: task.started_at || null,
    finished_at: task.finished_at || null,
    last_finished_at: task.last_finished_at || null,
    timing_source: task.timing_source || "",
    events: Array.isArray(task.events) ? task.events.slice() : [],
    done: cur === STATUS.DONE ? 1 : 0,
  };
  let next;

  if (action === ACTION.START) {
    if (cur !== STATUS.PENDING) return { ok: false, reason: "not-pending" };
    next = {
      ...base,
      status: STATUS.RUNNING,
      started_at: stamp,
      finished_at: null,
      last_finished_at: null,
      timing_source: "auto",
      done: 0,
    };
  } else if (action === ACTION.FINISH) {
    if (cur === STATUS.DONE) return { ok: false, reason: "already-done" };
    // 撤销完成后再完成，沿用原完成时间：一个任务只有一轮计时
    const finishAt = base.last_finished_at || stamp;
    next = {
      ...base,
      status: STATUS.DONE,
      finished_at: finishAt,
      timing_source: base.started_at ? "auto" : "untimed",
      done: 1,
    };
  } else if (action === ACTION.UNDO_START) {
    if (cur !== STATUS.RUNNING) return { ok: false, reason: "not-running" };
    next = {
      ...base,
      status: STATUS.PENDING,
      started_at: null,
      finished_at: null,
      last_finished_at: null,
      timing_source: "",
      done: 0,
    };
  } else if (action === ACTION.UNDO_FINISH) {
    if (cur !== STATUS.DONE) return { ok: false, reason: "not-done" };
    next = {
      ...base,
      // 原本就是「未计时完成」的，撤销后回到待开始（没有可继续的计时）
      status: base.started_at ? STATUS.RUNNING : STATUS.PENDING,
      last_finished_at: base.finished_at || base.last_finished_at || null,
      finished_at: null,
      done: 0,
    };
  } else if (action === ACTION.MANUAL) {
    // 补录：手工修正开始/完成时间，标注来源，不新增轮次
    const s = patch && patch.started_at !== undefined ? patch.started_at : base.started_at;
    const f = patch && patch.finished_at !== undefined ? patch.finished_at : base.finished_at;
    next = {
      ...base,
      started_at: s || null,
      finished_at: f || null,
      status: f ? STATUS.DONE : s ? STATUS.RUNNING : STATUS.PENDING,
      timing_source: "manual",
      done: f ? 1 : 0,
    };
  } else {
    return { ok: false, reason: "bad-action" };
  }

  return { ok: true, task: next, starDelta: rewardDelta(cur, next.status, task.reward) };
}

// 对外状态转换：先算状态，再追加一条 append-only 事件（撤销也不删历史）。
function transit(task, action, at, nonce, patch) {
  const r = transitCore(task, action, at, patch);
  if (!r.ok) return r;
  return { ...r, task: withEvent(r.task, action, Number(at) || 0, nonce, patch) };
}

// 事件序列重放（P1 切到独立事件表后用得上）。非法事件跳过，不阻断。
// 重放只重建状态，不改事件数组：最终 events 原样保留，快照与事件表永远一致。
function replay(task, events) {
  // 从「一轮都没跑过」的干净状态起算，不能沿用快照里的 status，
  // 否则快照本身过期时（比如保存中断）重放会被旧状态带偏。
  const clean = { ...migrateTask(task || {}, "replay", 0), ...freshFields() };
  let cur = clean;
  (events || []).forEach((ev) => {
    if (!ev || !ev.type) return;
    const r = transitCore(cur, ev.type, ev.at, ev.patch);
    if (r.ok) cur = r.task;
  });
  // 事件源就是传进来的序列（快照里的 events 可能为空，比如 P1 改成从独立表拉取后）
  return { ...cur, events: (events || []).slice() };
}

// 实际用时分钟数；没点过开始返回 null（未计时），进行中以 now 为终点。
function elapsedMinutes(task, now) {
  if (!task || !task.started_at) return null;
  const end = task.finished_at || Number(now) || 0;
  if (!end || end <= task.started_at) return 0;
  return Math.max(0, Math.round((end - task.started_at) / 60000));
}

function fmtClock(at) {
  if (!at) return "--:--";
  const d = new Date(Number(at));
  if (Number.isNaN(d.getTime())) return "--:--";
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// 跨天调整后要带月日：同一天仍只显示 HH:MM（老习惯不变）。
function fmtStamp(at, planDate) {
  return dt.fmtStamp(at, planDate);
}

// 预计时长文案：不足 1 小时显示分钟，超过显示「N 小时 M 分钟」。
function fmtMinutes(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h && r) return `${h} 小时 ${r} 分钟`;
  if (h) return `${h} 小时`;
  return `${r} 分钟`;
}

// 实际耗时文案（用户拍板）：统一「xx时xx分」，分钟补零，如 0时07分 / 1时05分。
function fmtHm(min) {
  const m = Math.max(0, Math.round(Number(min) || 0));
  return `${Math.floor(m / 60)}时${pad2(m % 60)}分`;
}

function isStale(task, now) {
  return (
    normalizeStatus(task) === STATUS.RUNNING &&
    !!task.started_at &&
    Number(now) - task.started_at > STALE_MS
  );
}

// 任务卡片的展示文案（WXML 不方便写比较表达式，统一预算好）。
// 时间展示口径（用户拍板）：
//   待开始 → 只有预计时长；
//   开始后 → 单独一行「HH:MM 开始」，时长按「xx时xx分」；
//   完成后 → 「HH:MM 开始 · HH:MM 结束」+「耗时 xx时xx分」，三个信息都要有。
// 未计时完成不编造开始时刻。timeLineText 是时间行，空串表示 WXML 不渲染这一行。
function cardOf(task, now, planDate) {
  const s = normalizeStatus(task);
  const est = Math.max(0, Number(task && task.duration_min) || 0);
  const stale = isStale(task, now);
  if (s === STATUS.DONE) {
    const m = elapsedMinutes(task, now);
    const hasStart = !!task.started_at;
    const hasFinish = !!task.finished_at;
    const range =
      hasStart && hasFinish
        ? `${fmtStamp(task.started_at, planDate)}–${fmtStamp(task.finished_at, planDate)}`
        : "";
    return {
      status: s,
      statusLabel: "已完成",
      detailText: m === null ? "未计时完成" : `耗时 ${fmtHm(m)}`,
      timeLineText:
        hasStart && hasFinish
          ? `${fmtStamp(task.started_at, planDate)} 开始 · ${fmtStamp(task.finished_at, planDate)} 结束`
          : hasFinish
            ? `${fmtStamp(task.finished_at, planDate)} 结束 · 未计时完成`
            : "未计时完成",
      startText: hasStart ? `${fmtStamp(task.started_at, planDate)} 开始` : "",
      finishText: hasFinish ? `${fmtStamp(task.finished_at, planDate)} 结束` : "",
      rangeText: range,
      actLabel: "✓",
      actCls: "done",
      isDone: true,
      isRunning: false,
      stale: false,
    };
  }
  if (s === STATUS.RUNNING) {
    const m = elapsedMinutes(task, now);
    const startText = `${fmtStamp(task.started_at, planDate)} 开始`;
    return {
      status: s,
      statusLabel: "进行中",
      detailText: stale ? "疑似未结束 · 去补录" : `已用 ${fmtHm(m || 0)}`,
      timeLineText: startText,
      startText,
      finishText: "",
      rangeText: "",
      actLabel: "完成",
      actCls: "finish",
      isDone: false,
      isRunning: true,
      stale,
    };
  }
  return {
    status: s,
    statusLabel: "待开始",
    detailText: `预计 ${fmtMinutes(est)}`,
    timeLineText: "",
    startText: "",
    finishText: "",
    rangeText: "",
    actLabel: "开始",
    actCls: "start",
    isDone: false,
    isRunning: false,
    stale: false,
  };
}

// 全局统计：完成数 / 实际用时合计（仅「任务」计入，休息用餐不计）
function statusCount(tasks) {
  const all = tasks || [];
  return {
    total: all.length,
    done: all.filter((t) => normalizeStatus(t) === STATUS.DONE).length,
    running: all.filter((t) => normalizeStatus(t) === STATUS.RUNNING).length,
  };
}

function totalActualMinutes(tasks, now) {
  return (tasks || []).reduce(
    (n, t) => n + (t && t.kind === "task" ? elapsedMinutes(t, now) || 0 : 0),
    0
  );
}

module.exports = {
  STATUS,
  ACTION,
  STALE_MS,
  newTid,
  freshFields,
  normalizeStatus,
  migrateTask,
  migrateTasks,
  rewardDelta,
  transit,
  replay,
  elapsedMinutes,
  fmtClock,
  fmtStamp,
  fmtMinutes,
  fmtHm,
  isStale,
  cardOf,
  statusCount,
  totalActualMinutes,
};
