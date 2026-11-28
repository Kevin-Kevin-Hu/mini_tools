// 目标详情 · 勋章绑定：从 meta.medals 目录里选一枚，快照写进 goals.data.medal。
// 与「领取」解绑：这里只改绑定，领取走 gdLifecycle.claimMedal。
// ⚠️ 已领取的勋章不许改绑/解绑：badges 里存的是领取时的快照，改绑会让
//    详情页「已领取」和勋章墙上的那枚对不上。
const api = require("../../utils/api");
const medals = require("../../utils/medals");

function locked(page) {
  if (!page.data.badgeClaimed) return false;
  wx.showToast({ title: "已领取的勋章不能更换", icon: "none" });
  return true;
}

function togglePicker(page) {
  if (locked(page)) return;
  page.setData({ showMedalPicker: !page.data.showMedalPicker });
}

function closePicker(page) {
  page.setData({ showMedalPicker: false });
}

// 选中一枚：保留 goals.data 里的其他字段，只覆盖 medal
async function pick(page, e) {
  if (locked(page)) return;
  const id = String((e.currentTarget && e.currentTarget.dataset.id) || "");
  const hit = (page.data.medalList || []).filter((m) => m && m.id === id)[0];
  const medal = medals.bindMedal(hit);
  if (!medal) return;
  const data = Object.assign({}, (page.data.goal && page.data.goal.data) || {}, { medal });
  try {
    await api.dp.updateGoal(page.data.goalId, { data });
    page.setData({ showMedalPicker: false });
    await page.load();
    wx.showToast({ title: "勋章已绑定", icon: "success" });
  } catch (err) {
    wx.showToast({ title: err.message, icon: "none" });
  }
}

// 解绑：medal 置空；不动 badges（没领就没有任何记录，已领在 locked 里挡掉）
async function clear(page) {
  if (locked(page)) return;
  const data = Object.assign({}, (page.data.goal && page.data.goal.data) || {}, { medal: null });
  try {
    await api.dp.updateGoal(page.data.goalId, { data });
    page.setData({ showMedalPicker: false });
    await page.load();
    wx.showToast({ title: "已取消绑定", icon: "none" });
  } catch (err) {
    wx.showToast({ title: err.message, icon: "none" });
  }
}

module.exports = { togglePicker, closePicker, pick, clear };
