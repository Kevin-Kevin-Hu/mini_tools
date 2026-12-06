// 日期时间组件与跨天展示回归：纯函数 + time-picker 组件行为 + 页面接线守卫。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

const dt = loadReal(path.join(ROOT, "utils/datetime.js"));
const plain = (v) => JSON.parse(JSON.stringify(v));

test("parseDate：严格 YYYY-MM-DD，拒绝 2 月 30 日等脏日期", () => {
  assert.deepEqual(plain(dt.parseDate("2026-12-06")), { y: 2026, mo: 12, d: 6 });
  assert.equal(dt.parseDate("2026-02-30"), null);
  assert.equal(dt.parseDate("2026-13-01"), null);
  assert.equal(dt.parseDate("12-06"), null);
});

test("parseClock / parseValue：兼容 HH:MM 与 YYYY-MM-DD HH:MM", () => {
  assert.deepEqual(plain(dt.parseClock("7:05")), { h: 7, mi: 5 });
  assert.equal(dt.parseClock("24:00"), null);
  assert.equal(dt.parseClock("08:60"), null);
  const full = dt.parseValue("2026-12-05 21:30", "2026-12-06");
  assert.equal(full.date, "2026-12-05");
  assert.equal(full.time, "21:30");
  assert.equal(full.stamp, new Date(2026, 11, 5, 21, 30, 0, 0).getTime());
  const only = dt.parseValue("08:15", "2026-12-06");
  assert.equal(only.date, "2026-12-06", "纯时刻用基准日期");
  assert.equal(only.stamp, new Date(2026, 11, 6, 8, 15, 0, 0).getTime());
});

test("shiftDate：昨天/今天/明天跨月跨年都对", () => {
  assert.equal(dt.shiftDate("2026-12-01", -1), "2026-11-30");
  assert.equal(dt.shiftDate("2026-12-31", 1), "2027-01-01");
  assert.equal(dt.shiftDate("2024-03-01", -1), "2024-02-29", "闰年");
  assert.equal(dt.shiftDate("脏数据", 1), "");
});

test("fmtStamp：同日只显示时刻，跨天带月日", () => {
  const at = new Date(2026, 11, 5, 21, 30, 0, 0).getTime();
  assert.equal(dt.fmtStamp(at, "2026-12-05"), "21:30", "同日保持老习惯");
  assert.equal(dt.fmtStamp(at, "2026-12-06"), "12-05 21:30", "跨天要带日期");
  assert.equal(dt.fmtStamp(at, ""), "21:30", "无基准日期时退化为时刻");
  assert.equal(dt.fmtStamp(0, "2026-12-06"), "--:--");
});

// ---- time-picker 组件（withDate 路径）----

function loadPicker(withDate, value, baseDate) {
  let opts = null;
  const toasts = [];
  const picker = loadReal(
    path.join(ROOT, "components/time-picker/index.js"),
    {},
    {
      Component: (o) => {
        opts = o;
      },
      wx: { showToast: (o) => toasts.push(o.title) },
    }
  );
  assert.ok(picker && opts, "组件应被 Component() 注册");
  const events = [];
  const inst = {
    data: {
      ...plain(opts.data),
      withDate,
      value,
      baseDate,
      visible: true,
      title: "设置开始时间",
    },
    setData(patch) {
      Object.assign(this.data, patch);
    },
    triggerEvent(name, detail) {
      events.push({ name, detail: detail === undefined ? undefined : plain(detail) });
    },
  };
  // 直接挂到 opts.methods 上，测真实处理函数而非替身
  for (const k of Object.keys(opts.methods)) inst[k] = opts.methods[k].bind(inst);
  opts.lifetimes.attached.call(inst);
  if (opts.observers["visible, value, baseDate"]) {
    opts.observers["visible, value, baseDate"].call(inst, true, value);
  }
  return { inst, events, toasts };
}

test("time-picker：withDate 确定时回传完整日期时间戳", () => {
  const { inst, events } = loadPicker(true, "2026-12-05 21:30", "2026-12-06");
  assert.deepEqual(plain(inst.data.idx), [21, 30], "打开时按 value 定位时分");
  assert.equal(inst.data.date, "2026-12-05");
  inst.onConfirm();
  assert.equal(events.length, 1);
  assert.equal(events[0].name, "change");
  assert.equal(events[0].detail.value, "2026-12-05 21:30");
  assert.equal(events[0].detail.stamp, new Date(2026, 11, 5, 21, 30, 0, 0).getTime());
});

test("time-picker：快捷昨天/计划当天/明天以 baseDate 为基准", () => {
  const { inst, events } = loadPicker(true, "08:00", "2026-12-06");
  assert.equal(inst.data.date, "2026-12-06", "纯时刻用计划日期");
  inst.onQuick({ currentTarget: { dataset: { delta: "-1" } } });
  assert.equal(inst.data.date, "2026-12-05");
  inst.onQuick({ currentTarget: { dataset: { delta: "1" } } });
  assert.equal(inst.data.date, "2026-12-07");
  inst.onQuick({ currentTarget: { dataset: { delta: "0" } } });
  inst.onConfirm();
  assert.equal(events[0].detail.date, "2026-12-06");
});

test("time-picker：关闭 withDate 时仍是老行为（纯 HH:MM）", () => {
  const { inst, events } = loadPicker(false, "07:00", "2026-12-06");
  inst.onConfirm();
  assert.equal(events[0].detail.value, "07:00");
  assert.equal(events[0].detail.stamp, undefined, "老用法不产生日期时间戳");
  inst.onCancel();
  assert.equal(events[1].name, "cancel");
});

test("页面接线：任务页用 time-picker 编辑时间，不再手输 HH:MM", () => {
  const wxml = fs.readFileSync(path.join(ROOT, "pages/dp-editor/dp-editor.wxml"), "utf8");
  assert.match(
    wxml,
    /<time-picker[\s\S]*?with-date="\{\{true\}\}"[\s\S]*?bind:change="onTimePicked"/
  );
  assert.ok(wxml.includes('bind:cancel="onTimeCancel"'));
  const timing = fs.readFileSync(path.join(ROOT, "pages/dp-editor/dpTiming.js"), "utf8");
  assert.ok(!timing.includes("showModal"), "时间编辑不能再走手输弹窗");
  assert.ok(timing.includes("triggerEvent") === false, "页面层不该直接发组件事件");
  const comp = fs.readFileSync(path.join(ROOT, "components/time-picker/index.wxml"), "utf8");
  assert.ok(comp.includes('mode="date"'), "日期用微信原生 date picker");
  assert.ok(comp.includes('data-delta="-1"'));
  assert.ok(comp.includes('data-delta="1"'));
  const json = fs.readFileSync(path.join(ROOT, "pages/dp-editor/dp-editor.json"), "utf8");
  assert.ok(json.includes("time-picker"), "组件必须注册");
});
