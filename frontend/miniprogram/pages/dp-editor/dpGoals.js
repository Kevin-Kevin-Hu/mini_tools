// 每日计划页的目标相关：拉目标树 + 任务卡上的目标标签。
// 独立成文件是为了给 dp-editor.js 腾出 500 行余量（硬约束）。
const api = require("../../utils/api");
const tree = require("../../utils/goalTree");

// 目标名映射：任务卡上显示「🎯 应用题突破」，删任务时提示会影响哪个目标。
// 目标只是附加信息，取不到（比如还没建表）不能影响每日计划本身。
async function load(page, uid) {
  if (!uid) return;
  try {
    const goals = await api.dp.goals(uid);
    const alive = (goals || []).filter((g) => g && g.status !== "archived");
    page._goals = goals || [];
    page._goalTitles = tree.titleMap(goals);
    page.setData({
      sheetGoals: alive.map((g) => ({ id: g.id, title: g.title || "未命名目标" })),
      // picker 的第一项固定是「不关联」：任务默认不属于任何目标
      sheetGoalOptions: [{ id: "", text: "不关联目标" }].concat(
        alive.map((g) => ({ id: g.id, text: g.title || "未命名目标" }))
      ),
    });
    page.refresh();
  } catch (_e) {
    page._goals = [];
    page._goalTitles = {};
    page.setData({ sheetGoals: [], sheetGoalOptions: [{ id: "", text: "不关联目标" }] });
  }
}

// 任务卡上的目标标签：点它直接进目标详情
function openDetail(page, e) {
  const id = e.currentTarget.dataset.gid;
  if (!id) return;
  wx.navigateTo({
    url: `/pages/goal-detail/goal-detail?id=${id}&uid=${page.data.userId || ""}`,
  });
}

module.exports = { load, openDetail };
