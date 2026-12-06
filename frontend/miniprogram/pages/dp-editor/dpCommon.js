// 每日计划 · 常用任务管理面板（展开 / 编辑 / 删除）。
// 模板的新增与编辑都复用任务编辑浮层（dpSheet 的 common 模式），
// 这样科目 / 图标 / 星星 / 分类 / 预计时长都能一次设好，插入当天任务时自动带入。
const api = require("../../utils/api");
const sheet = require("./dpSheet");

// 老数据没有新字段时给展示兜底，避免列表里出现空白图标 / 空科目
function normalize(c) {
  return {
    ...c,
    subject: c.subject || "",
    icon: c.icon || "🌟",
    reward: c.reward === undefined || c.reward === null ? 1 : c.reward,
    category: c.category || "学习",
    goal_id: c.goal_id || "",
  };
}

// 拉常用任务列表（失败不阻塞任务编辑）
async function load(page) {
  const uid = page.data.userId;
  // 没有明确孩子就清空列表，绝不调用 api（api 侧无 uid 会返回空，这里再兜一层）
  if (!uid) {
    page.setData({ common: [] });
    return;
  }
  try {
    const common = await api.dp.commonTasks(uid);
    page.setData({ common: (common || []).map(normalize) });
  } catch (_e) {
    /* 忽略 */
  }
}

function toggle(page) {
  page.setData({ showCommon: !page.data.showCommon });
}

// 新增 / 编辑都只打开草稿浮层；真正落库在浮层点「保存」时发生。
function add(page) {
  sheet.addCommonAndOpen(page);
}

function edit(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  if (!(i >= 0 && i < (page.data.common || []).length)) return;
  sheet.openCommon(page, i);
}

async function remove(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  const c = page.data.common[i];
  if (!c) return;
  const ok = await new Promise((r) =>
    wx.showModal({
      title: "确认",
      content: `删除常用任务「${c.title}」？`,
      success: (x) => r(!!x.confirm),
    })
  );
  if (!ok) return;
  await api.dp.deleteCommon(c.id);
  page.setData({ common: page.data.common.filter((_, x) => x !== i) });
}

module.exports = { load, toggle, add, edit, remove };
