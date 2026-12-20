// 每日计划 · 计时闭环（页面层）：三态动作、事件落库、星星结算、卡片文案、计时中刷新。
// 纯状态机在 utils/taskTiming.js，事件存储位置在 utils/taskEventStore.js。
const timing = require("../../utils/taskTiming");
const store = require("../../utils/taskEventStore");
const logic = require("../../utils/dailyPlanLogic");
const header = require("./dpHeader");
const ledger = require("../../utils/starLedger");
const dt = require("../../utils/datetime");

const CAT_CLASS = { 学习: "cat-study", 兴趣: "cat-hobby", 生活: "cat-life" };
const TICK_MS = 30000; // 进行中每 30 秒刷新一次已用时长，不做秒级重绘

// 生成任务列表视图：不再算自动排程，只把计时状态翻成 WXML 能直接绑定的字段。
// goalTitles 是 goal_id → 目标名 的映射：任务卡上显示「🎯 应用题突破」，
// 让孩子知道这条任务在推进哪个目标（这是目标系统唯一被日常感知到的出口）。
function decorate(tasks, now, goalTitles, subjectFilters, planDate) {
  const titles = goalTitles || {};
  const filters = logic.normalizeSubjectFilters(subjectFilters);
  const view = tasks.map((t, i) => {
    const card = timing.cardOf(t, now, planDate);
    return {
      ...t,
      ...card,
      // 用 hidden 而不是过滤数组：data-i 必须与 this.data.tasks 的下标一一对应，
      // 否则卡片上的编辑/删除/拖动会把操作打到别的任务上。
      hiddenBySubject: !logic.matchesSubjectFilters(t, filters),
      kindLabel: logic.KIND_LABEL[t.kind] || "任务",
      durMin: Math.max(0, Number(t.duration_min) || 0),
      catCls: CAT_CLASS[t.category] || "cat-study",
      icon: t.icon || "🌟",
      iconBg: logic.avatarOf(t.icon).bg,
      isFirst: i === 0,
      isLastOne: i === tasks.length - 1,
      reward: Math.max(0, Number(t.reward) || 0),
      goalId: t.goal_id || "",
      goalLabel: (t.goal_id && titles[t.goal_id]) || "",
    };
  });
  return view;
}

// 统计卡：预计时长 / 实际用时 两个口径，转成数组（WXML 不支持中文键路径）
// 科目列由 logic.SUBJECTS 动态生成（加科目不用改这里）；
// 「未分类」= 没选科目 / 脏数据的任务，有量才显示。
function statsOf(tasks, now) {
  const est = logic.subjectMinutes(tasks);
  const act = logic.subjectActualMinutes(tasks, now);
  const rows = logic.SUBJECTS.map((k) => ({
    key: k,
    label: k,
    est: est[k] || 0,
    actual: act[k] || 0,
  }));
  if ((est["未分类"] || 0) > 0 || (act["未分类"] || 0) > 0) {
    rows.push({
      key: "未分类",
      label: "未分类",
      est: est["未分类"] || 0,
      actual: act["未分类"] || 0,
    });
  }
  return {
    subjectStatsList: rows,
    actualTotal: timing.totalActualMinutes(tasks, now),
  };
}

// 刷新整页视图（原来叫 resched，现在不再自动排程，保留别名减少调用点改动）
function refresh(page) {
  const now = store.stamp();
  const tasks = page.data.tasks || [];
  const filters = logic.normalizeSubjectFilters(page.data.subjectFilters);
  const view = decorate(
    tasks,
    now,
    page._goalTitles,
    filters,
    (page.data.plan || {}).plan_date
  );
  const stats = statsOf(tasks, now);
  const visible = view.filter((v) => !v.hiddenBySubject).length;
  // 日期条 ✓ 要读当天的任务：把当前快照同步进缓存，否则勾完不即时更新
  const plan = page.data.plan || {};
  if (page._plansByDate && plan.plan_date && page._plansByDate[plan.plan_date]) {
    page._plansByDate[plan.plan_date].tasks = tasks;
  }
  page.setData({
    view,
    now,
    ...stats,
    subjectFilters: filters,
    subjectFilterChips: logic.subjectFilterOptions(tasks, filters),
    filterEmpty: tasks.length > 0 && visible === 0,
  });
  // 任务状态/数量一变，日期条上的 ✓ 与打点要跟着变（拖动、增删、保存都走这里）
  header.renderWeek(page);
}

// 一次状态转换：本地乐观更新 → 单次 RPC 原子事务（任务行 + 积分流水 + 余额）。
// 状态已由 apply_star_event 在同一事务写进 task_items，这里不要再整批写回，
// 否则可能用旧快照把新状态盖回去。
function apply(page, index, action, patch) {
  if (!(index >= 0 && index < page.data.tasks.length)) return false;
  const t = page.data.tasks[index];
  const at = store.stamp();
  const r = timing.transit(t, action, at, store.nonce(), patch);
  if (!r.ok) return false;
  const ev = r.task.events[r.task.events.length - 1];
  if (r.starDelta) page.applyStarDelta(r.starDelta); // 仅本地乐观显示
  // 状态真变：服务端会挪位，前端不写本地任务、不 refresh，等成功重拉一次成型
  // （旧位置一次、新位置一次会闪出两条同名任务）。
  // 补录/manual 状态不变也不重拉，本地写一次才能看到新时刻。
  const needReload = t.status !== r.task.status;
  if (!needReload) {
    page.setData({
      tasks: page.data.tasks.map((x, i) => (i === index ? r.task : x)),
    });
    refresh(page);
  }
  // eventId 取事件自带 nonce：重试复用同一 payload，数据库侧按主键幂等
  page.applyStarEvent({
    eventId: ledger.eventIdOf(t.tid, ev),
    childId: page.data.userId,
    planId: page.data.planId, // 延后改造后 planId 即日期串，applyStarEvent 用它作 p_plan_date
    tid: t.tid,
    task: r.task,
    delta: r.starDelta || 0,
    kind: ledger.kindOf(action, r.starDelta),
    ref: { action, tid: t.tid, nonce: ev.nonce, at },
  }, needReload);
  return true;
}

// 卡片右侧主按钮：待开始→开始，进行中→完成，已完成→打开浮层看记录/撤销
function onCardBtn(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  const t = page.data.tasks[i];
  if (!t) return;
  const s = timing.normalizeStatus(t);
  if (s === timing.STATUS.PENDING) {
    apply(page, i, timing.ACTION.START);
  } else if (s === timing.STATUS.RUNNING) {
    apply(page, i, timing.ACTION.FINISH);
  } else {
    page.openSheet(i);
  }
}

function startTimers(page) {
  stopTimers(page);
  page._tickTimer = setInterval(() => {
    if (!page.data.tasks || !page.data.tasks.length) return;
    const hasRunning = page.data.tasks.some(
      (t) => timing.normalizeStatus(t) === timing.STATUS.RUNNING
    );
    if (hasRunning) refresh(page);
  }, TICK_MS);
}

function stopTimers(page) {
  if (page._tickTimer) clearInterval(page._tickTimer);
  page._tickTimer = null;
}

// 修改开始 / 完成时间：已完成的任务也能随时改（用户 2026-11-14 要求）。
// 用专门的时间组件输入日期 + 时分，不再手输 HH:MM、也不再强行按计划当天拼时间。
// 跨天只改实际时间戳，任务仍留在原来那天的计划里；改完由 apply() 走原子事务，
// 事件 append-only 追加一条 manual，耗时从新时刻自动重算，不删历史。
function manual(page, index, field) {
  const t = page.data.tasks[index];
  if (!t) return;
  const isStart = field === "started_at";
  const at = t[field] || store.stamp();
  const baseDate = String((page.data.plan || {}).plan_date || logic.todayStr());
  page.setData({
    timePickerVisible: true,
    timePickerIndex: index,
    timePickerField: field,
    timePickerTitle: `设置${isStart ? "开始" : "完成"}时间`,
    timePickerBaseDate: baseDate,
    timePickerValue: `${dt.dateOf(at) || baseDate} ${dt.clockOf(at)}`,
  });
}

function onTimeCancel(page) {
  page.setData({ timePickerVisible: false });
}

// 组件只回传拼好的时间戳；先后校验与原子写入仍留在页面层，
// 校验失败不关闭面板，让用户直接重选。
function onTimePicked(page, e) {
  const d = e.detail || {};
  const index = page.data.timePickerIndex;
  const field = page.data.timePickerField;
  const at = Number(d.stamp);
  if (!(index >= 0 && index < (page.data.tasks || []).length) || !at) return;
  const t = page.data.tasks[index];
  const isStart = field === "started_at";
  if (!isStart && field !== "finished_at") return;
  if (!isStart && t.started_at && at < t.started_at) {
    wx.showToast({ title: "完成时间不能早于开始", icon: "none" });
    return;
  }
  if (isStart && t.finished_at && at > t.finished_at) {
    wx.showToast({ title: "开始时间不能晚于完成", icon: "none" });
    return;
  }
  if (!apply(page, index, timing.ACTION.MANUAL, { [field]: at })) return;
  onTimeCancel(page);
  page.syncSheet();
  wx.showToast({ title: `已修改${isStart ? "开始" : "完成"}时间`, icon: "success" });
}

module.exports = {
  decorate,
  statsOf,
  refresh,
  apply,
  onCardBtn,
  startTimers,
  stopTimers,
  manual,
  onTimePicked,
  onTimeCancel,
  TICK_MS,
};
