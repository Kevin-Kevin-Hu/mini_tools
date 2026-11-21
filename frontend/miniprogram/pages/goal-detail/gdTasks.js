// 目标详情 · 任务块：把任务挂到目标上（一次可加多个），按日期分组展示。
// 任务仍然存在某天的计划里（task_items），这里只是给它带上 goal_id。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");

const DURATIONS = [15, 30, 45, 60];

// 每行一个稳定 key：wx:for 的 key 不能用 index（那会被当成字段名去找）
function blankRow() {
  return { k: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, title: "", duration_min: 30 };
}

function openPanel(page) {
  const drafts = page.data.drafts && page.data.drafts.length ? page.data.drafts : [blankRow()];
  page.setData({ showAddTask: !page.data.showAddTask, drafts });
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

function pickSubj(page, e) {
  page.setData({ subj: e.currentTarget.dataset.s || "语文" });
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

module.exports = {
  DURATIONS,
  blankRow,
  openPanel,
  onDate,
  onTitle,
  onDur,
  addRow,
  removeRow,
  pickSubj,
  submit,
};
