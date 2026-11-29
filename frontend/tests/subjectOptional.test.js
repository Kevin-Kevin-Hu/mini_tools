// 科目「可选 + 运动 + 点选取消」的回归守卫（2026-11-29）：
//   ① 科目选填，但没有「不设」按钮：再点一次已选科目即清空（存空串）
//   ② 科目新增「运动」
//   ③ 统计卡按科目动态出行，未选科目的任务归「未分类」
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}
function load(file, stubs = {}, g = {}) {
  return loadReal(path.join(ROOT, file), stubs, g);
}

const g = {
  wx: {
    showModal: (o) => o.success && o.success({ confirm: false }),
    showToast: () => {},
    vibrateShort: () => {},
  },
};

const timing = load("utils/taskTiming.js");
const sheet = load("pages/dp-editor/dpSheet.js", {}, g);
const taskOps = load("pages/goal-detail/gdTasks.js", {}, g);

function makePage(tasks) {
  return {
    data: {
      tasks,
      sheetOpen: false,
      sheetIsNew: false,
      sheetIndex: -1,
      sheet: {},
      sheetTiming: {},
      sheetGoals: [],
      subj: "",
      subjChips: [],
    },
    _goalTitles: {},
    setData(patch) {
      Object.assign(this.data, patch);
    },
  };
}

function task(patch = {}) {
  return {
    kind: "task",
    title: "预习",
    duration_min: 30,
    reward: 1,
    subject: "语文",
    icon: "📖",
    tid: "t1",
    ...timing.freshFields(),
    ...patch,
  };
}

function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

test("浮层：科目 chips 只有 4 个科目，没有「不设」，选中态跟着当前科目", () => {
  const p = makePage([task({ subject: "运动" })]);
  sheet.openPanel(p, 0);
  const chips = p.data.sheet.subjectChips;
  // 跨 vm realm 的数组原型不同，deepEqual 会误判，先 JSON 规整
  assert.deepEqual(plain(chips.map((c) => c.label)), ["语文", "数学", "英语", "运动"]);
  assert.equal(chips[3].on, true, "运动高亮");
  assert.equal(chips.filter((c) => c.on).length, 1);
});

test("浮层：再点一次已选科目就清空（存空串，不是 undefined）", () => {
  const p = makePage([task({ subject: "数学" })]);
  sheet.openPanel(p, 0);
  sheet.onSubject(p, { currentTarget: { dataset: { s: "数学" } } });
  assert.equal(p.data.sheet.subject, "");
  assert.equal(p._sheet.subject, "", "草稿也同步清空");
  assert.equal(p.data.sheet.subjectChips.filter((c) => c.on).length, 0, "没有按钮高亮");
});

test("浮层：点别的科目换选，非法科目值被拒绝", () => {
  const p = makePage([task({ subject: "语文" })]);
  sheet.openPanel(p, 0);
  sheet.onSubject(p, { currentTarget: { dataset: { s: "运动" } } });
  assert.equal(p.data.sheet.subject, "运动");
  sheet.onSubject(p, { currentTarget: { dataset: { s: "物理" } } });
  assert.equal(p.data.sheet.subject, "运动", "非法值不改原值");
});

test("目标详情：科目 chips 同样没有「不设」，再点一次取消", () => {
  const p = makePage([]);
  p.data.subj = "英语";
  taskOps.pickSubj(p, { currentTarget: { dataset: { s: "英语" } } });
  assert.equal(p.data.subj, "");
  assert.equal(p.data.subjChips.length, 4);
  assert.equal(p.data.subjChips.filter((c) => c.on).length, 0);
  taskOps.pickSubj(p, { currentTarget: { dataset: { s: "运动" } } });
  assert.equal(p.data.subj, "运动");
  assert.equal(p.data.subjChips[3].on, true);
});

test("WXML 接线：两处科目都是 chips，且不再出现「不设」按钮", () => {
  const editor = src("pages/dp-editor/dp-editor.wxml");
  assert.ok(editor.includes('wx:for="{{sheet.subjectChips}}"'), "浮层科目走 chips");
  assert.ok(editor.includes("科目（选填）"), "标明选填");
  assert.ok(!editor.includes('wx:for="{{subjects}}"'), "不再用页面级科目表");
  assert.ok(editor.includes("再点一次已选科目即可取消"), "有取消说明");
  assert.ok(!editor.includes("不设"), "浮层不再有「不设」按钮");

  const goal = src("pages/goal-detail/goal-detail.wxml");
  assert.ok(goal.includes('wx:for="{{subjChips}}"'), "目标页科目走 chips");
  assert.ok(goal.includes("科目（选填）"));

  // chips 由纯逻辑生成，UI 不该自己写死科目清单
  const sheetJs = src("pages/dp-editor/dpSheet.js");
  assert.ok(sheetJs.includes("logic.subjectChips(t.subject)"), "chips 由纯逻辑生成");
  assert.ok(sheetJs.includes("logic.toggleSubject"), "点选取消走统一开关");

  const gdJs = src("pages/goal-detail/gdTasks.js");
  assert.ok(gdJs.includes("logic.toggleSubject"), "目标页同样走统一开关");
});
