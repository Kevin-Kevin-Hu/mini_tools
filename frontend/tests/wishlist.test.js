// 我的心愿单：合并去重 / 状态优先 / 统计 / 分组 的纯逻辑回归
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { ROOT, loadReal } from "./printTestUtils.js";

const wl = loadReal(path.join(ROOT, "utils/wishlist.js"));
const TODAY = "2026-11-14";

const wish = (name, extra = {}) =>
  Object.assign({ id: "w-" + name, name, cost: 20, icon: "🧸", date: TODAY }, extra);
const got = (name, extra = {}) =>
  Object.assign(
    { giftId: "g-" + name, name, cost: 20, icon: "🧸", at: TODAY + "T09:12:00.000Z" },
    extra
  );

test("同一天兑换同一个礼物两次 → 合并成一条并记 ×2", () => {
  const items = wl.mergeWishlist([], [got("贴纸"), got("贴纸")]);
  assert.equal(items.length, 1);
  assert.equal(items[0].got, true);
  assert.equal(items[0].count, 2);
  assert.equal(items[0].gotCount, 2);
  assert.equal(items[0].countText, "×2");
  assert.equal(items[0].costText, "−20 星");
  assert.equal(items[0].timeText, "09:12 兑换");
});

test("同日「想要」+「已得到」→ 状态以已得到优先，历史条数仍保留", () => {
  const items = wl.mergeWishlist([wish("贴纸")], [got("贴纸")]);
  assert.equal(items.length, 1);
  assert.equal(items[0].got, true);
  assert.equal(items[0].wantCount, 1);
  assert.equal(items[0].gotCount, 1);
  assert.equal(items[0].count, 2);
});

test("不同日期的同一礼物不去重，且按日期倒序", () => {
  const items = wl.mergeWishlist(
    [],
    [
      got("冰淇淋", { at: "2026-11-12T08:00:00.000Z" }),
      got("冰淇淋", { at: TODAY + "T10:00:00.000Z" }),
    ]
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].date, TODAY);
  assert.equal(items[1].date, "2026-11-12");
});

test("旧数据无 date / 无 icon 也能展示：归「更早」并回退默认图标", () => {
  const items = wl.mergeWishlist([{ name: "乐高", cost: 60 }], [{ name: "旧礼物", cost: 10 }]);
  assert.equal(items.length, 2);
  assert.ok(items.every((x) => x.icon === wl.FALLBACK_ICON));
  assert.ok(items.every((x) => x.date === ""));
  assert.equal(wl.labelOf("", TODAY), "更早");
  assert.equal(items.filter((x) => !x.got)[0].costText, "60 星");
});

test("已得到条目优先取兑换记录里的图标与价格", () => {
  const items = wl.mergeWishlist(
    [wish("贴纸", { icon: "🌟", cost: 99 })],
    [got("贴纸", { icon: "🎨", cost: 20 })]
  );
  assert.equal(items[0].icon, "🎨");
  assert.equal(items[0].cost, 20);
});

test("summary：想要 / 已得到 / 总数 / 累计花掉的星星", () => {
  const items = wl.mergeWishlist(
    [wish("A"), wish("B", { date: "2026-11-13" })],
    [got("C", { cost: 10 }), got("C", { cost: 10 }), got("D", { cost: 30 })]
  );
  const s = wl.summary(items);
  assert.equal(s.want, 2);
  assert.equal(s.got, 2);
  assert.equal(s.total, 4);
  assert.equal(s.spent, 50); // 10×2 + 30
});

test("filterItems：全部 / 想要 / 已得到", () => {
  const items = wl.mergeWishlist([wish("A")], [got("B")]);
  assert.equal(wl.filterItems(items, "all").length, 2);
  assert.equal(wl.filterItems(items, "want").length, 1);
  assert.equal(wl.filterItems(items, "want")[0].got, false);
  assert.equal(wl.filterItems(items, "got")[0].name, "B");
});

test("groupByDate：今天专属标签、其它按日期、无日期归更早", () => {
  const items = wl.mergeWishlist(
    [{ name: "旧心愿", cost: 5 }],
    [got("今天礼物"), got("昨天礼物", { at: "2026-11-13T08:00:00.000Z" })]
  );
  const groups = wl.groupByDate(items, TODAY);
  assert.equal(groups[0].label, "今天 · 11月14日");
  assert.equal(groups[1].label, "11月13日");
  assert.equal(groups[2].label, "更早");
  assert.equal(
    groups.reduce((n, g) => n + g.items.length, 0),
    3
  );
});

test("脏数据容错：null / 非数组 / 无名称都不抛错", () => {
  // vm 沙箱里的数组跨 realm，deepEqual 会误判 → 用长度断言
  assert.equal(wl.mergeWishlist(null, undefined).length, 0);
  assert.equal(wl.mergeWishlist([null, { cost: 3 }], [{}]).length, 0);
  assert.equal(wl.summary(null).total, 0);
  assert.equal(wl.groupByDate(null, TODAY).length, 0);
});

test("todayStr 返回本地时区的 YYYY-MM-DD", () => {
  assert.match(wl.todayStr(), /^\d{4}-\d{2}-\d{2}$/);
});

test("nowStamp 用本地时区：日期与 todayStr 一致、时间可被 dateOf 解析", () => {
  const s = wl.nowStamp();
  assert.match(s, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
  assert.equal(s.slice(0, 10), wl.todayStr());
  assert.equal(wl.dateOf({ at: s }), wl.todayStr());
  const item = wl.mergeWishlist([], [{ name: "冰淇淋", cost: 10, at: s }])[0];
  assert.equal(item.date, wl.todayStr());
  assert.match(item.timeText, /^\d{2}:\d{2} 兑换$/);
});
