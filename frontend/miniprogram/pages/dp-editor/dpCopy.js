// 每日计划 · 复制计划：默认复制到今天；今天已有计划则默认到明天。
// 目标日期可用 picker 改；确认前若目标日已有计划会二次确认。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");

// 取默认目标日期：今天已经有计划就顺延一天。
// 只探「这一天有没有任务」（limit 1），不再全量拉这个孩子所有天的任务正文。
async function defaultDate(uid) {
  const today = logic.todayStr();
  try {
    const hit = await api.dp.planIdByDate(uid, today);
    if (hit) return logic.addDays(today, 1);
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
  let occupied = null;
  try {
    occupied = await api.dp.planIdByDate(page.data.userId, date);
  } catch (_e) {
    /* 查不到冲突也允许复制 */
  }
  if (occupied) {
    const ok = await new Promise((r) =>
      wx.showModal({
        title: "目标日期已有计划",
        content: `${date} 已有计划，仍要再复制一份？`,
        success: (x) => r(!!x.confirm),
      })
    );
    if (!ok) return;
  }
  // 每条编辑在操作时已即时落库，数据库就是最新状态，copyPlan 直接读即可。
  try {
    await api.dp.copyPlan(page.data.userId, page.data.planId, date);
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
