// 计算练习题 · 范围设置区纯逻辑 + UI 接线守卫
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const R = require("../miniprogram/utils/calcRanges.js");
const MP = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "miniprogram");
const src = (rel) => fs.readFileSync(path.join(MP, rel), "utf8");

test("defaultRows：默认开时每行 [1,N]，与老规则等价", () => {
  const rows = R.defaultRows(20, 3);
  assert.deepEqual(rows, [
    { min: "1", max: "20", maxTouched: false },
    { min: "1", max: "20", maxTouched: false },
    { min: "1", max: "20", maxTouched: false },
  ]);
  assert.equal(R.defaultRows(20, 2).length, 2);
  assert.equal(R.defaultRows(20, 4).length, 4);
});

test("resizeRows：步骤切换保留已填行，新增行给默认值", () => {
  let rows = R.defaultRows(20, 2);
  rows = R.setRowField(rows, 1, "min", "5");
  rows = R.resizeRows(rows, 4, 20);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[0], { min: "1", max: "20", maxTouched: false });
  assert.equal(rows[1].min, "5", "已填的值保留");
  assert.equal(rows[2].max, "20", "新增行默认上限跟随 N");
  const back = R.resizeRows(rows, 2, 20);
  assert.equal(back.length, 2);
});

test("syncRowsToN：未手改上限跟随 N，手改过的保留并夹到 [下限,N]", () => {
  let rows = R.defaultRows(20, 2);
  rows[1] = R.setRowField([rows[1]], 0, "max", "12")[0];
  rows = R.syncRowsToN(rows, 10);
  assert.equal(rows[0].max, "10", "未手改 → 跟随新 N");
  assert.equal(rows[1].max, "10", "手改 12 超过新 N → 夹到 N");
  rows = R.syncRowsToN(rows, 50);
  assert.equal(rows[0].max, "50");
  assert.equal(rows[1].max, "10", "手改过的不再跟随 N");
});

test("setRowField：上限一经编辑标记 maxTouched", () => {
  let rows = R.defaultRows(20, 2);
  rows = R.setRowField(rows, 0, "min", "0");
  assert.equal(rows[0].min, "0", "下限允许 0");
  assert.equal(rows[0].maxTouched, false, "改下限不影响上限跟随");
  rows = R.setRowField(rows, 0, "max", "8");
  assert.equal(rows[0].maxTouched, true);
  assert.deepEqual(rows[1], { min: "1", max: "20", maxTouched: false }, "其余行不受影响");
});

test("rowsToRanges：空串下限→0、空串上限→N、min>max 夹紧", () => {
  const rows = [
    { min: "", max: "", maxTouched: false },
    { min: "9", max: "3", maxTouched: true },
    { min: "0", max: "999", maxTouched: true },
  ];
  assert.deepEqual(R.rowsToRanges(rows, 10), [
    { min: 0, max: 10 },
    { min: 9, max: 9 },
    { min: 0, max: 10 },
  ]);
});

test("UI 接线：开关默认开、范围行按步骤渲染、生成时传 ranges 且捕获无解", () => {
  const wxml = src("pages/calc-practice/calc-practice.wxml");
  const js = src("pages/calc-practice/calc-practice.js");
  assert.ok(wxml.includes('checked="{{rangeEnabled}}"'), "开关接线");
  assert.ok(wxml.includes('wx:for="{{rangeRows}}"'), "范围行按步骤数渲染");
  assert.ok(
    wxml.includes('data-field="min"') && wxml.includes('data-field="max"'),
    "上下限输入接线"
  );
  assert.ok(js.includes("rangeEnabled: true"), "默认开");
  assert.ok(js.includes("activeRanges()"), "统一生成范围参数");
  assert.ok(js.includes("genProblems(N, steps, count, kindFilter, ranges)"), "生成时传入范围");
  assert.ok(js.includes("范围过紧"), "无解时给用户提示");
  assert.ok(js.includes('require("../../utils/calcRanges")'), "纯逻辑复用");
});
