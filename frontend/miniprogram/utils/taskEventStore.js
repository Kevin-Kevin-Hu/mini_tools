// 每日计划 · 计时事件的「存储适配层」。
//
// 任务已拆成 task_items 独立表：一行一个任务，关键字段列化，
// 其余（含 append-only events 数组）放 data jsonb。
// 状态转换走 api.dp.applyStarEvent → 数据库函数 apply_star_event，
// 在单个事务里更新该任务行 + 写 star_ledger 流水 + 改余额；
// 普通编辑/拖动走 save_task_items 按 tid 整批 upsert（同一事务）。
//
// 事件的 nonce 同时是积分幂等键（见 utils/starLedger.js），重试不会重复加扣。
// 时间由 stamp() 生成（客户端本地时钟）；将来若要服务端时间，只改这里。
const timing = require("./taskTiming");

// 时间来源：毫秒时间戳。用本地时钟，不构造 UTC 字符串（项目踩过差 8 小时的坑）。
function stamp() {
  return Date.now();
}

// 幂等键：将来切表时用于 (plan_id, tid, client_nonce) 唯一约束，弱网重试不重复加星。
function nonce() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// 读：老数据迁移 + 事件重放校准。快照与事件不一致时以事件为准。
function hydrate(planId, tasks) {
  const migrated = timing.migrateTasks(tasks, planId);
  return migrated.map((t) => (t.events && t.events.length ? timing.replay(t, t.events) : t));
}

// 写：落库字段白名单。done 是影子字段，始终与 status 同步，
// 让日期条 / 计划列表 / 打印里未改造的读取点在过渡期不炸。
function serialize(t) {
  const status = timing.normalizeStatus(t);
  return {
    kind: t.kind,
    title: t.title || "",
    detail: t.detail || "",
    subject: t.subject || "",
    category: t.category || "学习",
    reward: Number(t.reward) || 0,
    icon: t.icon || "🌟",
    duration_min: Number(t.duration_min) || 0,
    rest_after_min: Number(t.rest_after_min) || 0,
    is_preset: t.is_preset || 0,
    tid: t.tid || "",
    // ord 随每条任务一起传：数据库 save_task_items 改成纯 upsert 后不再靠
    // 数组顺序定序，单条保存也能写回正确位置（ordinality 只作旧客户端兜底）。
    ord: Number(t.ord) || 0,
    status,
    started_at: t.started_at || null,
    finished_at: t.finished_at || null,
    last_finished_at: t.last_finished_at || null,
    timing_source: t.timing_source || "",
    // 目标关联：目标系统的进度靠它汇总。**必须在这个白名单里**——
    // serialize 是白名单序列化，漏了它每次保存都会把 goal_id 刷掉。
    goal_id: t.goal_id || null,
    events: Array.isArray(t.events) ? t.events : [],
    done: status === timing.STATUS.DONE ? 1 : 0,
  };
}

// 写事件的钩子。当前事件随 tasks 一起落库，这里无需额外 IO；
// 保留调用点，将来切到独立事件表时只改这里 + hydrate/stamp。
function persist(_page, _event) {
  return undefined;
}

module.exports = { stamp, nonce, hydrate, serialize, persist };
