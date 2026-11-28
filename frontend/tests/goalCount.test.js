// 「计划做多少次」预置点选：选项渲染 + 再点取消回「不限」。
import { test } from "node:test";
import assert from "node:assert/strict";
import goalCount from "../miniprogram/utils/goalCount.js";

const { COUNT_PRESETS, norm, options, pick } = goalCount;

test("预置数字符合产品给定集合，首项恒为「不限」0", () => {
  assert.deepEqual(COUNT_PRESETS, [10, 20, 30, 50, 100]);
  const opts = options(0);
  assert.equal(opts[0].value, 0);
  assert.equal(opts[0].label, "不限");
  assert.equal(opts[0].on, true, "默认选不限");
  assert.deepEqual(
    opts.slice(1).map((o) => o.value),
    COUNT_PRESETS
  );
});

test("options：按当前值高亮，未命中预置（自定义旧数据）不高亮任何数字", () => {
  const opts = options(30);
  assert.equal(opts.filter((o) => o.on).length, 1);
  assert.equal(opts.filter((o) => o.on)[0].value, 30);
  const odd = options(37);
  assert.equal(odd.filter((o) => o.on).length, 0, "旧数据非预置值不误标");
});

test("pick：点新值选中，再点同一个取消回不限", () => {
  assert.equal(pick(0, 50), 50, "从未限里点 50 = 选中 50");
  assert.equal(pick(50, 50), 0, "再点 50 = 取消回不限");
  assert.equal(pick(10, 20), 20, "换一个数字直接改");
  assert.equal(pick(0, 0), 0, "点不限保持不限");
});

test("norm：负数/小数/脏数据归一到非负整数，0 = 不限", () => {
  assert.equal(norm(-5), 0);
  assert.equal(norm(20.6), 21);
  assert.equal(norm("abc"), 0);
  assert.equal(norm(null), 0);
  assert.equal(norm("30"), 30);
});
