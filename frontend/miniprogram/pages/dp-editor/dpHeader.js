// 每日计划 · 任务页头部：孩子头像 + 星星总数 + 本周日期条。
// 从 dp-editor.js 抽出（AGENTS.md 单文件 ≤500 行硬约束），宿主要通过 this 传进来。
// 数据来源：child_users（name/meta.avatar/stars）+ task_items（判「这天有没有任务、完成到哪」）。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");

// 单日状态：cur=当前查看的一天，today=今天，full=任务全完成（✓），past=过去且无计划。
function decorateDay(plansByDate, date, baseDate, today) {
  const p = (plansByDate || {})[date];
  const tasks = (p && p.tasks) || [];
  const allDone = tasks.length > 0 && logic.doneCount(tasks) === tasks.length;
  const isCur = date === baseDate;
  const isToday = date === today;
  let cls = "";
  if (isCur) cls += " cur";
  else if (isToday) cls += " today";
  if (allDone) cls += " full";
  if (!p && date < today) cls += " past";
  return {
    date,
    dayNum: String(Number(date.slice(8, 10))),
    label: isToday ? "今天" : logic.weekdayStr(date),
    hasPlan: !!p,
    allDone,
    cls: cls.trim(),
    showDot: !!p && !allDone,
  };
}

// 本周 7 天（周一→周日）。保留给「周视图」相关逻辑与既有单测。
function buildWeek(plansByDate, baseDate, today) {
  return logic.weekDates(baseDate).map((d) => decorateDay(plansByDate, d, baseDate, today));
}

// 可横向滚动的日期条：以 baseDate 为中心、前后各 span 天的连续日期。
// 固定格宽，scroll-view 才能滚；居中由 stripScrollLeft 算出 scroll-left。
const STRIP_SPAN = 14;
const STRIP_CELL = 84; // rpx
const STRIP_GAP = 10; // rpx
function buildDateStrip(plansByDate, baseDate, today, span) {
  const n = Number.isFinite(span) ? span : STRIP_SPAN;
  const dates = [];
  for (let i = -n; i <= n; i++) dates.push(logic.addDays(baseDate, i));
  return dates.map((d) => decorateDay(plansByDate, d, baseDate, today));
}

// 让选中那格滚到可视区中央。scroll-left 单位是 px，故按屏幕宽把 rpx 换算成 px。
// 视口宽 = 750 - 卡片外边距 48 - 卡片内边距 48 - 右侧日历按钮 64 - 间隙 12。
function stripScrollLeft(index) {
  let win = 375;
  try {
    win = wx.getSystemInfoSync().windowWidth || 375;
  } catch (_e) {
    /* 拿不到屏幕宽就按 375 估算 */
  }
  const r = win / 750;
  const step = (STRIP_CELL + STRIP_GAP) * r;
  const viewport = (750 - 48 - 48 - 64 - 12) * r;
  return Math.max(0, Math.round(index * step + (STRIP_CELL * r) / 2 - viewport / 2));
}

// 头部标题：11月14日 周六
function dateTextOf(date) {
  const wd = logic.weekdayStr(date);
  const md = `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
  return wd ? `${md} ${wd}` : md;
}

// 某月的格子边界：周一开头、补足整周。monthCells 与「可见日期」共用同一套算法。
function monthBounds(year, month) {
  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const off = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const total = Math.ceil((off + days) / 7) * 7;
  const start = logic.addDays(`${ym}-01`, -off);
  return { ym, start, total, end: logic.addDays(start, total - 1) };
}

// 页面真正可能看到的日期：日期条前后各 14 天 + 月历当前月的整周格子。
// 只查这些天，不再把这个孩子历史上所有计划都拉回来（画几十个圆点用不着）。
function visibleDates(page) {
  const plan = page.data.plan || {};
  const base = plan.plan_date || logic.todayStr();
  const ym = page._calYm || base.slice(0, 7);
  const b = monthBounds(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)));
  const set = {};
  for (let i = -STRIP_SPAN; i <= STRIP_SPAN; i++) set[logic.addDays(base, i)] = true;
  for (let i = 0; i < b.total; i++) set[logic.addDays(b.start, i)] = true;
  return Object.keys(set);
}

// 异步补「可见日期」的计划标记：页面主体先出来，标记到了再局部重绘。
// pending 去重防翻月/切天连点发重复请求；失败的日期清掉标记，下次还能重试。
async function ensureFlags(page) {
  const uid = page.data.userId;
  if (!uid) return;
  const known = page._flagDates || (page._flagDates = {});
  const missing = visibleDates(page).filter((d) => !known[d]);
  if (!missing.length) return;
  missing.forEach((d) => {
    known[d] = "pending";
  });
  try {
    const plans = await api.dp.planDayFlags(uid, missing);
    const map = page._plansByDate || (page._plansByDate = {});
    (plans || []).forEach((p) => {
      if (p && p.plan_date) map[p.plan_date] = p;
    });
    missing.forEach((d) => {
      known[d] = true;
    });
    renderWeek(page);
    if (page.data.showCalendar) renderCalendar(page);
  } catch (_e) {
    missing.forEach((d) => {
      if (known[d] === "pending") delete known[d];
    });
  }
}

// 孩子信息与日历标记彼此独立，并行发起；标记异步到达后自动局部重绘。
async function loadHeader(page) {
  const uid = page.data.userId;
  if (!uid) return;
  const usersP = api.dp.users().catch(() => null);
  const flagsP = ensureFlags(page);
  const users = await usersP;
  if (users) {
    const me = (users || []).filter((u) => u.id === uid)[0] || null;
    const meta = (me && me.meta) || page._meta || {};
    page.setData({
      users: users || [],
      childName: (me && me.name) || page.data.userName || "",
      childAvatar: meta.avatar || logic.childAvatarOf((me && me.name) || page.data.userName),
    });
  }
  await flagsP;
}

// 日期条只需重算，不用重新拉数据（勾选完成、切天时调用）。
// week 是可滚动的连续日期条，weekScrollLeft 让当前查看的那天居中。
function renderWeek(page) {
  const plan = page.data.plan;
  if (!plan || !plan.plan_date) return;
  page.setData({
    week: buildDateStrip(page._plansByDate, plan.plan_date, logic.todayStr(), STRIP_SPAN),
    weekScrollLeft: stripScrollLeft(STRIP_SPAN),
    dateText: dateTextOf(plan.plan_date),
  });
}

// ---------- 右侧「▾」下拉月历 ----------
// 纯函数：某月 6 行 × 7 列（周一开头），含上/下月补位；标出今天、当前查看日、有计划的日子。
function monthCells(year, month, curDate, today, plansByDate) {
  const b = monthBounds(year, month);
  const cells = [];
  for (let i = 0; i < b.total; i++) {
    const date = logic.addDays(b.start, i);
    const p = (plansByDate || {})[date];
    const tasks = (p && p.tasks) || [];
    const allDone = tasks.length > 0 && logic.doneCount(tasks) === tasks.length;
    cells.push({
      date,
      day: String(Number(date.slice(8, 10))),
      inMonth: date.slice(0, 7) === b.ym,
      isCur: date === curDate,
      isToday: date === today,
      hasPlan: !!p,
      allDone,
    });
  }
  return cells;
}

function renderCalendar(page) {
  const plan = page.data.plan;
  const ym = page._calYm || ((plan && plan.plan_date) || logic.todayStr()).slice(0, 7);
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7));
  const cur = (plan && plan.plan_date) || logic.todayStr();
  page.setData({
    calTitle: `${y}年${m}月`,
    calCells: monthCells(y, m, cur, logic.todayStr(), page._plansByDate),
  });
}

// 页面只留一个通用 handler：WXML 用 data-a 区分动作，避免 dp-editor.js 再涨行数
function calAction(page, a, date) {
  if (a === "toggle") {
    const show = !page.data.showCalendar;
    const plan = page.data.plan;
    page._calYm = ((plan && plan.plan_date) || logic.todayStr()).slice(0, 7);
    page.setData({ showCalendar: show, showCopy: false });
    if (show) {
      renderCalendar(page); // 先用已有缓存画，缺的日期由异步标记补齐
      ensureFlags(page);
    }
    return undefined;
  }
  if (a === "prev" || a === "next") {
    const ym = page._calYm || logic.todayStr().slice(0, 7);
    let y = Number(ym.slice(0, 4));
    let m = Number(ym.slice(5, 7)) + (a === "next" ? 1 : -1);
    if (m < 1) {
      m = 12;
      y -= 1;
    }
    if (m > 12) {
      m = 1;
      y += 1;
    }
    page._calYm = `${y}-${String(m).padStart(2, "0")}`;
    renderCalendar(page); // 先画骨架，翻到的新月标记异步补
    ensureFlags(page);
    return undefined;
  }
  if (a === "pick") {
    page.setData({ showCalendar: false });
    return switchDay(page, date); // 切到那天（没有计划会先问一句）；新页的日期条会自动居中
  }
  return undefined;
}

// 点了日期条上的某天：日期即计划 id，直接就地切过去。
// 空日期不再需要「建计划」——task_items 直挂日期，没任务就是空白页。
// 就地切换（page.switchPlan）只重拉任务，头像/星星/常用任务/目标都与日期无关。
async function switchDay(page, date) {
  const plan = page.data.plan;
  if (!date || !plan || date === plan.plan_date) return;
  if (!page.data.userId) return;
  await page.switchPlan(date, date);
}

// 切换孩子（全局广播触发）：activeChild.set 广播到这里，换到同一日期、
// 这个孩子的任务页（空日期直接进空白页）。组件 switch 事件只负责 set，
// 真正的换页统一走这里，保证任何入口切换行为一致。
// 换孩子要连 uid / 头像 / 星星 / 目标一起换，走整页重建；先排空在飞的
// 写队列，绝不把旧孩子的任务写到新孩子名下。
async function onActiveChildChange(page, uid) {
  if (!uid || uid === page.data.userId) return;
  try {
    if (page._writeChain) await page._writeChain;
  } catch (_e) {
    /* 写队列失败不阻塞切换，落库错误已各自提示 */
  }
  const date = (page.data.plan && page.data.plan.plan_date) || logic.todayStr();
  gotoPlan(date, "", uid);
}

// 换孩子要连 uid / 头像 / 星星 / 目标一起换，走整页重建。
// 每条编辑在操作时已即时落库，这里无需兜底保存。
function gotoPlan(date, name, uid) {
  wx.redirectTo({
    url: `/pages/dp-editor/dp-editor?planId=${date}&uid=${uid}&user=${encodeURIComponent(
      name || ""
    )}`,
  });
}

// 点头像 / 长按头像：就地展开/收起换头像面板。
// 两个事件可能连着来（longpress 之后 tap 也可能触发），400ms 内只认一次，避免开了又关。
function toggleAvaPick(page) {
  const now = Date.now();
  if (page._avaPickAt && now - page._avaPickAt < 400) return;
  page._avaPickAt = now;
  page.setData({ showAvaPick: !page.data.showAvaPick });
}

// 点星星药丸：直达礼物兑换页（带上当前孩子，兑换扣星回来 onShow 会重拉）
function openGifts(page) {
  const uid = page.data.userId;
  if (!uid) return;
  const name = encodeURIComponent(page.data.childName || "");
  wx.navigateTo({ url: `/pages/gifts/gifts?childUserId=${uid}&childName=${name}` });
}

// 换孩子头像：只 patch meta.avatar 一个字段。
// 不再整份 meta 覆盖 —— 余额由账本函数独占写，旧快照覆盖会把积分冲掉。
// 成功后让 child-chip 就地刷新（头像变更不走全局广播）。
async function setChildAvatar(page, icon) {
  const uid = page.data.userId;
  if (!uid || !icon) return;
  page.setData({ childAvatar: icon, showAvaPick: false });
  try {
    const meta = await api.dp.patchChildMeta(uid, { avatar: icon });
    page._meta = meta || page._meta;
    const chip = page.selectComponent && page.selectComponent(".hd-chip");
    if (chip && chip.sync) chip.sync();
  } catch (_e) {
    wx.showToast({ title: "头像没存上，稍后再试", icon: "none" });
  }
}

module.exports = {
  buildWeek,
  buildDateStrip,
  stripScrollLeft,
  monthCells,
  dateTextOf,
  loadHeader,
  renderWeek,
  switchDay,
  onActiveChildChange,
  openGifts,
  calAction,
  toggleAvaPick,
  setChildAvatar,
  renderCalendar,
  ensureFlags,
};
