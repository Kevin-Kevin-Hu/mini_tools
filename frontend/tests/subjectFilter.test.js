// 任务列表上方「科目切换按钮」的回归守卫（2026-11-29）：
//   ① 没有「全部」按钮；单选开关：点一个自动取消上一个，再点当前已选的取消
//   ② 筛选只切显示，不动 tasks 数组下标（编辑/删除/拖动仍打在同一条任务上）
//   ③ 拖动只交换可见卡片，hidden 的卡片不会被拖走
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
    showToast: () => {},
    vibrateShort: () => {},
  },
};

const logic = load("utils/dailyPlanLogic.js");
const timing = load("utils/taskTiming.js");
const tm = load("pages/dp-editor/dpTiming.js", { dpHeader: { renderWeek: () => {} } }, g);

function task(patch = {}) {
  return {
    kind: "task",
    title: "练习",
    duration_min: 30,
    reward: 1,
    subject: "",
    icon: "🌟",
    tid: "t1",
    ...timing.freshFields(),
    ...patch,
  };
}

function makePage(tasks, subjectFilters) {
  return {
    data: {
      tasks,
      view: [],
      plan: { plan_date: "2026-11-29" },
      subjectFilters: subjectFilters || [],
    },
    _goalTitles: {},
    setData(patch) {
      Object.assign(this.data, patch);
    },
    refresh() {},
    persistOrder() {},
  };
}

function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

test("科目按钮：4 科 + 未分类（没有「全部」），数量按当天任务算", () => {
  const tasks = [
    task({ tid: "a", subject: "语文" }),
    task({ tid: "b", subject: "语文" }),
    task({ tid: "c", subject: "数学" }),
    task({ tid: "d", subject: "" }),
    { kind: "meal", title: "午餐", tid: "e" },
  ];
  const chips = logic.subjectFilterOptions(tasks, []);
  assert.deepEqual(plain(chips.map((c) => c.label)), ["语文", "数学", "英语", "运动", "未分类"]);
  assert.deepEqual(plain(chips.map((c) => c.count)), [2, 1, 0, 0, 2]);
  assert.equal(chips.filter((c) => c.on).length, 0, "没选时没有任何按钮高亮（默认显示全部）");

  const one = logic.subjectFilterOptions(tasks, ["数学"]);
  assert.equal(one[1].on, true);
  assert.equal(one.filter((c) => c.on).length, 1, "同一时刻最多一个高亮");
});

test("单选开关：点新按钮换选，点已选按钮取消，脏值不改选中", () => {
  let sel = [];
  sel = logic.toggleSubjectFilter(sel, "语文");
  assert.deepEqual(plain(sel), ["语文"]);
  sel = logic.toggleSubjectFilter(sel, "数学");
  assert.deepEqual(plain(sel), ["数学"], "点另一个自动取消语文");
  sel = logic.toggleSubjectFilter(sel, "数学");
  assert.deepEqual(plain(sel), [], "再点一次当前选中项取消");
  sel = logic.toggleSubjectFilter(sel, "乱来的值");
  assert.deepEqual(plain(sel), [], "非法值忽略");
  assert.deepEqual(plain(logic.normalizeSubjectFilters("语文")), ["语文"], "兼容单个字符串");
  assert.deepEqual(plain(logic.normalizeSubjectFilters(["语文", "语文", "other"])), [
    "语文",
    "other",
  ]);
});

test("筛选匹配：没选显示全部；选中只看该科；休息/用餐进未分类", () => {
  assert.equal(logic.matchesSubjectFilters(task({ subject: "运动" }), []), true);
  assert.equal(logic.matchesSubjectFilters(task({ subject: "运动" }), ["运动"]), true);
  assert.equal(logic.matchesSubjectFilters(task({ subject: "运动" }), ["语文"]), false);
  assert.equal(logic.matchesSubjectFilters(task({ subject: "" }), ["other"]), true);
  assert.equal(logic.matchesSubjectFilters({ kind: "break", subject: "" }, ["other"]), true);
  assert.equal(logic.matchesSubjectFilters({ kind: "break", subject: "" }, ["数学"]), false);
  assert.equal(logic.matchesSubjectFilters(task({ subject: "物理" }), ["other"]), true);
});

test("decorate：只写 hidden 标记，view 下标仍与 tasks 一一对应", () => {
  const tasks = [
    task({ tid: "a", subject: "语文" }),
    task({ tid: "b", subject: "" }),
    task({ tid: "c", subject: "语文" }),
  ];
  const view = tm.decorate(tasks, Date.now(), {}, ["语文"]);
  assert.equal(view.length, tasks.length);
  assert.deepEqual(plain(view.map((v) => v.hiddenBySubject)), [false, true, false]);
  assert.deepEqual(plain(view.map((v) => v.tid)), ["a", "b", "c"]);
  assert.ok(
    tm.decorate(tasks, Date.now(), {}, []).every((v) => !v.hiddenBySubject),
    "空选中显示全部"
  );
});

test("refresh：单选只改显示标记，按钮数量与空态一起更新", () => {
  const tasks = [task({ tid: "a", subject: "语文" }), task({ tid: "b", subject: "数学" })];
  const p = makePage(tasks, ["语文"]);
  tm.refresh(p);
  assert.equal(p.data.view.length, 2);
  assert.equal(p.data.view[0].hiddenBySubject, false);
  assert.equal(p.data.view[1].hiddenBySubject, true);
  assert.equal(p.data.filterEmpty, false);
  assert.equal(p.data.subjectFilterChips[0].on, true);
  assert.equal(p.data.subjectFilterChips[0].count, 1);

  p.data.subjectFilters = ["英语"];
  tm.refresh(p);
  assert.equal(p.data.filterEmpty, true, "选了当天没有的科目给空态提示");
  assert.equal(p.data.subjectFilterChips[2].on, true);
  assert.equal(p.data.subjectFilterChips[0].on, false, "上一个高亮已取消");

  p.data.subjectFilters = ["不存在的筛选"];
  tm.refresh(p);
  assert.deepEqual(plain(p.data.subjectFilters), [], "脏值回退到没选（显示全部）");
  assert.equal(p.data.filterEmpty, false);
});

test("拖动：hidden 卡片高度为 0，不参与落点判定，也不被交换", () => {
  const rects = [
    { top: 0, bottom: 80, height: 80 },
    { top: 0, bottom: 0, height: 0 },
    { top: 100, bottom: 180, height: 80 },
  ];
  const query = () => {
    const q = {
      in() {
        return q;
      },
      selectAll() {
        return q;
      },
      boundingClientRect(cb) {
        q._cb = cb;
        return q;
      },
      exec() {
        q._cb(rects);
      },
    };
    return q;
  };
  const drag = load(
    "pages/dp-editor/dpDrag.js",
    {},
    { wx: { createSelectorQuery: query, vibrateShort: () => {} } }
  );
  const p = makePage([task({ tid: "a" }), task({ tid: "b" }), task({ tid: "c" })]);
  drag.start(p, { currentTarget: { dataset: { i: 0 } }, touches: [{ clientY: 20 }] });
  assert.deepEqual(plain(p._rects.map((r) => r.index)), [0, 2]);
  drag.move(p, { touches: [{ clientY: 140 }] });
  assert.deepEqual(
    plain(p.data.tasks.map((t) => t.tid)),
    ["c", "b", "a"],
    "只交换可见的 0 和 2，隐藏的 b 留在原位"
  );
});

test("接线：WXML 在任务列表上方渲染按钮，任务卡保留原下标", () => {
  const editor = src("pages/dp-editor/dp-editor.wxml");
  const barAt = editor.indexOf('class="subject-filter"');
  const listAt = editor.indexOf('wx:for="{{view}}"');
  assert.ok(barAt >= 0 && listAt > barAt, "科目按钮在任务列表上方");
  assert.ok(editor.includes('data-s="{{item.v}}"'), "按钮值走 ASCII 常量");
  assert.ok(editor.includes('bind:tap="onSubjectFilter"'));
  assert.ok(editor.includes('hidden="{{item.hiddenBySubject}}"'), "用 hidden 保留数组下标");
  assert.ok(editor.includes("再点一次按钮取消选中"), "筛选空态有提示");

  const page = src("pages/dp-editor/dp-editor.js");
  assert.ok(page.includes("onSubjectFilter(e)"), "页面有切换处理");
  assert.ok(page.includes("subjectFilters: []"), "默认没选（显示全部）");
  assert.ok(page.includes("logic.toggleSubjectFilter"), "走单选开关");

  const drag = src("pages/dp-editor/dpDrag.js");
  assert.ok(drag.includes("height: r.height || 0"), "拖动忽略隐藏卡片");
  assert.ok(drag.includes("index: i"), "保留原始下标");
  assert.ok(drag.includes("target = r.index"), "落点映射回 tasks 下标");
});
