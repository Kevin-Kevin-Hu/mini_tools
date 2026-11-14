// 每日计划 · 任务编辑浮层：单页里点任务卡片弹出，改完一次性写回。
// 中文输入的坑：受控 input 每次 bindinput 都 setData 会打断 IME 组字态，
// 所以输入只写 this._sheet 草稿（不 setData），保存/切走时再整体提交。
// 新建任务同样只编辑草稿（_sheetIsNew）：不碰 tasks、不落库，点「取消」或
// 直接返回都不产生任务；只有点「保存」且标题非空才真正追加进列表。
const logic = require("../../utils/dailyPlanLogic");
const timing = require("../../utils/taskTiming");
const store = require("../../utils/taskEventStore");
const taskOps = require("./dpTasks");
const tm = require("./dpTiming");
const ledger = require("../../utils/starLedger");

// 浮层里要展示的计时信息（WXML 不做比较表达式，统一预算字段）
function timingInfo(t, now) {
  const s = timing.normalizeStatus(t);
  const m = timing.elapsedMinutes(t, now);
  const card = timing.cardOf(t, now);
  return {
    statusLabel: card.statusLabel,
    statusCls: card.actCls,
    startText: t.started_at ? `${timing.fmtClock(t.started_at)} 开始` : "未记录开始时间",
    finishText: t.finished_at ? `${timing.fmtClock(t.finished_at)} 完成` : "未记录完成时间",
    actualText: m === null ? "未计时" : `实际用时 ${timing.fmtHm(m)}`,
    canUndoStart: s === timing.STATUS.RUNNING,
    canUndoFinish: s === timing.STATUS.DONE,
    canManualStart: s !== timing.STATUS.PENDING,
    canManualFinish: s === timing.STATUS.DONE,
    // 已记录过时间就是「改」，没记录过才是「补录」——已完成任务随时可改时刻
    manualStartLabel: t.started_at ? "改开始时间" : "补录开始",
    manualFinishLabel: t.finished_at ? "改完成时间" : "补录完成",
    // 忘点「开始」也能直接完成：记为「未计时完成」，之后可补录开始时间
    canFinishDirect: s === timing.STATUS.PENDING,
    isDone: s === timing.STATUS.DONE,
  };
}

// 浮层绑定用的副本，补齐 WXML 需要但任务定义里没有的展示字段
function viewOf(t) {
  const card = timing.cardOf(t, store.stamp());
  return {
    ...t,
    icon: t.icon || "🌟",
    iconBg: logic.avatarOf(t.icon).bg,
    statusCls: card.actCls,
  };
}

function openPanel(page, index) {
  if (!(index >= 0 && index < page.data.tasks.length)) return;
  const t = page.data.tasks[index];
  page._sheet = { ...t, events: (t.events || []).slice() };
  page._sheetIsNew = false;
  page._sheetInsertAt = -1;
  page.setData({
    sheetOpen: true,
    sheetIsNew: false,
    sheetIndex: index,
    sheet: viewOf(page._sheet),
    sheetTiming: timingInfo(t, store.stamp()),
    avaGridOpen: false,
    avatarOptions: logic.avatarOptions(t.icon),
  });
}

function closePanel(page) {
  page._sheet = null;
  page._sheetIsNew = false;
  page._sheetInsertAt = -1;
  page.setData({
    sheetOpen: false,
    sheetIsNew: false,
    sheetIndex: -1,
    avaGridOpen: false,
  });
}

// 浮层内发生了状态转换 / 补录后，从 tasks 重新读回，别拿旧快照覆盖。
// 新建态还没有对应 tasks 项，不能去读 sheetIndex(-1)。
function sync(page) {
  if (!page.data.sheetOpen || page._sheetIsNew) return;
  const i = page.data.sheetIndex;
  const t = page.data.tasks[i];
  if (!t) return closePanel(page);
  page._sheet = { ...t, events: (t.events || []).slice() };
  page.setData({
    sheet: viewOf(page._sheet),
    sheetTiming: timingInfo(t, store.stamp()),
  });
}

// 输入草稿：只存内存，不 setData（保住中文输入法组字态）
function input(page, field, e) {
  if (page._sheet) page._sheet[field] = e.detail.value;
}

// 非文本控件（stepper / 分段 / 头像）即时反馈：整体 setData 一次
function patch(page, key, value) {
  if (!page._sheet) return;
  page._sheet[key] = value;
  page.setData({ sheet: viewOf(page._sheet) });
}

// 保存：先校验标题，再把草稿写回 tasks（新建态此时才真正追加），一次落库。
// 返回 false 表示校验没过：浮层保持打开，绝不改 tasks、绝不落库。
function save(page) {
  const i = page.data.sheetIndex;
  const isNew = !!page._sheetIsNew;
  if (!page._sheet || (!isNew && !(i >= 0 && i < page.data.tasks.length))) {
    closePanel(page);
    return false;
  }
  const next = { ...page._sheet };
  const title = String(next.title == null ? "" : next.title).trim();
  if (!title) {
    wx.showToast({ title: "请填写任务名称", icon: "none" });
    return false;
  }
  next.title = title;
  if (isNew) {
    const arr = [...page.data.tasks];
    const at =
      Number.isInteger(page._sheetInsertAt) &&
      page._sheetInsertAt >= 0 &&
      page._sheetInsertAt <= arr.length
        ? page._sheetInsertAt
        : arr.length;
    arr.splice(at, 0, next);
    page.setData({ tasks: arr });
  } else {
    const old = page.data.tasks[i];
    // 已完成的任务改了奖励：差额走原子事务（任务行 + 积分流水 + 余额），
    // 不再只改本地 stars 然后防抖整份 meta 覆盖。
    const from = Number(old.reward) || 0;
    const to = Number(next.reward) || 0;
    if (from !== to && timing.normalizeStatus(old) === timing.STATUS.DONE) {
      const delta = to - from;
      page.applyStarDelta(delta); // 仅本地乐观显示
      page.applyStarEvent({
        eventId: ledger.adjustIdOf(old.tid, from, to, store.nonce()),
        childId: page.data.userId,
        planId: page.data.planId,
        tid: old.tid,
        task: next,
        delta,
        kind: "adjust",
        ref: { from, to, tid: old.tid },
      });
    }
    page.setData({
      tasks: page.data.tasks.map((x, k) => (k === i ? next : x)),
    });
  }
  closePanel(page);
  tm.refresh(page);
  page.scheduleSave();
  return true;
}

// 「＋ 添加任务」/「＋常用任务」：只打开一份未确认草稿，不碰 tasks、不落库。
// at 指定插入位置（浮层里的「插入」用），默认追加到末尾。
function addAndOpen(page, task, at) {
  const t = { ...task, events: (task.events || []).slice() };
  page._sheet = t;
  page._sheetIsNew = true;
  page._sheetInsertAt = typeof at === "number" ? at : -1;
  page.setData({
    sheetOpen: true,
    sheetIsNew: true,
    sheetIndex: -1,
    sheet: viewOf(t),
    sheetTiming: timingInfo(t, store.stamp()),
    avaGridOpen: false,
    avatarOptions: logic.avatarOptions(t.icon),
  });
}

// 浮层里的复制 / 删除 / 插入 / 上下移：复用 dpTasks，data-i 绑 sheetIndex。
// 新建态这些按钮在 WXML 里隐藏；这里再挡一层，防止 sheetIndex=-1 误伤别的任务。
function dup(page, e) {
  if (page._sheetIsNew) return;
  taskOps.dup(page, e);
  closePanel(page);
}
async function remove(page, e) {
  if (page._sheetIsNew) return closePanel(page); // 新建时「删除」等价于取消
  // 删除必须二次确认；取消时浮层保持打开，别把用户正在编辑的内容关掉
  const ok = await taskOps.removeWithConfirm(page, e);
  if (ok) closePanel(page);
}
// 「插入」也是新建：走同一套草稿态，取消不产生空标题任务，保存时才落到 i+1
function insertBelow(page, e) {
  if (page._sheetIsNew) return;
  const i = Number(e.currentTarget.dataset.i);
  if (!(i >= 0 && i < page.data.tasks.length)) return;
  addAndOpen(page, logic.blankTask(), i + 1);
}
function move(page, e) {
  if (page._sheetIsNew) return;
  const i = Number(e.currentTarget.dataset.i);
  const dir = Number(e.currentTarget.dataset.dir);
  const j = i + dir;
  if (!(j >= 0 && j < page.data.tasks.length)) return;
  taskOps.move(page, e);
  // 任务已经挪到 j，浮层得跟着换索引，否则会显示成邻居那条
  page.setData({ sheetIndex: j });
  sync(page);
}

// 未点开始就直接完成（忘点开始的兜底）：记为「未计时完成」
function finishDirect(page) {
  tm.apply(page, page.data.sheetIndex, timing.ACTION.FINISH);
  sync(page);
}

function onSubject(page, e) {
  const s = e.currentTarget.dataset.s;
  if (logic.SUBJECTS.indexOf(s) >= 0) patch(page, "subject", s);
}
function onCategory(page, e) {
  const c = e.currentTarget.dataset.c;
  if (logic.CATEGORIES.indexOf(c) >= 0) patch(page, "category", c);
}
function onDuration(page, e) {
  patch(page, "duration_min", e.detail.value);
}
function onReward(page, e) {
  patch(page, "reward", e.detail.value);
}
function toggleAvaGrid(page) {
  page.setData({ avaGridOpen: !page.data.avaGridOpen });
}
function pickAva(page, e) {
  const icon = e.currentTarget.dataset.icon;
  if (!icon) return;
  patch(page, "icon", icon);
  page.setData({
    avatarOptions: logic.avatarOptions(icon),
    avaGridOpen: false,
  });
}
function undoStart(page) {
  tm.apply(page, page.data.sheetIndex, timing.ACTION.UNDO_START);
  sync(page);
}
function undoFinish(page) {
  tm.apply(page, page.data.sheetIndex, timing.ACTION.UNDO_FINISH);
  sync(page);
}
function manualStart(page) {
  tm.manual(page, page.data.sheetIndex, "started_at");
}
function manualFinish(page) {
  tm.manual(page, page.data.sheetIndex, "finished_at");
}

module.exports = {
  openPanel,
  closePanel,
  sync,
  input,
  patch,
  save,
  addAndOpen,
  dup,
  remove,
  insertBelow,
  move,
  onSubject,
  onCategory,
  onDuration,
  onReward,
  toggleAvaGrid,
  pickAva,
  undoStart,
  undoFinish,
  finishDirect,
  manualStart,
  manualFinish,
  timingInfo,
};
