// 孩子个人主页：统计卡 + 连续打卡 + 头像兜底（纯函数）。
import { test } from "node:test";
import assert from "node:assert/strict";
import home from "../miniprogram/utils/childHome.js";

test("stats：星星是账本缓存只读，礼物=想要+已兑，勋章=已领数", () => {
  const s = home.stats({
    stars: 28.6,
    wishes: [{ name: "a" }, { name: "b" }],
    redeemed: [{ name: "c" }],
    badges: [{ goalId: "g1" }, { goalId: "g2" }],
  });
  assert.deepEqual(s, { stars: 29, gifts: 3, wishes: 2, redeemed: 1, badges: 2 });
  assert.deepEqual(home.stats(null), {
    stars: 0,
    gifts: 0,
    wishes: 0,
    redeemed: 0,
    badges: 0,
  });
  assert.equal(home.stats({ stars: -5 }).stars, 0, "负数不为负");
});

test("streak：今天没打卡从昨天续，断一天就归零", () => {
  const flags = (dates) => dates.map((d) => ({ plan_date: d, tasks: [{ status: "done" }] }));
  const days = ["2026-11-25", "2026-11-26", "2026-11-27"];
  assert.equal(home.streak(flags(days), "2026-11-27"), 3);
  // 今天还没开始，从昨天往前算，不因早晨清零
  assert.equal(home.streak(flags(["2026-11-25", "2026-11-26"]), "2026-11-27"), 2);
  // 中间断一天（缺 25）→ 26/27 连续 2 天
  assert.equal(home.streak(flags(["2026-11-26", "2026-11-27"]), "2026-11-27"), 2);
  assert.equal(home.streak(flags(["2026-11-25", "2026-11-27"]), "2026-11-27"), 1);
  assert.equal(home.streak([], "2026-11-27"), 0);
});

test("只有计划没完成任务不算打卡", () => {
  const flags = [
    { plan_date: "2026-11-27", tasks: [{ status: "pending" }] },
    { plan_date: "2026-11-26", tasks: [{ status: "done" }] },
  ];
  assert.equal(home.streak(flags, "2026-11-27"), 1, "今天只有待办 → 从昨天算 1 天");
});

test("avatarOf：meta.avatar 优先，否则取名字首字（按码点，emoji 不裂）", () => {
  assert.equal(home.avatarOf({ avatar: "🐰" }, "琪琪"), "🐰");
  assert.equal(home.avatarOf({}, "琪琪"), "琪");
  assert.equal(home.avatarOf(null, ""), "孩");
});
