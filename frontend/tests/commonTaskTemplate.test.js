// 常用任务模板：复用任务编辑浮层 + 持久化科目/图标/星星/分类（2026-11-29）。
// 守卫三件事：① 模板字段能读写；② 保存只写 common_tasks，不碰当天任务与积分；
// ③ 插入当天任务时模板设置自动带入（fromCommon 走真实字段，0 星星不被默认值吃掉）。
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
function plain(v) {
  return JSON.parse(JSON.stringify(v));
}

const g = {
  wx: {
    showToast: () => {},
    showModal: (o) => o.success && o.success({ confirm: true }),
  },
};

const logic = load("utils/dailyPlanLogic.js");

function makeDb(rows) {
  const calls = [];
  const q = {
    calls,
    from(table) {
      calls.push({ op: "from", table });
      return q;
    },
    select(cols) {
      if (cols) return q; // 列表查询还要接 order()
      return Promise.resolve({ data: [{ id: "new-1", ...q._body }], error: null });
    },
    order() {
      return Promise.resolve({ data: rows.slice(), error: null });
    },
    insert(body) {
      q._body = body;
      calls.push({ op: "insert", body });
      return q;
    },
    update(body) {
      q._body = body;
      calls.push({ op: "update", body });
      return q;
    },
    eq(k, v) {
      calls[calls.length - 1].where = { k, v };
      return Promise.resolve({ error: null });
    },
  };
  return q;
}

function makePage(common = [], tasks = []) {
  return {
    data: {
      tasks,
      common,
      sheetOpen: false,
      sheetMode: "task",
      sheetIsNew: false,
      sheetIndex: -1,
      sheet: {},
      sheetTiming: {},
      sheetGoals: [],
      sheetGoalOptions: [{ id: "", text: "不关联目标" }],
      avaGridOpen: false,
      avatarOptions: [],
      planId: "plan-1",
      userId: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
    },
    _goalTitles: {},
    setData(patch) {
      Object.assign(this.data, patch);
    },
    persist() {
      throw new Error("模板保存不能写当天任务");
    },
    persistOrder() {
      throw new Error("模板保存不能重排当天任务");
    },
    refresh() {
      throw new Error("模板保存不能刷新当天任务视图");
    },
    applyStarDelta() {
      throw new Error("模板保存不能动星星");
    },
    applyStarEvent() {
      throw new Error("模板保存不能写积分流水");
    },
  };
}

function fixture() {
  const rows = [
    {
      id: "c-1",
      title: "晨读",
      detail: "绘本 10 分钟",
      duration_min: 20,
      rest_after_min: 0,
      kind: "task",
      subject: "语文",
      icon: "📖",
      reward: 2,
      category: "学习",
    },
  ];
  const db = makeDb(rows);
  // api.js 用的是 const { cloud } = require("./cloud")，桩要导出同名成员
  const api = load("utils/api.js", { cloud: { cloud: { database: db } } });
  const sheet = load("pages/dp-editor/dpSheet.js", { "utils/api": api }, g);
  const panel = load("pages/dp-editor/dpCommon.js", { "utils/api": api, dpSheet: sheet }, g);
  return { rows, db, api, sheet, panel };
}

test("模板字段：科目/图标/星星/分类都能持久化，0 星星不被默认值吃掉", () => {
  const row = {
    title: "运动",
    subject: "运动",
    icon: "⚽",
    reward: 0,
    category: "兴趣",
    duration_min: 45,
  };
  const t = logic.fromCommon(row);
  assert.equal(t.subject, "运动");
  assert.equal(t.icon, "⚽");
  assert.equal(t.reward, 0, "模板里设成 0 星星，插入后仍是 0");
  assert.equal(t.category, "兴趣");
  assert.equal(t.duration_min, 45);
});

test("插入当天任务：模板设置自动带入，且仍是普通任务浮层", () => {
  const { sheet } = fixture();
  const p = makePage();
  const tpl = {
    id: "c-1",
    title: "跳绳",
    duration_min: 30,
    subject: "运动",
    icon: "⚽",
    reward: 0,
    category: "兴趣",
  };
  sheet.addAndOpen(p, logic.fromCommon(tpl));
  assert.equal(p.data.sheetMode, "task", "插入的是当天任务，不是模板编辑");
  assert.equal(p.data.sheet.subject, "运动");
  assert.equal(p.data.sheet.icon, "⚽");
  assert.equal(p.data.sheet.reward, 0);
  assert.equal(p.data.sheet.category, "兴趣");
  assert.equal(p.data.sheet.duration_min, 30);
});

test("新增模板：打开的是同一张浮层，草稿带全套字段且 sheetMode=common", () => {
  const { panel } = fixture();
  const p = makePage();
  panel.add(p);
  assert.equal(p.data.sheetOpen, true);
  assert.equal(p.data.sheetMode, "common");
  assert.equal(p.data.sheetIsNew, true);
  assert.equal(p._sheetMode, "common");
  assert.equal(p.data.sheet.subject, "");
  assert.equal(p.data.sheet.subjectChips.length, 4, "没有「不设」按钮");
  assert.equal(p.data.sheet.duration_min, 30, "模板默认时长沿用旧的 30 分钟");
  assert.equal(p.data.sheet.reward, 1);
});

test("编辑模板：列表点「编辑」带出原模板全部设置", () => {
  const { panel } = fixture();
  const p = makePage([
    {
      id: "c-1",
      title: "晨读",
      duration_min: 20,
      subject: "语文",
      icon: "📖",
      reward: 2,
      category: "学习",
    },
  ]);
  panel.edit(p, { currentTarget: { dataset: { i: 0 } } });
  assert.equal(p.data.sheetMode, "common");
  assert.equal(p.data.sheetIsNew, false);
  assert.equal(p._sheetCommonId, "c-1");
  assert.equal(p.data.sheet.title, "晨读");
  assert.equal(p.data.sheet.subject, "语文");
  assert.equal(p.data.sheet.icon, "📖");
  assert.equal(p.data.sheet.reward, 2);
  assert.equal(p.data.sheet.duration_min, 20);
  assert.equal(p.data.sheet.subjectChips[0].on, true);
});

test("保存新模板：写 common_tasks 全套字段，不碰 tasks / 积分", async () => {
  const { panel, sheet, db } = fixture();
  const p = makePage();
  panel.add(p);
  sheet.input(p, "title", { detail: { value: "跳绳" } });
  sheet.onSubject(p, { currentTarget: { dataset: { s: "运动" } } });
  sheet.onDuration(p, { detail: { value: 30 } });
  sheet.onReward(p, { detail: { value: 0 } });
  sheet.onCategory(p, { currentTarget: { dataset: { c: "兴趣" } } });
  sheet.pickAva(p, { currentTarget: { dataset: { icon: "⚽" } } });

  assert.equal(await sheet.save(p), true);
  const insert = db.calls.filter((c) => c.op === "insert")[0];
  assert.deepEqual(plain(insert.body), {
    child_user_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
    title: "跳绳",
    detail: "",
    duration_min: 30,
    rest_after_min: 0,
    kind: "task",
    subject: "运动",
    icon: "⚽",
    reward: 0,
    category: "兴趣",
    goal_id: "",
  });
  assert.equal(p.data.common.length, 1);
  assert.equal(p.data.common[0].id, "new-1");
  assert.equal(p.data.sheetOpen, false);
  assert.equal(p.data.tasks.length, 0);
});

test("保存已有模板：按 id 更新且保留 id，列表同步新值", async () => {
  const { panel, sheet, db } = fixture();
  const p = makePage([
    {
      id: "c-1",
      title: "晨读",
      duration_min: 20,
      subject: "语文",
      icon: "📖",
      reward: 2,
      category: "学习",
      detail: "",
    },
  ]);
  panel.edit(p, { currentTarget: { dataset: { i: 0 } } });
  sheet.input(p, "title", { detail: { value: "英语晨读" } });
  sheet.onSubject(p, { currentTarget: { dataset: { s: "英语" } } });

  assert.equal(await sheet.save(p), true);
  const update = db.calls.filter((c) => c.op === "update")[0];
  assert.deepEqual(plain(update.where), { k: "id", v: "c-1" });
  assert.equal(update.body.subject, "英语");
  assert.equal(update.body.reward, 2);
  assert.equal(p.data.common[0].id, "c-1");
  assert.equal(p.data.common[0].title, "英语晨读");
});

test("空标题拒绝保存模板；WXML 不再有只填名字的简易表单", async () => {
  const { sheet, db } = fixture();
  const p = makePage();
  sheet.addCommonAndOpen(p);
  assert.equal(await sheet.save(p), false);
  assert.equal(db.calls.filter((c) => c.op === "insert").length, 0);
  assert.equal(p.data.sheetOpen, true, "拒绝后浮层保持打开");

  const editor = src("pages/dp-editor/dp-editor.wxml");
  assert.ok(editor.includes('bind:tap="editCommonTask"'), "每条模板有编辑入口");
  assert.ok(editor.includes("＋ 添加常用任务"), "新增走浮层按钮");
  assert.ok(!editor.includes("onCommonTitle"), "不再有简易标题输入框");
  assert.ok(!editor.includes("onCommonDur"), "不再有独立时长控件");
  assert.ok(editor.includes("sheetMode === 'common'"), "浮层按模式切换标题/按钮");
  assert.ok(editor.includes("自动带入以上设置"), "有带入说明");

  const apiSrc = src("utils/api.js");
  assert.ok(apiSrc.includes("commonTaskBody(body)"), "创建/更新都走同一套字段白名单");
  for (const field of ["subject", "icon", "reward", "category"]) {
    assert.ok(apiSrc.includes(`body.${field}`), `${field} 会写库`);
  }
});

// ---- 孩子级别 + 目标关联 + 自定义图标（2026-12-06）----

test("孩子级隔离：commonTasks 按 child_user_id 过滤；无 uid 不发请求", async () => {
  const calls = [];
  const db = {
    from(t) {
      calls.push(["from", t]);
      return db;
    },
    select() {
      return db;
    },
    eq(k, v) {
      calls.push(["eq", k, v]);
      return db;
    },
    order() {
      return Promise.resolve({ data: [], error: null });
    },
  };
  const api = load("utils/api.js", { cloud: { cloud: { database: db } } });
  await api.dp.commonTasks("ff482865-c0d8-4f0b-9a0e-46e825dba539");
  assert.deepEqual(
    calls.filter((c) => c[0] === "eq"),
    [["eq", "child_user_id", "ff482865-c0d8-4f0b-9a0e-46e825dba539"]],
    "只查当前孩子的模板"
  );
  calls.length = 0;
  await api.dp.commonTasks("");
  assert.equal(calls.length, 0, "无 uid 直接返回空，绝不退化成查全部");
});

test("模板目标关联：fromCommon 带入 goal_id，commonToTask 不再清空", () => {
  const t = logic.fromCommon({ title: "晨读", goal_id: "goal-9", icon: "📖" });
  assert.equal(t.goal_id, "goal-9", "插入当天任务自动带上模板关联的目标");
  const { sheet } = fixture();
  const p = makePage();
  p._sheet = t;
  p.data.sheetGoalOptions = [
    { id: "", text: "不关联" },
    { id: "goal-9", text: "阅读 20 次" },
  ];
  sheet.onGoalPick(p, { detail: { value: 1 } });
  assert.equal(p._sheet.goal_id, "goal-9", "模板浮层里可切换目标（common 模式不再拦截）");
});

test("自定义图标：按码点截断 1~4 个，emoji 代理对不被劈开，去换行", () => {
  assert.equal(logic.normalizeCustomIcon("  🏃‍♂️  "), "🏃‍♂️");
  assert.equal(logic.normalizeCustomIcon("abcde"), "abcd", "超过 4 码点截断");
  assert.equal(logic.normalizeCustomIcon("a\nb\tc"), "abc", "换行/制表去掉");
  assert.equal(logic.normalizeCustomIcon("   "), "", "空白返回空");

  const { sheet } = fixture();
  const p = makePage();
  sheet.addCommonAndOpen(p);
  sheet.onCustomIconInput(p, { detail: { value: "🎯" } });
  assert.equal(sheet.commitCustomIcon(p), true);
  assert.equal(p._sheet.icon, "🎯", "自定义图标写进草稿，保存时随模板落库");
  assert.equal(p.data.avaGridOpen, false, "提交后关闭面板");
});

test("模板列表加载：无 uid 清空且不查库", async () => {
  const { panel } = fixture();
  const p = makePage();
  p.data.userId = "";
  await panel.load(p);
  assert.equal(p.data.common.length, 0);
});

test("WXML 接线：目标选择器放开 common 模式 + 自定义图标输入已接", () => {
  const editor = src("pages/dp-editor/dp-editor.wxml");
  assert.ok(
    editor.includes("wx:if=\"{{sheet.kind === 'task'}}\""),
    "目标选择器只按 kind 判断，不再排除模板模式"
  );
  assert.ok(editor.includes('bindinput="onCustomIconInput"'), "自定义图标输入接线");
  assert.ok(editor.includes('bindconfirm="commitCustomIcon"'), "确定按钮接线");
  const sheetSrc = src("pages/dp-editor/dpSheet.js");
  assert.ok(sheetSrc.includes("child_user_id:"), "模板保存带当前孩子 uid");
  assert.ok(sheetSrc.includes("goal_id:"), "模板保存带目标关联");
});
