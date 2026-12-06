// 目标系统的页面层单测：
//   ① 任务卡上的目标标签（decorate）与浮层里的「所属目标」选择器
//   ② 删除挂了目标任务时的确认文案（要说明会拉低目标进度）
//   ③ 目标生命周期：标记完成只发徽章、不动积分；移动目标要过防环校验
//   ④ WXML 关键接线（静态守卫，防止后续改动把入口改没了）
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

// 沙箱里造出来的对象 / 数组原型不同，deepStrictEqual 会误判 → 先过一遍 JSON
function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

const log = { modals: [], toasts: [], nav: [] };
let confirmed = true;

const wxStub = {
  showModal: (o) => {
    log.modals.push(o);
    if (o.success) o.success({ confirm: confirmed });
  },
  showToast: (o) => log.toasts.push(o.title),
  navigateTo: (o) => log.nav.push(o.url),
  navigateBack: () => log.nav.push("back"),
};

// ---------- ① 任务卡上的目标标签 ----------
const dpTiming = loadReal(path.join(ROOT, "pages/dp-editor/dpTiming.js"), {}, { wx: wxStub });

test("decorate：挂了目标的任务带 goalLabel，没挂的目标字段为空", () => {
  const tasks = [
    { kind: "task", tid: "a", title: "口算", status: "pending", goal_id: "g1" },
    { kind: "task", tid: "b", title: "阅读", status: "pending" },
  ];
  const view = dpTiming.decorate(tasks, Date.now(), { g1: "应用题突破" });
  assert.equal(view[0].goalLabel, "应用题突破");
  assert.equal(view[0].goalId, "g1");
  assert.equal(view[1].goalLabel, "");
  assert.equal(view[1].goalId, "");
  // 目标被删了（映射里没有）不能让页面显示 undefined
  const orphan = dpTiming.decorate(tasks, Date.now(), {});
  assert.equal(orphan[0].goalLabel, "");
});

// ---------- ② 浮层里的「所属目标」 ----------
const dpSheet = loadReal(path.join(ROOT, "pages/dp-editor/dpSheet.js"), {}, { wx: wxStub });

function sheetPage() {
  return {
    _sheet: { kind: "task", tid: "t1", title: "口算", status: "pending", duration_min: 30 },
    data: {
      sheetGoals: [
        { id: "g1", title: "应用题突破" },
        { id: "g2", title: "口算天天练" },
      ],
      sheetGoalOptions: [
        { id: "", text: "不关联目标" },
        { id: "g1", text: "应用题突破" },
        { id: "g2", text: "口算天天练" },
      ],
    },
    setData(p) {
      Object.assign(this.data, p);
    },
  };
}

test("onGoalPick：选中目标写进草稿，选「不关联」清空", () => {
  const p = sheetPage();
  // 索引 0 是「不关联目标」，1 = 第一个真实目标，2 = 第二个
  dpSheet.onGoalPick(p, { detail: { value: 2 } });
  assert.equal(p._sheet.goal_id, "g2");
  assert.equal(p.data.sheet.goalLabel, "口算天天练");
  dpSheet.onGoalPick(p, { detail: { value: 0 } });
  assert.equal(p._sheet.goal_id, null);
});

test("onGoalPick：越界或没有选项时不改动、不报错", () => {
  const p = sheetPage();
  p._sheet.goal_id = "g1";
  dpSheet.onGoalPick(p, { detail: { value: 99 } });
  assert.equal(p._sheet.goal_id, "g1");
  const empty = sheetPage();
  empty.data.sheetGoalOptions = [];
  dpSheet.onGoalPick(empty, { detail: { value: 0 } });
  assert.equal(empty._sheet.goal_id, undefined);
});

// ---------- ③ 删除任务的确认文案 ----------
const dpTasks = loadReal(path.join(ROOT, "pages/dp-editor/dpTasks.js"), {}, { wx: wxStub });

function taskPage(tasks, goalTitles) {
  return {
    data: { tasks },
    _goalTitles: goalTitles || {},
    _saves: 0,
    setData(p) {
      Object.assign(this.data, p);
    },
    refresh() {},
    persist() {
      this._saves += 1;
    },
    persistOrder() {
      this._saves += 1;
    },
  };
}

test("删除挂了目标的任务：确认文案要提示目标进度会回落", async () => {
  confirmed = false;
  log.modals.length = 0;
  const p = taskPage([{ kind: "task", tid: "a", title: "口算", goal_id: "g1" }], {
    g1: "应用题突破",
  });
  await dpTasks.removeWithConfirm(p, { currentTarget: { dataset: { i: 0 } } });
  assert.ok(log.modals[0].content.includes("应用题突破"));
  assert.ok(log.modals[0].content.includes("进度会回落"));
  assert.equal(p.data.tasks.length, 1, "取消时不能删");
});

test("删除没有目标的任务：文案不提目标", async () => {
  confirmed = true;
  log.modals.length = 0;
  const p = taskPage([{ kind: "task", tid: "a", title: "口算" }]);
  await dpTasks.removeWithConfirm(p, { currentTarget: { dataset: { i: 0 } } });
  assert.ok(!log.modals[0].content.includes("目标"));
  assert.equal(p.data.tasks.length, 0);
  assert.equal(dpTasks.goalNameOf(p, null), "");
  assert.equal(dpTasks.goalNameOf(p, "nope"), "");
});

// ---------- ④ 生命周期 ----------
const apiCalls = [];
let metaNow = { stars: 10, badges: [] };
const apiStub = {
  dp: {
    async updateGoal(id, patch) {
      apiCalls.push(["updateGoal", id, patch]);
    },
    async getChildMeta(uid) {
      apiCalls.push(["getChildMeta", uid]);
      return metaNow;
    },
    async patchChildMeta(uid, patch) {
      apiCalls.push(["patchChildMeta", uid, patch]);
      metaNow = { ...metaNow, ...patch };
    },
    // 原子数组变更：服务端按 match 幂等地改 meta[key]，不整份覆盖
    async mutateMetaArray(uid, key, op, item, match, limit) {
      apiCalls.push(["mutateMetaArray", uid, key, op, item, match, limit]);
      const arr = Array.isArray(metaNow[key]) ? metaNow[key].slice() : [];
      if (op === "prepend") {
        const rest = arr.filter((b) => !(b && b.goalId === match.goalId));
        metaNow = { ...metaNow, [key]: [item, ...rest].slice(0, limit || 50) };
      } else if (op === "add") {
        const dup = arr.some((b) => b && b.id === match.id);
        metaNow = { ...metaNow, [key]: dup ? arr : arr.concat([item]) };
      } else if (op === "remove") {
        metaNow = { ...metaNow, [key]: arr.filter((b) => !(b && b.name === match.name)) };
      } else if (op === "seed" && !arr.length) {
        metaNow = { ...metaNow, [key]: item };
      }
      return metaNow[key];
    },
  },
};
const life = loadReal(
  path.join(ROOT, "pages/goal-detail/gdLifecycle.js"),
  { "utils/api": apiStub },
  {
    wx: wxStub,
  }
);

function lifePage() {
  return {
    data: {
      uid: "c1",
      today: "2026-08-31",
      goal: { id: "g1", title: "暑假数学", icon: "📚", status: "active", parent_id: null },
      parentOptions: [],
    },
    _goals: [],
    _scoped: [
      { kind: "task", tid: "a", status: "pending" },
      { kind: "task", tid: "b", status: "done" },
      { kind: "break", tid: "c", status: "pending" },
    ],
    loads: 0,
    load() {
      this.loads += 1;
    },
  };
}

test("markDone：只改状态，不自动发勋章、不碰积分（完成与领取解绑）", async () => {
  apiCalls.length = 0;
  metaNow = { stars: 10, badges: [{ id: "old", title: "旧徽章" }] };
  confirmed = true;
  const p = lifePage();
  await life.markDone(p);
  const upd = apiCalls.filter((c) => c[0] === "updateGoal")[0];
  assert.deepEqual(plain(upd), ["updateGoal", "g1", { status: "done" }]);
  assert.equal(
    apiCalls.filter((c) => c[0] === "patchChildMeta").length,
    0,
    "标记完成不再写 meta：勋章由孩子之后主动点「领取」才发"
  );
  assert.equal(p.loads, 1);
});

test("claimMedal：手动领取按目标 id 幂等，不碰积分，重复点不新增", async () => {
  apiCalls.length = 0;
  metaNow = { stars: 10, badges: [{ goalId: "old", name: "旧勋章" }] };
  const p = lifePage();
  p.data.goal.data = { medal: { id: "read", name: "阅读之星", icon: "📖" } };
  await life.claimMedal(p);
  const pm = apiCalls.filter((c) => c[0] === "mutateMetaArray")[0];
  assert.ok(pm, "领取走了 mutate_meta_array（原子前插，不整份覆盖 meta.badges）");
  assert.equal(pm[2], "badges", "改的是徽章数组");
  assert.equal(pm[3], "prepend", "新的在前，旧的同目标剔除");
  assert.equal(pm[5].goalId, "g1", "按目标 id 幂等");
  assert.equal(pm[4].name, "阅读之星");
  assert.equal(pm[4].stars, undefined, "领取不能顺手改积分");
  assert.equal(
    apiCalls.filter((c) => c[0] === "patchChildMeta").length,
    0,
    "不再用整份数组 patch 覆盖徽章"
  );
  const badges = plain(metaNow.badges);
  assert.equal(badges[0].goalId, "g1", "新勋章在前");
  assert.equal(badges.filter((b) => b.goalId === "g1").length, 1);

  // 重复点：meta 里已有 g1，再领只刷新不新增
  apiCalls.length = 0;
  await life.claimMedal(p);
  assert.equal(plain(metaNow.badges).filter((b) => b.goalId === "g1").length, 1, "重复领取不新增");
});

test("markDone：还有没做完的任务时确认文案要说清数量", async () => {
  log.modals.length = 0;
  confirmed = false;
  const p = lifePage();
  await life.markDone(p);
  // 只数 kind=task 的未完成项，休息不算
  assert.ok(log.modals[0].content.includes("还有 1 个任务没做完"));
});

test("markDone：已完成的目标再点一次直接返回，不重复写库", async () => {
  apiCalls.length = 0;
  const p = lifePage();
  p.data.goal.status = "done";
  await life.markDone(p);
  assert.equal(apiCalls.length, 0);
});

test("reopen：状态回到 active，徽章不撤", async () => {
  apiCalls.length = 0;
  const p = lifePage();
  p.data.goal.status = "done";
  await life.reopen(p);
  assert.deepEqual(plain(apiCalls[0]), ["updateGoal", "g1", { status: "active" }]);
  assert.equal(p.loads, 1);
});

test("parentOptions：过滤掉非法父目标，首项固定是「一级目标」", () => {
  const goals = [
    { id: "a", parent_id: null, title: "A", ord: 0 },
    { id: "b", parent_id: "a", title: "B", ord: 0 },
    { id: "c", parent_id: "b", title: "C", ord: 0 },
  ];
  const opts = life.parentOptions(goals, "a");
  assert.equal(opts[0].id, "");
  assert.equal(opts[0].text, "（设为一级目标）");
  // 自己的子目标不能再当自己的父目标
  assert.equal(opts.filter((o) => o.id === "b" || o.id === "c").length, 0);
});

test("changeParent：选一级目标时 parent_id 置空，并排到兄弟末尾", async () => {
  apiCalls.length = 0;
  const p = lifePage();
  p.data.goal.parent_id = "a";
  p.data.parentOptions = [{ id: "", text: "（设为一级目标）" }];
  p._goals = [
    { id: "g1", parent_id: "a" },
    { id: "x", parent_id: null },
    { id: "y", parent_id: null },
  ];
  await life.changeParent(p, { detail: { value: 0 } });
  assert.deepEqual(plain(apiCalls[0]), ["updateGoal", "g1", { parent_id: null, ord: 2 }]);
});

test("changeParent：非法目标被 tree.canReparent 拦下，不写库", async () => {
  apiCalls.length = 0;
  const p = lifePage();
  p.data.parentOptions = [
    { id: "", text: "（设为一级目标）" },
    { id: "c", text: "C" },
  ];
  p._goals = [
    { id: "g1", parent_id: null },
    { id: "c", parent_id: "g1" }, // 自己的子目标 → 会成环
  ];
  log.toasts.length = 0;
  await life.changeParent(p, { detail: { value: 1 } });
  assert.equal(apiCalls.length, 0, "成环的移动必须拦住");
  assert.ok(log.toasts[0].includes("子目标"));
});

// ---------- ⑤ WXML / 入口静态守卫 ----------
test("WXML：任务卡有目标标签且可点进目标详情", () => {
  const wxml = src("pages/dp-editor/dp-editor.wxml");
  assert.ok(wxml.includes('class="t-goal"'));
  assert.ok(wxml.includes('catch:tap="openGoal"'));
  assert.ok(wxml.includes("{{item.goalLabel}}"));
  // 浮层里的选择器（picker 而不是 actionSheet：后者最多 6 项）
  assert.ok(wxml.includes('bindchange="onGoalPick"'));
  assert.ok(wxml.includes('range="{{sheetGoalOptions}}"'));
  assert.ok(wxml.includes("所属目标"));
});

test("WXML：目标详情有移动 / 完成 / 归档入口，且在 3 层处不再给「添加子目标」", () => {
  const wxml = src("pages/goal-detail/goal-detail.wxml");
  assert.ok(wxml.includes('bindchange="onMoveParent"'));
  assert.ok(wxml.includes('bind:tap="markDone"'));
  assert.ok(wxml.includes('bind:tap="reopen"'));
  assert.ok(wxml.includes('bind:tap="archive"'));
  assert.ok(wxml.includes('wx:if="{{canAddChild}}"'));
});

test("WXML：目标列表把进行中与已完成分开", () => {
  const wxml = src("pages/goals/goals.wxml");
  assert.ok(wxml.includes('wx:for="{{activeRoots}}"'));
  assert.ok(wxml.includes('bind:tap="toggleDone"'));
  assert.ok(wxml.includes('wx:for="{{doneRoots}}"'));
});

test("计划次数改成预置点选：三处入口都不再是手输 number 输入框", () => {
  const create = src("pages/goals/goals.wxml");
  assert.ok(create.includes('wx:for="{{countOptions}}"'), "创建表单有预置 chips");
  assert.ok(create.includes('catch:tap="onNewCount"'));
  assert.ok(!create.includes('placeholder="如 30'), "去掉旧的说明式输入框");

  const detail = src("pages/goal-detail/goal-detail.wxml");
  assert.ok(detail.includes('range="{{countLabels}}"'), "头部改次数用 picker 选预置值");
  assert.ok(detail.includes('bindchange="onTargetPick"'));
  assert.ok(!detail.includes('bind:tap="editTarget"'), "不再弹输入框");
  assert.ok(detail.includes('wx:for="{{childCountOptions}}"'), "子目标表单也用 chips");
  assert.ok(!detail.includes('placeholder="选填"'), "子目标不再手输次数");

  const gjs = src("pages/goals/goals.js");
  assert.ok(gjs.includes("goalCount.pick"));
  const djs = src("pages/goal-detail/goal-detail.js");
  assert.ok(djs.includes("countValues[Number(e.detail.value)]"));
  const cjs = src("pages/goal-detail/gdChildren.js");
  assert.ok(cjs.includes("goalCount.pick"));
});

test("徽章走 meta.badges，不新增表、不走 star_ledger", () => {
  const s = src("pages/goal-detail/gdLifecycle.js");
  assert.ok(s.includes("meta.badges") || s.includes(".badges"));
  assert.ok(s.includes("mutateMetaArray"), "徽章走原子数组变更，不整份覆盖 meta");
  assert.ok(!s.includes("star_ledger"), "目标达成不能直接写积分流水");
  assert.ok(!s.includes("applyStarEvent"), "目标达成不能直接加星");
});

// ---------- ⑥ 添加子目标：层级上限 + 「父目标进度只看子目标」的提醒 ----------
const childCalls = [];
const childApi = {
  dp: {
    async createGoal(uid, body) {
      childCalls.push(["createGoal", uid, body]);
      return { id: "new" };
    },
    async updateGoal(id, patch) {
      childCalls.push(["updateGoal", id, patch]);
    },
    async deleteGoal(id) {
      childCalls.push(["deleteGoal", id]);
    },
  },
};
const childOps = loadReal(
  path.join(ROOT, "pages/goal-detail/gdChildren.js"),
  { "utils/api": childApi },
  { wx: wxStub }
);

function childPage(over) {
  return Object.assign(
    {
      data: {
        uid: "c1",
        goalId: "g1",
        today: "2026-08-16",
        goal: { id: "g1", title: "暑假数学", depth: 1, taskCount: 3, start_date: "2026-07-01" },
        children: [],
        childForm: { title: "口算", weight: 3, count: "10" },
      },
      loads: 0,
      setData(p) {
        Object.assign(this.data, p);
      },
      load() {
        this.loads += 1;
      },
    },
    over || {}
  );
}

test("addChild：第一次拆子目标时要先提醒「父目标进度只看子目标」", async () => {
  childCalls.length = 0;
  log.modals.length = 0;
  confirmed = false; // 用户在提醒里点了取消
  const p = childPage();
  await childOps.addChild(p);
  assert.ok(log.modals[0].content.includes("3 个任务不再计入进度"));
  assert.equal(childCalls.length, 0, "取消后不能真的建子目标");
});

test("addChild：已到第 3 层就拒绝继续往下拆", async () => {
  childCalls.length = 0;
  log.toasts.length = 0;
  confirmed = true;
  const p = childPage();
  p.data.goal.depth = 3;
  await childOps.addChild(p);
  assert.ok(log.toasts[0].includes("最多 3 层"));
  assert.equal(childCalls.length, 0);
});

test("addChild：正常创建时带 parent_id / 权重 / 计划次数，并继承父目标日期", async () => {
  childCalls.length = 0;
  confirmed = true;
  const p = childPage();
  p.data.goal.taskCount = 0; // 父目标还没有任务，不需要提醒
  await childOps.addChild(p);
  const call = childCalls[0];
  assert.equal(call[0], "createGoal");
  assert.equal(call[2].parent_id, "g1");
  assert.equal(call[2].weight, 3);
  assert.equal(call[2].target_count, 10);
  assert.equal(call[2].start_date, "2026-07-01");
  assert.equal(p.loads, 1);
});

test("addChild：标题为空时不弹任何窗、不写库", async () => {
  childCalls.length = 0;
  log.modals.length = 0;
  const p = childPage();
  p.data.childForm.title = "   ";
  await childOps.addChild(p);
  assert.equal(childCalls.length, 0);
  assert.equal(log.modals.length, 0);
});
