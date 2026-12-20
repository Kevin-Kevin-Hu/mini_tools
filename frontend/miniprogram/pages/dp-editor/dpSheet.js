// 每日计划 · 任务编辑浮层：单页里点任务卡片弹出，改完一次性写回。
// 中文输入的坑：受控 input 每次 bindinput 都 setData 会打断 IME 组字态，
// 所以输入只写 this._sheet 草稿（不 setData），保存/切走时再整体提交。
// 新建任务同样只编辑草稿（_sheetIsNew）：不碰 tasks、不落库，点「取消」或
// 直接返回都不产生任务；只有点「保存」且标题非空才真正追加进列表。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");
const timing = require("../../utils/taskTiming");
const store = require("../../utils/taskEventStore");
const taskOps = require("./dpTasks");
const tm = require("./dpTiming");
const ledger = require("../../utils/starLedger");
const postponeLib = require("../../utils/taskPostpone");

// 浮层里要展示的计时信息（WXML 不做比较表达式，统一预算字段）
function timingInfo(t, now, planDate) {
  const s = timing.normalizeStatus(t);
  const m = timing.elapsedMinutes(t, now);
  const card = timing.cardOf(t, now, planDate);
  return {
    statusLabel: card.statusLabel,
    statusCls: card.actCls,
    startText: t.started_at ? `${timing.fmtStamp(t.started_at, planDate)} 开始` : "未记录开始时间",
    finishText: t.finished_at ? `${timing.fmtStamp(t.finished_at, planDate)} 完成` : "未记录完成时间",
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
    canPostpone: postponeLib.canPostpone(t), // 只有未开始的任务能延后
    isDone: s === timing.STATUS.DONE,
  };
}

// 浮层绑定用的副本，补齐 WXML 需要但任务定义里没有的展示字段。
// goalLabel 由 page._goalTitles 现查：任务只存 goal_id，目标改名后这里自动跟上。
function viewOf(t, page) {
  const card = timing.cardOf(t, store.stamp());
  const titles = (page && page._goalTitles) || {};
  // 兜底从 sheetGoals 里找：_goalTitles 还没加载完时（进页面立刻点任务）也不显示空白
  let label = (t.goal_id && titles[t.goal_id]) || "";
  if (!label && t.goal_id && page) {
    const hit = (page.data.sheetGoals || []).filter((g) => g.id === t.goal_id)[0];
    label = hit ? hit.title : "";
  }
  return {
    ...t,
    icon: t.icon || "🌟",
    iconBg: logic.avatarOf(t.icon).bg,
    statusCls: card.actCls,
    goalLabel: label,
    hasGoal: !!t.goal_id,
    // 科目是选填项：chips 里含「不设」，选中态在 JS 算好（WXML 不写比较表达式）
    subjectChips: logic.subjectChips(t.subject),
  };
}

// 常用任务模板复用同一张浮层，但写的是 common_tasks，不是当天任务。
// sheetMode 决定保存分支、哪些按钮显示；_sheet 里始终放一份 task 形状的草稿。
function isCommonSheet(page) {
  return page._sheetMode === "common";
}

function commonToTask(c) {
  const t = logic.fromCommon(c || {});
  // 模板没有计时事件；goal_id / icon / subject / reward / category 由 fromCommon 带入
  return { ...t, events: [] };
}

// child_user_id 取页面当前孩子，绝不写进 _sheet 草稿（避免改孩子时串号）。
function commonPayload(page, t) {
  return {
    child_user_id: (page && page.data.userId) || "",
    title: String((t && t.title) || "").trim(),
    detail: (t && t.detail) || "",
    duration_min: Math.max(0, Number((t && t.duration_min) || 0) || 0),
    rest_after_min: Math.max(0, Number((t && t.rest_after_min) || 0) || 0),
    kind: "task",
    subject: (t && t.subject) || "",
    icon: (t && t.icon) || "🌟",
    reward: Math.max(0, Number((t && t.reward) || 0) || 0),
    category: logic.CATEGORIES.indexOf((t && t.category) || "") >= 0 ? t.category : "学习",
    goal_id: (t && t.goal_id) || "",
  };
}

// 所属目标：用 picker 而不是 actionSheet —— showActionSheet 的 itemList 最多 6 项，
// 目标一多整个选择器就点不开了（微信会静默失败）。
// 选中值 0 是「不关联」，其余按 sheetGoalOptions 的顺序取 id。
function onGoalPick(page, e) {
  const opts = page.data.sheetGoalOptions || [];
  const hit = opts[Number(e.detail.value)];
  if (!hit) return;
  patch(page, "goal_id", hit.id || null);
}

function openPanel(page, index) {
  if (!(index >= 0 && index < page.data.tasks.length)) return;
  const t = page.data.tasks[index];
  page._sheet = { ...t, events: (t.events || []).slice() };
  page._sheetMode = "task";
  page._sheetIsNew = false;
  page._sheetInsertAt = -1;
  page.setData({
    sheetOpen: true,
    sheetMode: "task",
    sheetIsNew: false,
    sheetIndex: index,
    sheet: viewOf(page._sheet, page),
    sheetTiming: timingInfo(t, store.stamp(), (page.data.plan || {}).plan_date),
    avaGridOpen: false,
    avatarOptions: logic.avatarOptions(t.icon),
  });
}

function closePanel(page) {
  page._sheet = null;
  page._sheetMode = "task";
  page._sheetIsNew = false;
  page._sheetInsertAt = -1;
  page._sheetCommonId = null;
  page._sheetCommonIndex = -1;
  page.setData({
    sheetOpen: false,
    sheetMode: "task",
    sheetIsNew: false,
    sheetIndex: -1,
    avaGridOpen: false,
  });
}

// 浮层内发生了状态转换 / 补录后，从 tasks 重新读回，别拿旧快照覆盖。
// 新建态还没有对应 tasks 项，不能去读 sheetIndex(-1)。
function sync(page) {
  // 常用任务模板没有 tasks 下标，不能被任务状态刷新覆盖
  if (!page.data.sheetOpen || page._sheetIsNew || isCommonSheet(page)) return;
  const i = page.data.sheetIndex;
  const t = page.data.tasks[i];
  if (!t) return closePanel(page);
  page._sheet = { ...t, events: (t.events || []).slice() };
  page.setData({
    sheet: viewOf(page._sheet, page),
    sheetTiming: timingInfo(t, store.stamp(), (page.data.plan || {}).plan_date),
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
  page.setData({ sheet: viewOf(page._sheet, page) });
}

// 保存：先校验标题，再把草稿写回 tasks（新建态此时才真正追加），立即单条落库。
// 返回 false 表示校验没过：浮层保持打开，绝不改 tasks、绝不落库。
function save(page) {
  if (isCommonSheet(page)) return saveCommon(page);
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
  let rewardViaRpc = false;
  let insertAt = -1;
  if (isNew) {
    const arr = [...page.data.tasks];
    insertAt =
      Number.isInteger(page._sheetInsertAt) &&
      page._sheetInsertAt >= 0 &&
      page._sheetInsertAt <= arr.length
        ? page._sheetInsertAt
        : arr.length;
    arr.splice(insertAt, 0, next);
    page.setData({ tasks: arr });
  } else {
    const old = page.data.tasks[i];
    // 已完成的任务改了奖励：差额走原子事务（任务行 + 积分流水 + 余额），
    // 那次 RPC 已把任务行写库，本函数就不再重复写这条。
    const from = Number(old.reward) || 0;
    const to = Number(next.reward) || 0;
    rewardViaRpc = from !== to && timing.normalizeStatus(old) === timing.STATUS.DONE;
    if (rewardViaRpc) {
      page.applyStarDelta(to - from); // 仅本地乐观显示
      page.applyStarEvent({
        eventId: ledger.adjustIdOf(old.tid, from, to, store.nonce()),
        childId: page.data.userId,
        planId: page.data.planId,
        tid: old.tid,
        task: next,
        delta: to - from,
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
  // 每次点「保存」立即落库：新建插到中间改变了 ord 就整批定序，其余单条写。
  if (rewardViaRpc) return true;
  if (isNew && insertAt < page.data.tasks.length - 1) {
    page.persistOrder(true); // 新建插中间：服务端会挪位，重拉拿新顺序
  } else {
    page.persist(isNew ? page.data.tasks.length - 1 : i, isNew); // 仅新建重拉，编辑已有任务不重拉
  }
  return true;
}

// 「＋ 添加任务」/「＋常用任务」：只打开一份未确认草稿，不碰 tasks、不落库。
// at 指定插入位置（浮层里的「插入」用），默认追加到末尾。
function addAndOpen(page, task, at) {
  const t = { ...task, events: (task.events || []).slice() };
  page._sheet = t;
  page._sheetMode = "task";
  page._sheetIsNew = true;
  page._sheetInsertAt = typeof at === "number" ? at : -1;
  page.setData({
    sheetOpen: true,
    sheetMode: "task",
    sheetIsNew: true,
    sheetIndex: -1,
    sheet: viewOf(t, page),
    sheetTiming: timingInfo(t, store.stamp(), (page.data.plan || {}).plan_date),
    avaGridOpen: false,
    avatarOptions: logic.avatarOptions(t.icon),
  });
}

// ---------- 常用任务模板：同一张浮层，写 common_tasks ----------
function openCommon(page, index) {
  const c = (page.data.common || [])[index];
  if (!c) return;
  const t = commonToTask(c);
  page._sheet = t;
  page._sheetMode = "common";
  page._sheetIsNew = false;
  page._sheetCommonId = c.id;
  page._sheetCommonIndex = index;
  page.setData({
    sheetOpen: true,
    sheetMode: "common",
    sheetIsNew: false,
    sheetIndex: -1,
    sheet: viewOf(t, page),
    sheetTiming: {},
    avaGridOpen: false,
    avatarOptions: logic.avatarOptions(t.icon),
  });
}

function addCommonAndOpen(page) {
  const t = commonToTask({});
  page._sheet = t;
  page._sheetMode = "common";
  page._sheetIsNew = true;
  page._sheetCommonId = null;
  page._sheetCommonIndex = -1;
  page.setData({
    sheetOpen: true,
    sheetMode: "common",
    sheetIsNew: true,
    sheetIndex: -1,
    sheet: viewOf(t, page),
    sheetTiming: {},
    avaGridOpen: false,
    avatarOptions: logic.avatarOptions(t.icon),
  });
}

// 模板保存：先校验标题，再 upsert common_tasks；不碰 tasks、不碰积分账本。
async function saveCommon(page) {
  const payload = commonPayload(page, page._sheet);
  if (!payload.title) {
    wx.showToast({ title: "请填写任务名称", icon: "none" });
    return false;
  }
  const isNew = !!page._sheetIsNew;
  try {
    if (isNew) {
      const created = await api.dp.createCommon(payload);
      page.setData({ common: [...(page.data.common || []), created] });
    } else {
      const id = page._sheetCommonId;
      const idx = Number(page._sheetCommonIndex);
      if (!id || !(idx >= 0 && idx < (page.data.common || []).length)) return false;
      await api.dp.updateCommon(id, payload);
      page.setData({
        common: (page.data.common || []).map((c, i) => (i === idx ? { ...c, ...payload } : c)),
      });
    }
    closePanel(page);
    wx.showToast({ title: "已保存常用任务", icon: "success" });
    return true;
  } catch (_e) {
    wx.showToast({ title: "保存失败，请重试", icon: "none" });
    return false;
  }
}

// 浮层里的复制 / 删除 / 插入 / 上下移：复用 dpTasks，data-i 绑 sheetIndex。
// 新建态这些按钮在 WXML 里隐藏；这里再挡一层，防止 sheetIndex=-1 误伤别的任务。
function dup(page, e) {
  if (isCommonSheet(page) || page._sheetIsNew) return;
  taskOps.dup(page, e);
  closePanel(page);
}
async function remove(page, e) {
  if (isCommonSheet(page)) return;
  if (page._sheetIsNew) return closePanel(page); // 新建时「删除」等价于取消
  // 删除必须二次确认；取消时浮层保持打开，别把用户正在编辑的内容关掉
  const ok = await taskOps.removeWithConfirm(page, e);
  if (ok) closePanel(page);
}
// 「插入」也是新建：走同一套草稿态，取消不产生空标题任务，保存时才落到 i+1
function insertBelow(page, e) {
  if (isCommonSheet(page) || page._sheetIsNew) return;
  const i = Number(e.currentTarget.dataset.i);
  if (!(i >= 0 && i < page.data.tasks.length)) return;
  addAndOpen(page, logic.blankTask(), i + 1);
}
function move(page, e) {
  if (isCommonSheet(page) || page._sheetIsNew) return;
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
  if (isCommonSheet(page)) return;
  tm.apply(page, page.data.sheetIndex, timing.ACTION.FINISH);
  closePanel(page); // 状态变了等重拉显示权威顺序，不读本地旧 tasks
}

// 科目：选填项。没有「不设」按钮——再点一次已选科目就清空 subject，
// 统计时归「未分类」；非法值直接忽略。
function onSubject(page, e) {
  const next = logic.toggleSubject(page._sheet && page._sheet.subject, e.currentTarget.dataset.s);
  patch(page, "subject", next);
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

// 自定义图标：输入只写草稿不 setData（保住 IME），blur / 点确定才提交；
// 码点截断的纯逻辑在 dailyPlanLogic.normalizeCustomIcon。
function onCustomIconInput(page, e) {
  page._customIconDraft = e.detail.value;
}
function commitCustomIcon(page) {
  const icon = logic.normalizeCustomIcon(page._customIconDraft);
  page._customIconDraft = "";
  if (!icon) return false;
  patch(page, "icon", icon);
  page.setData({ avaGridOpen: false });
  return true;
}
function undoStart(page) {
  if (isCommonSheet(page)) return;
  tm.apply(page, page.data.sheetIndex, timing.ACTION.UNDO_START);
  closePanel(page); // 状态变了等重拉显示权威顺序，不读本地旧 tasks
}
function undoFinish(page) {
  if (isCommonSheet(page)) return;
  tm.apply(page, page.data.sheetIndex, timing.ACTION.UNDO_FINISH);
  closePanel(page); // 状态变了等重拉显示权威顺序，不读本地旧 tasks
}
function manualStart(page) {
  if (isCommonSheet(page)) return;
  tm.manual(page, page.data.sheetIndex, "started_at");
}
function manualFinish(page) {
  if (isCommonSheet(page)) return;
  tm.manual(page, page.data.sheetIndex, "finished_at");
}

// 延后1天：把当前这条未开始的任务挪到明天的计划。
// 云端只改这一行的 plan_id（+ 目标计划末尾 ord），不动计时/事件/积分账本。
// 成功后用 tid 把本地这条移除——绝不能再 persist，否则会把已挪走的任务写回今天。
async function postpone(page, e) {
  if (isCommonSheet(page) || page._sheetIsNew) return;
  const i = Number(e.currentTarget.dataset.i);
  if (!(i >= 0 && i < page.data.tasks.length)) return;
  const t = page.data.tasks[i];
  if (!postponeLib.canPostpone(t)) {
    wx.showToast({ title: "只有未开始的任务才能延后", icon: "none" });
    return;
  }
  const today = page.data.plan && page.data.plan.plan_date;
  const tomorrow = postponeLib.nextDate(today);
  if (!tomorrow) {
    wx.showToast({ title: "计划日期无效", icon: "none" });
    return;
  }
  const uid = page.data.userId;
  if (!uid) {
    wx.showToast({ title: "缺少孩子信息，请重新进入", icon: "none" });
    return;
  }
  const ok = await new Promise((r) =>
    wx.showModal({
      title: "延后1天",
      content: `把「${t.title || "未命名任务"}」挪到 ${tomorrow}？`,
      success: (x) => r(!!x.confirm),
    })
  );
  if (!ok) return;
  await page.enqueueWrite(async () => {
    // 队列执行时重读：前面的写若动过列表，以当前同一 tid 为准
    const cur = page.data.tasks[i];
    if (!cur || cur.tid !== t.tid) return;
    // 单事务 RPC：挪行失败/0 行必定抛错 → enqueueWrite 的 reloadOnFail 重拉云端，
    // 本地这条不会被移除（原子性由数据库保证，不靠前端先删后写）。
    await api.dp.postponeTask(uid, today, cur.tid, tomorrow);
    closePanel(page);
    page.setData({ tasks: page.data.tasks.filter((x) => x.tid !== cur.tid) });
    page.refresh();
    page.setData({ saveState: "saved" });
    wx.showToast({ title: `已延后到 ${tomorrow}`, icon: "success" });
  }, true);
}

module.exports = {
  openPanel,
  closePanel,
  sync,
  input,
  patch,
  save,
  addAndOpen,
  openCommon,
  addCommonAndOpen,
  saveCommon,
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
  onCustomIconInput,
  commitCustomIcon,
  onGoalPick,
  undoStart,
  undoFinish,
  finishDirect,
  manualStart,
  manualFinish,
  postpone,
  timingInfo,
};
