// 每日计划 · 复制计划：默认复制到今天；今天已有计划则默认到明天。
// 目标日期可用 picker 改；确认前若目标日已有计划会二次确认。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");

// 取默认目标日期：拉该孩子的计划列表，今天被占了就顺延一天
async function defaultDate(uid) {
  const today = logic.todayStr();
  try {
    const plans = await api.dp.plans(uid);
    if ((plans || []).some((p) => p.plan_date === today)) return logic.addDays(today, 1);
  } catch (_e) {
    /* 拉取失败按今天，后续确认时还会再查一次冲突 */
  }
  return today;
}

async function openPanel(page) {
  if (!page.data.userId || !page.data.planId) return;
  const date = await defaultDate(page.data.userId);
  // 与月历面板互斥，避免两个面板叠在一起把头部撑得过高
  page.setData({ showCopy: true, copyDate: date, showCalendar: false });
}

function onDate(page, e) {
  page.setData({ copyDate: e.detail.value });
}

function cancel(page) {
  page.setData({ showCopy: false });
}

async function confirmCopy(page) {
  const date = page.data.copyDate;
  if (!date) return;
  let plans = [];
  try {
    plans = await api.dp.plans(page.data.userId);
  } catch (_e) {
    /* 查不到冲突也允许复制 */
  }
  if ((plans || []).some((p) => p.plan_date === date)) {
    const ok = await new Promise((r) =>
      wx.showModal({
        title: "目标日期已有计划",
        content: `${date} 已有计划，仍要再复制一份？`,
        success: (x) => r(!!x.confirm),
      })
    );
    if (!ok) return;
  }
  // copyPlan 从数据库读源计划，必须先落库当前编辑，否则复制的是旧任务
  await page.flushAll();
  try {
    await api.dp.copyPlan(page.data.planId, date);
    page.setData({ showCopy: false });
    wx.showToast({ title: `已复制到 ${date}`, icon: "success" });
  } catch (e) {
    wx.showToast({ title: (e && e.message) || "复制失败", icon: "none" });
  }
}

// 页面只留一个通用 handler：WXML 用 data-a 区分动作，避免 dp-editor.js 再涨行数
function action(page, a, value) {
  if (a === "open") return openPanel(page);
  if (a === "date") return onDate(page, { detail: { value } });
  if (a === "cancel") return cancel(page);
  if (a === "confirm") return confirmCopy(page);
  return undefined;
}

module.exports = { openPanel, onDate, cancel, confirmCopy, defaultDate, action };
