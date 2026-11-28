// 孩子个人主页的数据组装（纯函数）：星星 / 礼物 / 勋章统计 + 连续打卡天数。
// 数据来自 child_users.meta 与 planDayFlags，不落库、不依赖小程序宿主，方便单测。
function arr(v) {
  return Array.isArray(v) ? v : [];
}

// 三个统计卡：星星只认 meta.stars（账本派生缓存，前端绝不写）；
// 礼物 = 想要的 + 已兑换；勋章 = 已领取的 badges 数。
function stats(meta) {
  const m = meta || {};
  return {
    stars: Math.max(0, Math.round(Number(m.stars) || 0)),
    gifts: arr(m.wishes).length + arr(m.redeemed).length,
    wishes: arr(m.wishes).length,
    redeemed: arr(m.redeemed).length,
    badges: arr(m.badges).length,
  };
}

// 连续打卡天数：从「今天」往前数，某天算打卡 = 那天有计划且至少一个任务完成。
// flags 是 planDayFlags 的返回（每项 {plan_date, tasks:[{status}]}）。
// 今天还没开始不算断——从昨天续上（否则每天一早连续数就清零，很挫伤）。
function streak(flags, today) {
  if (!today) return 0;
  const done = {};
  arr(flags).forEach((p) => {
    if (p && p.plan_date && arr(p.tasks).some((t) => t && t.status === "done")) {
      done[p.plan_date] = true;
    }
  });
  const shift = (date, delta) => {
    const parts = String(date).split("-").map(Number);
    const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + delta));
    return (
      d.getUTCFullYear() +
      "-" +
      String(d.getUTCMonth() + 1).padStart(2, "0") +
      "-" +
      String(d.getUTCDate()).padStart(2, "0")
    );
  };
  let cursor = done[today] ? today : shift(today, -1);
  let n = 0;
  while (done[cursor]) {
    n += 1;
    cursor = shift(cursor, -1);
  }
  return n;
}

// 头像兜底：meta.avatar 优先，否则取名字首字
function avatarOf(meta, name) {
  const a = meta && meta.avatar;
  if (a) return a;
  const n = String(name || "").trim();
  return n ? Array.from(n)[0] : "孩";
}

module.exports = { stats, streak, avatarOf };
