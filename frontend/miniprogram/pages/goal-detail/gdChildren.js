// 目标详情 · 子目标块：加子目标、调权重、删子目标。
// 权重是「相对整数 1~10」，改一个不用重新配平兄弟（显示时自动归一化成占比）。
const api = require("../../utils/api");
const tree = require("../../utils/goalTree");
const goalCount = require("../../utils/goalCount");

function clampW(n) {
  return Math.min(10, Math.max(1, Math.round(Number(n) || 1)));
}

// 已有子目标：−/＋ 直接落库。改完立刻重算父目标进度（派生值，无副作用）。
async function bumpWeight(page, e) {
  const id = e.currentTarget.dataset.id;
  const d = Number(e.currentTarget.dataset.d) || 0;
  const c = (page.data.children || []).filter((x) => x.id === id)[0];
  if (!c || !d) return;
  const next = clampW(Number(c.weight) + d);
  if (next === Number(c.weight)) return;
  try {
    await api.dp.updateGoal(id, { weight: next });
    await page.load();
  } catch (err) {
    wx.showToast({ title: err.message, icon: "none" });
  }
}

// 新增面板里的权重：只改本地表单，不落库
function bumpNew(page, e) {
  const d = Number(e.currentTarget.dataset.d) || 0;
  page.setData({ "childForm.weight": clampW(Number(page.data.childForm.weight) + d) });
}

function toggleAdd(page) {
  page.setData({ showAddChild: !page.data.showAddChild });
}

function onTitle(page, e) {
  page.setData({ "childForm.title": e.detail.value });
}

function onCount(page, e) {
  const v = Number(e.currentTarget.dataset.v);
  const next = goalCount.pick(page.data.childForm.count, v);
  page.setData({
    "childForm.count": next,
    childCountOptions: goalCount.options(next),
  });
}

function openChild(page, e) {
  const id = e.currentTarget.dataset.id;
  if (!id) return;
  wx.navigateTo({ url: `/pages/goal-detail/goal-detail?id=${id}&uid=${page.data.uid}` });
}

// 子目标继承父目标的时间区间：孩子不需要为每个子目标重填一遍日期
async function addChild(page) {
  const f = page.data.childForm || {};
  const title = String(f.title || "").trim();
  if (!title) {
    wx.showToast({ title: "先写个子目标名称", icon: "none" });
    return;
  }
  // 层级上限：再深一层，权重会被稀释成「23% 的 40% 的 60%」，没人看得懂也没人维护
  const depth = Number((page.data.goal || {}).depth) || 1;
  if (depth >= tree.MAX_DEPTH) {
    wx.showToast({ title: `最多 ${tree.MAX_DEPTH} 层目标`, icon: "none" });
    return;
  }
  if (page._addingChild) return;
  // 父目标的进度只看子目标：第一次拆子目标时，挂在父目标上的任务会停止计入进度。
  // 这不是删除，但数字会突然掉下来，必须先说清楚，否则会被当成 bug。
  const goal0 = page.data.goal || {};
  if (!(page.data.children || []).length && Number(goal0.taskCount) > 0) {
    const go = await new Promise((resolve) => {
      wx.showModal({
        title: "拆成子目标后",
        content: `父目标的完成度只看子目标。已经挂在「${goal0.title}」上的 ${goal0.taskCount} 个任务不再计入进度（任务本身不会被删除，可以改挂到子目标上）。`,
        confirmText: "继续添加",
        success: (r) => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!go) return;
  }
  page._addingChild = true;
  try {
    await api.dp.createGoal(page.data.uid, {
      title,
      note: "",
      icon: "🌱",
      parent_id: page.data.goalId,
      weight: clampW(f.weight),
      status: "active",
      progress_mode: "auto",
      target_count: Math.max(0, Math.round(Number(f.count) || 0)),
      start_date: goal0.start_date || page.data.today,
      due_date: goal0.due_date || "",
      ord: (page.data.children || []).length,
      created_by: "parent",
    });
    page.setData({
      showAddChild: false,
      childForm: { title: "", weight: 1, count: 0 },
      childCountOptions: goalCount.options(0),
    });
    await page.load();
  } catch (err) {
    wx.showToast({ title: err.message, icon: "none" });
  } finally {
    page._addingChild = false;
  }
}

async function removeChild(page, e) {
  const id = e.currentTarget.dataset.id;
  const c = (page.data.children || []).filter((x) => x.id === id)[0];
  if (!c) return;
  const grand = (c.children || []).length;
  const ok = await new Promise((resolve) => {
    wx.showModal({
      title: "删除子目标",
      content: grand
        ? `「${c.title}」下面还有 ${grand} 个子目标，会一起删除。已经做过的任务不会被删除。`
        : `删除「${c.title}」？已经做过的任务不会被删除。`,
      confirmText: "删除",
      confirmColor: "#d6453d",
      success: (r) => resolve(!!r.confirm),
      fail: () => resolve(false),
    });
  });
  if (!ok) return;
  try {
    await api.dp.deleteGoal(id);
    await page.load();
  } catch (err) {
    wx.showToast({ title: err.message, icon: "none" });
  }
}

module.exports = {
  clampW,
  bumpWeight,
  bumpNew,
  toggleAdd,
  onTitle,
  onCount,
  openChild,
  addChild,
  removeChild,
};
