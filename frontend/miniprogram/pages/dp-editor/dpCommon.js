// 每日计划 · 常用任务管理面板（展开/新增/删除）。
// 标题输入框同样避开 IME 受控重渲染问题：输入只暂存草稿，失焦或点「添加」时提交。
const api = require("../../utils/api");

// 拉常用任务列表（失败不阻塞任务编辑）
async function load(page) {
  try {
    const common = await api.dp.commonTasks(page.data.userId || (page.data.plan || {}).user_id);
    page.setData({ common });
  } catch (_e) {
    /* 忽略 */
  }
}

function toggle(page) {
  page.setData({ showCommon: !page.data.showCommon });
}

function onTitleInput(page, e) {
  page._commonTitleDraft = e.detail.value;
}

function onTitleBlur(page, e) {
  const v = e.detail.value;
  page._commonTitleDraft = undefined;
  if (v !== page.data.commonTitle) page.setData({ commonTitle: v });
}

function onDur(page, e) {
  page.setData({ commonDur: e.detail.value });
}

async function add(page) {
  if (page._commonTitleDraft !== undefined) {
    page.setData({ commonTitle: page._commonTitleDraft });
    page._commonTitleDraft = undefined;
  }
  const title = (page.data.commonTitle || "").trim();
  if (!title) return wx.showToast({ title: "先填标题", icon: "none" });
  const c = await api.dp.createCommon({
    title,
    detail: "",
    duration_min: page.data.commonDur,
    kind: "task",
  });
  page.setData({ common: [...page.data.common, c], commonTitle: "" });
}

async function remove(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  const c = page.data.common[i];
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

module.exports = { load, toggle, onTitleInput, onTitleBlur, onDur, add, remove };
