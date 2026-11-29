// 目标详情 · 任务块：把任务挂到目标上（一次可加多个），按日期分组展示。
// 任务仍然存在某天的计划里（task_items），这里只是给它带上 goal_id。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");
const goalCount = require("../../utils/goalCount");
const batch = require("../../utils/goalBatch");

const DURATIONS = [15, 30, 45, 60];

// 批量写入的并发批大小：太大压垮云服务，太小则 30 天串行很慢
const BATCH_SIZE = 5;

// 每行一个稳定 key：wx:for 的 key 不能用 index（那会被当成字段名去找）
function blankRow() {
  return {
    k: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: "",
    duration_min: 30,
  };
}

function openPanel(page) {
  const drafts = page.data.drafts && page.data.drafts.length ? page.data.drafts : [blankRow()];
  page.setData({ showAddTask: !page.data.showAddTask, drafts });
  if (page.data.showAddTask) refreshPreview(page);
}

function onDate(page, e) {
  page.setData({ taskDate: e.detail.value });
}

// 中文标题靠 blur 回填，不打断输入法组字
function onTitle(page, e) {
  const i = Number(e.currentTarget.dataset.i) || 0;
  page.setData({ ["drafts[" + i + "].title"]: e.detail.value });
}

function onDur(page, e) {
  const i = Number(e.currentTarget.dataset.i) || 0;
  const v = Math.max(0, Math.round(Number(e.currentTarget.dataset.v) || 0));
  page.setData({ ["drafts[" + i + "].duration_min"]: v });
}

function addRow(page) {
  page.setData({ drafts: (page.data.drafts || []).concat([blankRow()]) });
}

// 草稿行删除不涉及已落库数据，不需要二次确认
function removeRow(page, e) {
  const i = Number(e.currentTarget.dataset.i) || 0;
  const drafts = (page.data.drafts || []).filter((_, idx) => idx !== i);
  page.setData({ drafts: drafts.length ? drafts : [blankRow()] });
}

// 科目：选填项。没有「不设」按钮——再点一次已选科目就清空（归「未分类」）。
function pickSubj(page, e) {
  const next = logic.toggleSubject(page.data.subj, e.currentTarget.dataset.s);
  page.setData({ subj: next, subjChips: logic.subjectChips(next) });
}

async function submit(page) {
  if (page._adding) return;
  const rows = [];
  (page.data.drafts || []).forEach((d) => {
    const title = String(d.title || "").trim();
    if (!title) return;
    const t = logic.blankTask();
    t.title = title;
    t.duration_min = Math.max(0, Math.round(Number(d.duration_min) || 0)) || 30;
    t.subject = page.data.subj;
    t.icon = logic.defaultIconFor(page.data.subj);
    // 进度回流的唯一钩子：任务带上目标 id，goalTree 就能把它算进完成度
    t.goal_id = page.data.goalId;
    rows.push(t);
  });
  if (!rows.length) {
    wx.showToast({ title: "先写一个任务名", icon: "none" });
    return;
  }
  page._adding = true;
  try {
    await api.dp.appendTasks(page.data.uid, page.data.taskDate, rows);
    page.setData({ showAddTask: false, drafts: [blankRow()] });
    await page.load();
    wx.showToast({ title: `已加到 ${page.data.taskDate}`, icon: "success" });
  } catch (err) {
    wx.showToast({ title: (err && err.message) || "添加失败", icon: "none" });
  } finally {
    page._adding = false;
  }
}

// ---- 批量排期：同一个任务按星期重复，生成 N 个挂在目标上的任务 ----

// 中文标题靠 blur 回填，不打断输入法组字
function onBatchTitle(page, e) {
  page.setData({ batchTitle: e.detail.value });
  refreshPreview(page);
}

function onBatchWeek(page, e) {
  const weeks = batch.toggleWeek(page.data.batchWeeks, e.currentTarget.dataset.v);
  page.setData({ batchWeeks: weeks, weekOptions: batch.weekOptions(weeks) });
  refreshPreview(page);
}

function refreshPreview(page) {
  const d = page.data;
  const goal = d.goal || {};
  // 目标在头部改了次数/日期后，重新打开面板会拿到新的 goal，这里跟着重算
  page.setData({
    batchPreview: batch.preview({
      title: d.batchTitle || goal.title,
      startDate: goal.start_date || d.today,
      dueDate: goal.due_date,
      weekdays: d.batchWeeks,
      count: goal.target_count,
    }),
  });
}

// 用第一行的时长和当前科目做模板；任务名单独填，默认带目标名（由页面初始化）
function buildRow(page, title, goalId) {
  const first = (page.data.drafts || [])[0] || {};
  const t = logic.blankTask();
  t.title = title;
  t.duration_min = Math.max(0, Math.round(Number(first.duration_min) || 0)) || 30;
  t.subject = page.data.subj;
  t.icon = logic.defaultIconFor(page.data.subj);
  // 进度回流的唯一钩子：每个批量任务都带目标 id
  t.goal_id = goalId;
  return t;
}

async function submitBatch(page) {
  if (page._adding) return;
  const goal = page.data.goal || {};
  const count = goalCount.norm(goal.target_count);
  const weeks = (page.data.batchWeeks || []).slice();
  if (!count) return wx.showToast({ title: "先在头部设置「计划做多少次」", icon: "none" });
  if (!weeks.length) return wx.showToast({ title: "先选每周哪几天做", icon: "none" });
  const title = String(page.data.batchTitle || "").trim();
  if (!title) return wx.showToast({ title: "先填任务名", icon: "none" });

  const plan = batch.planDates({
    startDate: goal.start_date || page.data.today,
    dueDate: goal.due_date,
    weekdays: weeks,
    count,
  });
  if (plan.startAfterDue) return wx.showToast({ title: "开始日晚于截止日", icon: "none" });
  if (!plan.dates.length) return wx.showToast({ title: "这个频率排不出任务", icon: "none" });

  const last = plan.dates[plan.dates.length - 1];
  const notes = [];
  if (plan.planned < count) notes.push(`只能排 ${plan.planned} 次，少于计划的 ${count} 次`);
  if (plan.tooLong) notes.push("跨度超过 1 年，先排到 1 年内");
  const ok = await new Promise((resolve) => {
    wx.showModal({
      title: "批量排期",
      content:
        `生成 ${plan.planned} 个「${title}」：${plan.dates[0]} 起，每周${batch.weekLabel(weeks)}，到 ${last}。` +
        (notes.length ? `\n${notes.join("；")}。` : ""),
      confirmText: "排期",
      success: (r) => resolve(!!r.confirm),
      fail: () => resolve(false),
    });
  });
  if (!ok) return;

  page._adding = true;
  let done = 0;
  try {
    for (let i = 0; i < plan.dates.length; i += BATCH_SIZE) {
      const chunk = plan.dates.slice(i, i + BATCH_SIZE);
      await Promise.all(
        chunk.map((date) =>
          api.dp.appendTasks(page.data.uid, date, [buildRow(page, title, goal.id)])
        )
      );
      done += chunk.length;
    }
    page.setData({ showAddTask: false });
    await page.load();
    wx.showToast({ title: `已排 ${done} 个任务`, icon: "success" });
  } catch (_e) {
    const reached = done > 0 ? `已排到 ${plan.dates[done - 1]}` : "还没排成功";
    wx.showToast({ title: `${reached}，后面失败`, icon: "none" });
    try {
      await page.load();
    } catch (_e) {
      /* 刷新失败不掩盖原本的写入错误 */
    }
  } finally {
    page._adding = false;
  }
}

module.exports = {
  DURATIONS,
  BATCH_SIZE,
  blankRow,
  openPanel,
  onDate,
  onTitle,
  onDur,
  addRow,
  removeRow,
  pickSubj,
  submit,
  onBatchTitle,
  onBatchWeek,
  refreshPreview,
  submitBatch,
};
