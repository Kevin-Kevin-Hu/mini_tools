// ============================================================
// 积分账本 · 纯逻辑（可单测）
//
// 真正的写入在数据库函数里：apply_star_event / redeem_gift 用
// SECURITY INVOKER + SELECT ... FOR UPDATE 行锁，把「任务状态事件 +
// 积分流水 + 余额」放进同一个事务，并按 event_id 幂等。前端不再
// 直接写 child_users.meta.stars，也不再自己算余额后防抖覆盖。
//
// 本模块只负责：生成稳定的幂等键、解释 RPC 返回、对账。
// ============================================================

// 任务事件幂等键：tid + 事件类型 + 事件自带的 nonce。
// nonce 由 store.nonce() 在状态转换时生成并写进 task.events，重试时
// 复用同一个 payload，数据库侧 ON CONFLICT 检查保证不重复加扣。
function eventIdOf(tid, ev) {
  const type = (ev && ev.type) || "event";
  const nonce = (ev && ev.nonce) || (ev && ev.at ? String(ev.at) : "");
  return `task:${tid || ""}:${type}:${nonce}`;
}

// 改已完成任务奖励的补差额：带上 from/to 和一次生成的 nonce，重试复用。
function adjustIdOf(tid, from, to, nonce) {
  return `adjust:${tid}:${from}:${to}:${nonce}`;
}

function redeemIdOf(giftId, nonce) {
  return `redeem:${giftId}:${nonce}`;
}

// kind 只用于流水分类/展示；delta=0 的状态事件也记一条，便于追溯。
function kindOf(_action, delta) {
  if (delta > 0) return "earn";
  if (delta < 0) return "undo";
  return "event";
}

function balanceOf(meta) {
  return Math.max(0, Math.round(Number(meta && meta.stars) || 0));
}

function sumOf(rows) {
  return (rows || []).reduce((s, r) => s + (Number(r && r.delta) || 0), 0);
}

// 对账：账本合计应与派生缓存 stars 一致。不一致时 diff 就是待查的偏差。
function reconcile(rows, meta) {
  const expected = Math.max(0, sumOf(rows));
  const actual = balanceOf(meta);
  return { expected, actual, diff: actual - expected, balanced: expected === actual };
}

// RPC 返回统一解释：{ balance, applied, reason }
// redeemed 是服务端 append 后的完整兑换记录数组（redeem_gift 才会带），
// 交给调用方同步本地快照，免得自己拼一份和云端对不上。
function resultOf(res) {
  const r = res || {};
  return {
    balance: typeof r.balance === "number" ? r.balance : null,
    applied: !!r.applied,
    reason: r.reason || "",
    redeemed: Array.isArray(r.redeemed) ? r.redeemed : null,
  };
}

module.exports = {
  eventIdOf,
  adjustIdOf,
  redeemIdOf,
  kindOf,
  balanceOf,
  sumOf,
  reconcile,
  resultOf,
};
