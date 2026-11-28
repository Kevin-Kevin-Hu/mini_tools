// 目标批量排期纯逻辑：星期多选、按周几铺日期、截止日截断、1 年保护、预览文案。
import { test } from "node:test";
import assert from "node:assert/strict";
import goalBatch from "../miniprogram/utils/goalBatch.js";

const {
  WEEKDAYS,
  MAX_SPAN_DAYS,
  parseDate,
  fmtDate,
  normCount,
  weekOptions,
  toggleWeek,
  weekLabel,
  planDates,
  preview,
} = goalBatch;

test("星期 chips：周一→周日，value 与 getDay 对齐（0 = 周日）", () => {
  assert.deepEqual(
    WEEKDAYS.map((o) => o.value),
    [1, 2, 3, 4, 5, 6, 0]
  );
  const opts = weekOptions([1, 5]);
  assert.equal(opts[0].on, true, "周一选中");
  assert.equal(opts[4].on, true, "周五选中");
  assert.equal(opts.filter((o) => o.on).length, 2);
});

test("toggleWeek：多选、再点取消、按周一→周日稳定排序", () => {
  assert.deepEqual(toggleWeek([], 1), [1]);
  assert.deepEqual(toggleWeek([1], 3), [1, 3]);
  assert.deepEqual(toggleWeek([1, 3], 1), [3], "再点同一个 = 取消");
  assert.deepEqual(toggleWeek([0, 1], 6), [1, 6, 0], "周日永远排最后");
  assert.deepEqual(toggleWeek([1], 99), [1], "越界不改");
  assert.deepEqual(toggleWeek([1], "3"), [1, 3], "字符串数字也能切换");
  assert.equal(weekLabel([1, 3, 5]), "一、三、五");
});

test("parseDate：拒绝非法日期与非 YYYY-MM-DD，闰年正确", () => {
  assert.equal(parseDate("2026-11-21").getDay(), 6, "2026-11-21 是周六");
  assert.equal(parseDate("2026-02-30"), null, "不存在的日期要拒绝");
  assert.equal(parseDate("2027-02-29"), null, "平年没有 2 月 29");
  assert.ok(parseDate("2028-02-29"), "闰年有 2 月 29");
  assert.equal(parseDate("2026/11/21"), null);
  assert.equal(fmtDate(new Date(2026, 10, 1)), "2026-11-01");
  assert.equal(normCount("30"), 30);
  assert.equal(normCount(-3), 0);
});

test("planDates：每周一三五从周六起排 6 个，首个落在周一，跨月正确", () => {
  const r = planDates({ startDate: "2026-11-21", weekdays: [1, 3, 5], count: 6 });
  assert.deepEqual(r.dates, [
    "2026-11-23",
    "2026-11-25",
    "2026-11-27",
    "2026-11-30",
    "2026-12-02",
    "2026-12-04",
  ]);
  assert.equal(r.planned, 6);
  assert.equal(r.truncated, false);
  assert.equal(r.spanDays, 13);
});

test("planDates：截止日截断，没排满时 truncated 为真", () => {
  const r = planDates({
    startDate: "2026-11-21",
    dueDate: "2026-11-30",
    weekdays: [1, 3, 5],
    count: 6,
  });
  assert.deepEqual(r.dates, ["2026-11-23", "2026-11-25", "2026-11-27", "2026-11-30"]);
  assert.equal(r.planned, 4);
  assert.equal(r.truncated, true);
  assert.equal(r.tooLong, false, "截断是因为截止日，不是 1 年保护");
});

test("planDates：开始日晚于截止日 / 没选星期 / 没设次数都不排", () => {
  const bad = planDates({
    startDate: "2026-12-01",
    dueDate: "2026-11-30",
    weekdays: [1],
    count: 10,
  });
  assert.equal(bad.startAfterDue, true);
  assert.equal(bad.dates.length, 0);
  assert.equal(planDates({ startDate: "2026-11-21", count: 10 }).dates.length, 0);
  assert.equal(planDates({ startDate: "2026-11-21", weekdays: [1] }).dates.length, 0);
});

test("planDates：跨周/跨月/闰日都能排进来", () => {
  const cross = planDates({ startDate: "2026-11-25", weekdays: [3], count: 3 });
  assert.deepEqual(cross.dates, ["2026-11-25", "2026-12-02", "2026-12-09"]);

  const leapDay = parseDate("2028-02-29");
  const leap = planDates({
    startDate: "2028-02-27",
    dueDate: "2028-03-02",
    weekdays: [leapDay.getDay()],
    count: 3,
  });
  assert.ok(leap.dates.includes("2028-02-29"), "闰日不能被跳过");
});

test("planDates：跨度超 1 年提前停，避免一次生成几百个任务", () => {
  const r = planDates({ startDate: "2026-01-01", weekdays: [0], count: 100 });
  assert.equal(r.tooLong, true);
  assert.equal(r.truncated, true);
  assert.ok(r.planned > 40 && r.planned <= 53, `实际排了 ${r.planned} 个`);
  assert.ok(r.spanDays <= MAX_SPAN_DAYS);
});

test("preview：先提示缺项，再给出可读的排期文案", () => {
  assert.ok(preview({ count: 0 }).includes("计划做多少次"));
  assert.ok(preview({ count: 30, weekdays: [] }).includes("每周哪几天"));
  const s = preview({
    title: "口算",
    startDate: "2026-11-21",
    dueDate: "2026-11-30",
    weekdays: [1, 3, 5],
    count: 30,
  });
  assert.ok(s.includes("「口算」"));
  assert.ok(s.includes("每周一、三、五"));
  assert.ok(s.includes("共可排 4 次（计划 30 次）"));
  const tooLong = preview({ startDate: "2026-01-01", weekdays: [0], count: 100 });
  assert.ok(tooLong.includes("跨度超过 1 年"));
});
