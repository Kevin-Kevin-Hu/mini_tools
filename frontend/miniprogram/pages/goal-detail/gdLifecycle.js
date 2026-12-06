// 目标详情 · 生命周期：标记完成 / 重新开启 / 归档 / 移动到另一个父目标。
// 完成度是派生值，这里只改 goals 的 status 与 parent_id，进度自然重算。
// ⚠️ 勋章「领取」与「完成」解绑：标记完成不自动发勋章，孩子点「领取勋章」才算数。
// 完成/领取都不发星星：目标奖励会与按任务发星叠加，造成积分通胀 + 挑容易的任务凑数。
const api = require("../../utils/api");
const tree = require("../../utils/goalTree");
const medals = require("../../utils/medals");

// 还没做完的任务数（父目标算整棵子树），用于完成前的二次确认文案
function openCountOf(page) {
  const list = page._scoped || [];
  const n = list.filter((t) => tree.countsForGoal(t) && !tree.isDone(t)).length;
  return n;
}

// 手动领取勋章：按目标 id 幂等，重复点只会刷新不会多发。
// 领取与完成解绑——只有孩子主动点这个按钮才写 meta.badges。
async function claimMedal(page) {
  const uid = page.data.uid;
  const goal = page.data.goal;
  if (!uid || !goal || !goal.id) return;
  if (page._claiming) return;
  page._claiming = true;
  try {
    const meta = await api.dp.getChildMeta(uid);
    const medal = goal.data && goal.data.medal;
    const badge = medals.claimBadge(meta && meta.badges, goal, medal, page.data.today);
    // badge[0] 是本次要发的那枚（新的在前），服务端按 goalId 剔除旧记录后前插。
    // 原子变更：以前是整份数组 patch，双端同时领会互相覆盖。
    const list = await api.dp.mutateMetaArray(
      uid,
      "badges",
      "prepend",
      badge[0],
      { goalId: String(goal.id) },
      50
    );
    page._meta = Object.assign({}, meta, { badges: list || [] });
    await page.load();
    wx.showToast({ title: "勋章已领取 🏅", icon: "success" });
  } catch (e) {
    wx.showToast({ title: e.message || "领取失败", icon: "none" });
  } finally {
    page._claiming = false;
  }
}

async function markDone(page) {
  const g = page.data.goal;
  if (!g || g.status === "done") return;
  const open = openCountOf(page);
  const ok = await new Promise((resolve) => {
    wx.showModal({
      title: "标记完成",
      content: open
        ? `还有 ${open} 个任务没做完，确定现在就把「${g.title}」标记为完成？`
        : `「${g.title}」达成 🎉 完成度会固定为 100%。`,
      confirmText: "完成",
      success: (r) => resolve(!!r.confirm),
      fail: () => resolve(false),
    });
  });
  if (!ok) return;
  try {
    await api.dp.updateGoal(g.id, { status: "done" });
    await page.load();
    // 完成只置状态：勋章由孩子后来在详情页点「领取」才发（完成与领取解绑）
    wx.showToast({ title: "目标达成 🎉", icon: "none" });
  } catch (e) {
    wx.showToast({ title: e.message, icon: "none" });
  }
}

// 重新开启：徽章保留（达成过就是达成过），状态回到进行中继续推进度
async function reopen(page) {
  const g = page.data.goal;
  if (!g || g.status === "active") return;
  try {
    await api.dp.updateGoal(g.id, { status: "active" });
    await page.load();
  } catch (e) {
    wx.showToast({ title: e.message, icon: "none" });
  }
}

// 归档：不删除数据、不撤徽章，只是从「进行中」里挪走
async function archive(page) {
  const g = page.data.goal;
  if (!g) return;
  const ok = await new Promise((resolve) => {
    wx.showModal({
      title: "归档目标",
      content: `归档「${g.title}」？任务和进度都保留，随时可以恢复。`,
      confirmText: "归档",
      success: (r) => resolve(!!r.confirm),
      fail: () => resolve(false),
    });
  });
  if (!ok) return;
  try {
    await api.dp.updateGoal(g.id, { status: "archived" });
    wx.navigateBack();
  } catch (e) {
    wx.showToast({ title: e.message, icon: "none" });
  }
}

// 可选的新父目标：第一项永远是「设为一级目标」，其余按层级缩进。
// 不能选的（自己的子孙、会超过 3 层）直接不出现，避免用户点完才被拒。
function parentOptions(goals, goalId) {
  const opts = [{ id: "", text: "（设为一级目标）" }];
  tree.reparentOptions(goals, goalId).forEach((o) => {
    if (o.ok) opts.push({ id: o.id, text: o.text });
  });
  return opts;
}

async function changeParent(page, e) {
  const opts = page.data.parentOptions || [];
  const hit = opts[Number(e.detail.value)];
  if (!hit) return;
  const g = page.data.goal;
  if ((g.parent_id || "") === hit.id) return;
  if (hit.id === g.id) return;
  const check = tree.canReparent(page._goals || [], g.id, hit.id);
  if (!check.ok) {
    wx.showToast({ title: check.reason, icon: "none" });
    return;
  }
  try {
    // 挂到新父目标末尾，避免 ord 撞车导致顺序随机
    const siblings = (page._goals || []).filter(
      (x) => x && x.id !== g.id && (x.parent_id || "") === hit.id
    );
    await api.dp.updateGoal(g.id, { parent_id: hit.id || null, ord: siblings.length });
    await page.load();
    wx.showToast({ title: hit.id ? "已移动" : "已设为一级目标", icon: "success" });
  } catch (err) {
    wx.showToast({ title: err.message, icon: "none" });
  }
}

module.exports = {
  markDone,
  reopen,
  archive,
  changeParent,
  parentOptions,
  openCountOf,
  claimMedal,
};
