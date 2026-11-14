// 每日计划头部（dpHeader.js）的日期条组装与标题文案单测。
// 用真实模块 + 桩掉 utils/api（模块顶层就会 require，避免拉起云 SDK 里的 wx）。
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { ROOT, loadReal } from "./printTestUtils.js";

const header = loadReal(path.join(ROOT, "pages/dp-editor/dpHeader.js"), {
  "utils/api": { dp: {} },
});

const plan = (date, tasks) => ({ id: date, plan_date: date, tasks });
const done = (n, d) =>
  Array.from({ length: n }, (_, i) => ({ title: `t${i}`, done: i < d ? 1 : 0 }));

test("buildWeek：7 天、周一起、今天用「今天」代替星期", () => {
  const week = header.buildWeek({}, "2026-11-14", "2026-11-14");
  assert.equal(week.length, 7);
  assert.equal(week[0].date, "2026-11-09");
  assert.equal(week[0].dayNum, "9");
  assert.equal(week[0].label, "周一");
  // 11-14 既是今天也是当前查看的一天
  const cur = week[5];
  assert.equal(cur.date, "2026-11-14");
  assert.equal(cur.label, "今天");
  assert.match(cur.cls, /cur/);
  assert.doesNotMatch(cur.cls, /today/); // cur 优先，不重复上色
});

test("buildWeek：有计划显示小圆点，全部完成换成 ✓（不再显示圆点）", () => {
  const plans = {
    "2026-11-10": plan("2026-11-10", done(3, 1)),
    "2026-11-11": plan("2026-11-11", done(3, 3)),
  };
  const week = header.buildWeek(plans, "2026-11-14", "2026-11-14");
  const partly = week[1];
  assert.equal(partly.hasPlan, true);
  assert.equal(partly.allDone, false);
  assert.equal(partly.showDot, true);
  const full = week[2];
  assert.equal(full.allDone, true);
  assert.equal(full.showDot, false);
  assert.match(full.cls, /full/);
  // 空计划（没任务）不算「全部完成」，否则会误打 ✓
  const empty = header.buildWeek(
    { "2026-11-12": plan("2026-11-12", []) },
    "2026-11-14",
    "2026-11-14"
  );
  assert.equal(empty[3].allDone, false);
});

test("buildWeek：今天不是当前查看的一天时用 today 上色；过去且无计划置灰", () => {
  const week = header.buildWeek({}, "2026-11-20", "2026-11-14");
  // 2026-11-20 是周五，所在周 11-16 → 11-22；今天是 11-14，不在本周
  assert.equal(week[0].date, "2026-11-16");
  assert.ok(week.every((d) => !d.cls.includes("today")));
  // 前一天（11-12）在这周里且没计划 → past
  const past = header
    .buildWeek({}, "2026-11-14", "2026-11-14")
    .filter((d) => d.date < "2026-11-14");
  assert.ok(past.length > 0 && past.every((d) => d.cls.includes("past")));
});

test("dateTextOf：11月14日 周六", () => {
  assert.equal(header.dateTextOf("2026-11-14"), "11月14日 周六");
  assert.equal(header.dateTextOf("2026-01-05"), "1月5日 周一");
});

test("buildDateStrip：以当前查看日为中心的连续日期，中心格标 cur", () => {
  const s = header.buildDateStrip({}, "2026-11-14", "2026-11-14", 3);
  assert.equal(s.length, 7);
  assert.equal(s[0].date, "2026-11-11");
  assert.equal(s[3].date, "2026-11-14");
  assert.match(s[3].cls, /cur/);
  assert.equal(s[6].date, "2026-11-17");
});

test("stripScrollLeft：中心索引滚到正数偏移，索引 0 不产生负偏移", () => {
  assert.ok(header.stripScrollLeft(14) > 0);
  assert.equal(header.stripScrollLeft(0), 0);
});

test("monthCells：2026年11月为周一起的 42 格，含上下月补位与今天/当前日标记", () => {
  const c = header.monthCells(2026, 11, "2026-11-14", "2026-11-14", {});
  assert.equal(c.length, 42);
  assert.equal(c.length % 7, 0);
  assert.equal(c[0].date, "2026-10-26"); // 11/1 是周日，周一开头需补 6 天
  assert.equal(c[0].inMonth, false);
  const cur = c.filter((x) => x.date === "2026-11-14")[0];
  assert.equal(cur.isCur, true);
  assert.equal(cur.isToday, true);
  assert.equal(cur.inMonth, true);
});

test("monthCells：有计划的日子打点，任务全完成标 done", () => {
  const plans = {
    "2026-11-10": plan("2026-11-10", done(2, 1)),
    "2026-11-11": plan("2026-11-11", done(2, 2)),
  };
  const c = header.monthCells(2026, 11, "2026-11-14", "2026-11-14", plans);
  const partly = c.filter((x) => x.date === "2026-11-10")[0];
  const full = c.filter((x) => x.date === "2026-11-11")[0];
  assert.equal(partly.hasPlan, true);
  assert.equal(partly.allDone, false);
  assert.equal(full.allDone, true);
});
