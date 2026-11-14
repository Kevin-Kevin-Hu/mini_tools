// 每日计划 · 星星余额：只读展示 + 本地乐观显示。
//
// ⚠️ 本模块不再写数据库。child_users.meta.stars 是 star_ledger 账本的派生缓存，
// 只允许数据库函数 apply_star_event / redeem_gift 在单个事务里改。此前
// 「applyDelta → 400ms 防抖整份 meta 覆盖」与任务状态落库是两个独立请求，
// 撤销完成时会留下「状态回滚、余额没回滚」的偏差（实测多 2 颗）。
//
// 现在：积分变动一律经 page.applyStarEvent() / api.dp.redeemGift() 发起，
// 成功回调里用 RPC 返回的 balance 刷新显示；失败时由页面重拉云端真相。
const api = require("../../utils/api");
const ledger = require("../../utils/starLedger");

async function load(page) {
  if (!page.data.userId) return;
  try {
    const meta = await api.dp.getChildMeta(page.data.userId);
    page._meta = meta || {};
    page.setData({ stars: ledger.balanceOf(page._meta) });
  } catch (_e) {
    // 读失败保留当前显示，不写 0 覆盖
  }
}

// 只改本地显示（乐观）。真正余额以 RPC 返回的 balance 为准。
function applyDelta(page, delta) {
  if (!delta) return;
  page.setData({ stars: Math.max(0, (page.data.stars || 0) + delta) });
}

function showBalance(page, balance) {
  if (typeof balance !== "number") return;
  const b = Math.max(0, balance);
  page.setData({ stars: b });
  if (page._meta) page._meta.stars = b;
}

// 兼容旧调用点：无 IO（stars 不再由前端落库）
function save() {
  return Promise.resolve();
}
function stopTimers() {}

module.exports = { load, applyDelta, showBalance, save, stopTimers };
