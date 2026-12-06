// 目标树纯逻辑单测（CommonJS 模块 + ESM 测试，与 dailyPlanLogicMini 一致）
// 重点钉住三件事：固定分母不漂移、父目标加权上卷、防环不死循环。
import { test } from "node:test";
import assert from "node:assert/strict";
import T from "../miniprogram/utils/goalTree.js";

function task(over) {
  return Object.assign(
    { tid: "t", kind: "task", status: "pending", plan_date: "2026-08-01", ord: 0 },
    over
  );
}

test("taskStats：只统计 kind=task，done 兼容 status 与影子字段", () => {
  const list = [
    task({ tid: "1", status: "done" }),
    task({ tid: "2", done: 1 }), // 老数据只有影子字段
    task({ tid: "3" }),
    task({ tid: "4", kind: "break", status: "done" }), // 休息不计入
    task({ tid: "5", kind: "meal" }),
  ];
  assert.deepEqual(T.taskStats(list), { total: 3, done: 2 });
  assert.deepEqual(T.taskStats([]), { total: 0, done: 0 });
  assert.deepEqual(T.taskStats(null), { total: 0, done: 0 });
});

test("leafPct：未设 target_count 时按实际任务数", () => {
  const goal = { status: "active", progress_mode: "auto", target_count: 0 };
  assert.equal(T.leafPct(goal, { total: 3, done: 1 }), 33);
  assert.equal(T.leafPct(goal, { total: 4, done: 2 }), 50);
});

test("leafPct：target_count 固定分母，删任务不会让进度虚涨", () => {
  const goal = { status: "active", progress_mode: "auto", target_count: 10 };
  // 原始：计划 10 次，做了 1 次，还剩 3 个任务躺在计划里
  assert.equal(T.leafPct(goal, { total: 4, done: 1 }), 10);
  // 漏洞场景：把 3 个没做的任务删掉 → 分母若跟着变会变成 100%
  assert.equal(T.leafPct(goal, { total: 1, done: 1 }), 10);
});

test("leafPct：任务数超过预设次数时封顶 100%", () => {
  const goal = { status: "active", progress_mode: "auto", target_count: 3 };
  assert.equal(T.leafPct(goal, { total: 5, done: 5 }), 100);
});

test("leafPct：manual 只在没任务时兜底，有任务一律按任务算", () => {
  // 2026-12-02 修复：早期拖过手动滑块的目标，progress_mode=manual 会残留在
  // 后来才拆了任务的目标上，把真实进度永久压成 manual_pct（常见是 0%）。
  assert.equal(
    T.leafPct({ status: "active", progress_mode: "manual", manual_pct: 40 }, { total: 3, done: 3 }),
    100
  );
  assert.equal(
    T.leafPct(
      { status: "active", progress_mode: "manual", manual_pct: 0, target_count: 20 },
      { total: 2, done: 1 }
    ),
    5
  );
  // 没任务时 manual 仍然有效
  assert.equal(
    T.leafPct({ status: "active", progress_mode: "manual", manual_pct: 40 }, { total: 0, done: 0 }),
    40
  );
  assert.equal(
    T.leafPct({ status: "active", progress_mode: "auto", manual_pct: 25 }, { total: 0, done: 0 }),
    25
  );
  // 已完成的目标一律 100%
  assert.equal(
    T.leafPct({ status: "done", progress_mode: "auto", target_count: 8 }, { total: 2, done: 1 }),
    100
  );
  // 脏数据不能算出 NaN
  assert.equal(T.leafPct({ status: "active", manual_pct: "abc" }, { total: 0, done: 0 }), 0);
});

test("buildTree：manual 残留 + 已完成任务 → 进度按真实完成数（2026-12-02 截图回归）", () => {
  const goals = [
    {
      id: "g",
      parent_id: null,
      title: "读完《和大人一起读》上",
      status: "active",
      progress_mode: "manual",
      manual_pct: 0,
      target_count: 20,
      start_date: "2026-11-29",
      due_date: "2027-01-29",
    },
  ];
  // 12-01 已完成、12-02 未开始——正是截图里的场景
  const tasks = [
    task({ tid: "1", goal_id: "g", plan_date: "2026-12-01", status: "done" }),
    task({ tid: "2", goal_id: "g", plan_date: "2026-12-02", status: "pending" }),
  ];
  const roots = T.buildTree(goals, tasks, "2026-12-02");
  assert.equal(roots[0].pct, 5); // 1/20
  assert.equal(roots[0].pctText, "1/20 次"); // 不再是 "0%"
  assert.equal(roots[0].doneCount, 1);
  assert.equal(roots[0].taskCount, 2);
});

test("weightedPct：5:3:2 加权得 61", () => {
  const kids = [
    { pct: 80, weight: 5, status: "active" },
    { pct: 50, weight: 3, status: "active" },
    { pct: 30, weight: 2, status: "active" },
  ];
  assert.equal(T.weightedPct(kids), 61);
});

test("weightedPct：权重 0/负数按 1 处理，archived 不参与", () => {
  const kids = [
    { pct: 100, weight: 0 },
    { pct: 0, weight: -3 },
  ];
  assert.equal(T.weightedPct(kids), 50);
  const withArchived = [
    { pct: 100, weight: 1, status: "active" },
    { pct: 0, weight: 1, status: "archived" },
  ];
  assert.equal(T.weightedPct(withArchived), 100);
  assert.equal(T.weightedPct([]), null);
});

test("buildTree：三层上卷，父目标忽略自己身上的任务", () => {
  const goals = [
    {
      id: "root",
      parent_id: null,
      title: "学年",
      weight: 1,
      status: "active",
      progress_mode: "auto",
      ord: 0,
    },
    {
      id: "mid",
      parent_id: "root",
      title: "数学",
      weight: 1,
      status: "active",
      progress_mode: "auto",
      ord: 0,
    },
    {
      id: "a",
      parent_id: "mid",
      title: "口算",
      weight: 1,
      status: "active",
      progress_mode: "auto",
      ord: 0,
    },
    {
      id: "b",
      parent_id: "mid",
      title: "应用题",
      weight: 1,
      status: "active",
      progress_mode: "auto",
      ord: 1,
    },
  ];
  const tasks = [];
  for (let i = 0; i < 5; i += 1)
    tasks.push(task({ tid: `a${i}`, goal_id: "a", status: i < 4 ? "done" : "pending" }));
  for (let i = 0; i < 5; i += 1)
    tasks.push(task({ tid: `b${i}`, goal_id: "b", status: i < 1 ? "done" : "pending" }));
  // root 自己也挂了一个没做的任务，但它有子目标，应忽略
  tasks.push(task({ tid: "r0", goal_id: "root", status: "pending" }));

  const roots = T.buildTree(goals, tasks, "2026-08-10");
  assert.equal(roots.length, 1);
  const root = roots[0];
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0].pct, 50); // (80 + 20) / 2
  assert.equal(root.pct, 50);
  assert.equal(root.isParent, true);
  assert.equal(root.children[0].children.length, 2);
  assert.equal(root.pctText, "50%");
  assert.equal(root.depth, 1);
  assert.equal(root.children[0].depth, 2);
});

test("buildTree：孤儿与自引用都进 roots，脏数据不丢、不死循环", () => {
  const goals = [
    { id: "a", parent_id: "ghost", title: "孤儿", status: "active", progress_mode: "auto" },
    { id: "b", parent_id: "b", title: "自引用", status: "active", progress_mode: "auto" },
  ];
  const roots = T.buildTree(goals, [], "2026-08-10");
  assert.equal(roots.length, 2);
  assert.deepEqual(
    roots.map((r) => r.id),
    ["a", "b"]
  );
});

test("buildTree：A↔B 互相挂不会栈溢出（走不到 roots，保持 0）", () => {
  const goals = [
    { id: "a", parent_id: "b", status: "active", progress_mode: "auto" },
    { id: "b", parent_id: "a", status: "active", progress_mode: "auto" },
    { id: "ok", parent_id: null, status: "active", progress_mode: "auto" },
  ];
  const roots = T.buildTree(goals, [], "2026-08-10");
  assert.equal(roots.length, 1);
  assert.equal(roots[0].id, "ok");
});

test("canReparent：不能挂到自己的子孙下、不能超 3 层", () => {
  const goals = [
    { id: "a", parent_id: null, ord: 0 },
    { id: "b", parent_id: "a", ord: 0 },
    { id: "c", parent_id: "b", ord: 0 },
    { id: "x", parent_id: null, ord: 1 },
  ];
  assert.equal(T.canReparent(goals, "a", "c").ok, false); // 成环
  assert.equal(T.canReparent(goals, "a", "a").ok, false);
  assert.equal(T.canReparent(goals, "x", "c").ok, false); // 3 + 1 = 4 层
  assert.equal(T.canReparent(goals, "x", "b").ok, true); // 2 + 1 = 3 层
  assert.equal(T.canReparent(goals, "b", "").ok, true); // 提升为一级
  assert.equal(T.canReparent(goals, "x", "nope").ok, false);
});

test("depthOf / subtreeHeight", () => {
  const goals = [
    { id: "a", parent_id: null },
    { id: "b", parent_id: "a" },
    { id: "c", parent_id: "b" },
  ];
  assert.equal(T.depthOf(goals, "a"), 1);
  assert.equal(T.depthOf(goals, "c"), 3);
  assert.equal(T.subtreeHeight(goals, "a"), 3);
  assert.equal(T.subtreeHeight(goals, "c"), 1);
});

test("pace：时间进度与目标进度的差", () => {
  const goal = { pct: 50, start_date: "2026-08-01", due_date: "2026-08-11" };
  assert.equal(T.pace(goal, "2026-08-06").state, "on"); // 时间过 50%
  assert.equal(T.pace(goal, "2026-08-09").state, "behind"); // 时间过 80%
  assert.equal(T.pace(goal, "2026-08-09").diff, -30);
  assert.equal(T.pace(goal, "2026-08-02").state, "ahead");
  assert.equal(T.pace({ pct: 50 }, "2026-08-02").state, "none");
  assert.equal(T.pace(goal, "2026-08-02").label, "超前 40%");
});

test("dueLabel：剩余 / 今天 / 逾期", () => {
  const goal = { due_date: "2026-08-20", status: "active" };
  assert.equal(T.dueLabel(goal, "2026-08-10"), "还剩 10 天");
  assert.equal(T.dueLabel(goal, "2026-08-20"), "今天截止");
  assert.equal(T.dueLabel(goal, "2026-08-23"), "逾期 3 天");
  assert.equal(T.dueLabel({ due_date: "2026-08-20", status: "done" }, "2026-08-10"), "");
});

test("staleDays：有任务看最近排期日，没任务看创建日", () => {
  const goal = { id: "g", created_at: "2026-07-01T00:00:00Z" };
  const tasks = [task({ goal_id: "g", plan_date: "2026-08-10" })];
  assert.equal(T.staleDays(goal, tasks, "2026-08-16"), 6);
  assert.equal(T.staleDays(goal, [], "2026-08-16"), 46);
  assert.equal(T.staleDays({ id: "g" }, [], "2026-08-16"), null);
});

test("buildTree：父目标的陈旧度看整棵子树，不会因子目标在打卡而误报", () => {
  const goals = [
    {
      id: "p",
      parent_id: null,
      status: "active",
      progress_mode: "auto",
      created_at: "2026-06-01T00:00:00Z",
      weight: 1,
    },
    { id: "c", parent_id: "p", status: "active", progress_mode: "auto", weight: 1 },
  ];
  const tasks = [task({ goal_id: "c", plan_date: "2026-08-14" })];
  const roots = T.buildTree(goals, tasks, "2026-08-16");
  assert.equal(roots[0].stale, 2);
  assert.equal(roots[0].staleLabel, "");
  assert.equal(roots[0].children[0].stale, 2);
});

test("nextAction：最早的未完成任务优先", () => {
  const tasks = [
    task({ tid: "late", plan_date: "2026-08-10", ord: 0 }),
    task({ tid: "early", plan_date: "2026-08-08", ord: 0 }),
    task({ tid: "done", plan_date: "2026-08-01", status: "done" }),
    task({ tid: "rest", plan_date: "2026-08-01", kind: "break" }),
  ];
  assert.equal(T.nextAction(tasks).tid, "early");
  assert.equal(T.nextAction([task({ status: "done" })]), null);
});

test("groupTasksByDate：日期升序，无日期排最后", () => {
  const tasks = [
    task({ tid: "d2", plan_date: "2026-08-10" }),
    task({ tid: "d1", plan_date: "2026-08-08", status: "done" }),
    task({ tid: "nd", plan_date: "" }),
  ];
  const groups = T.groupTasksByDate(tasks);
  assert.deepEqual(
    groups.map((g) => g.date),
    ["2026-08-08", "2026-08-10", ""]
  );
  assert.equal(groups[0].done, 1);
  assert.equal(groups[0].total, 1);
});

test("progressText：习惯型显示次数而不是百分比", () => {
  assert.equal(
    T.progressText({ target_count: 30, progress_mode: "auto", pct: 27 }, { total: 30, done: 8 }),
    "8/30 次"
  );
  assert.equal(
    T.progressText({ target_count: 0, progress_mode: "auto", pct: 42 }, { total: 12, done: 5 }),
    "42%"
  );
  // 超额的次数不外溢
  assert.equal(
    T.progressText({ target_count: 3, progress_mode: "auto", pct: 100 }, { total: 5, done: 5 }),
    "3/3 次"
  );
  // 残留 manual 模式但有任务：仍按次数显示（2026-12-02 修复）
  assert.equal(
    T.progressText(
      { target_count: 20, progress_mode: "manual", manual_pct: 0, pct: 5 },
      { total: 2, done: 1 }
    ),
    "1/20 次"
  );
  // 没任务时 manual 仍显示百分比
  assert.equal(
    T.progressText({ target_count: 0, progress_mode: "manual", pct: 40 }, { total: 0, done: 0 }),
    "40%"
  );
});

test("weightShares：归一化成占比，加起来 100", () => {
  const shares = T.weightShares([
    { id: "a", weight: 5 },
    { id: "b", weight: 3 },
    { id: "c", weight: 2 },
  ]);
  assert.deepEqual(
    shares.map((s) => s.share),
    [50, 30, 20]
  );
});

test("partitionDone：已完成 / 已归档单独收起来，不算进进行中", () => {
  const roots = [
    { id: "a", status: "active" },
    { id: "b", status: "done" },
    { id: "c", status: "archived" },
  ];
  const p = T.partitionDone(roots);
  assert.deepEqual(
    p.active.map((x) => x.id),
    ["a"]
  );
  assert.deepEqual(
    p.done.map((x) => x.id),
    ["b", "c"]
  );
  assert.deepEqual(T.partitionDone([]), { active: [], done: [] });
});

test("reparentOptions：只把合法父目标标成 ok，并标出当前父目标", () => {
  const goals = [
    { id: "a", parent_id: null, title: "一级 A", ord: 0 },
    { id: "b", parent_id: "a", title: "二级 B", ord: 0 },
    { id: "c", parent_id: "b", title: "三级 C", ord: 0 },
    { id: "x", parent_id: null, title: "一级 X", ord: 1 },
  ];
  const opts = T.reparentOptions(goals, "b");
  const byId = {};
  opts.forEach((o) => {
    byId[o.id] = o;
  });
  assert.equal(byId.a.ok, true); // 提到一级
  assert.equal(byId.a.current, true); // 现在的父目标
  assert.equal(byId.a.depth, 1);
  assert.equal(byId.x.ok, true);
  // b 自己与它的子目标 c 都不该出现在候选里（c 会被 canReparent 判成成环）
  assert.ok(!byId.b, "不能把自己列为父目标");
  assert.equal(byId.c.ok, false);
  // 3 层上限：把 x 挂到 b（深度 2）没问题，挂到 c（深度 3）不行
  const optsX = T.reparentOptions(goals, "x");
  const c = optsX.filter((o) => o.id === "c")[0];
  assert.equal(c.ok, false);
  assert.ok(c.reason.includes("层"));
  // 不存在的目标不产生候选
  assert.deepEqual(T.reparentOptions(goals, "nope"), []);
});

test("reparentOptions：候选文本按层级缩进，方便在 picker 里分辨", () => {
  const goals = [
    { id: "a", parent_id: null, title: "A", ord: 0 },
    { id: "b", parent_id: "a", title: "B", ord: 0 },
  ];
  const opts = T.reparentOptions(goals, "b"); // 无候选，因为 a 是父级
  assert.equal(opts.length, 1);
  assert.equal(opts[0].text, "A");
  const opts2 = T.reparentOptions(goals, "a");
  assert.equal(opts2[0].text, "　B"); // 二级缩进一个全角空格
});

test("徽章：按目标 id 幂等，新的在前，最多 50 枚", () => {
  const g = { id: "g1", title: "暑假数学", icon: "📚" };
  const b = T.badgeOf(g, "2026-08-31");
  assert.deepEqual(b, { id: "g1", title: "暑假数学", icon: "📚", at: "2026-08-31" });
  // 重复标记完成不会刷出一串重复徽章
  let list = T.addBadge([], b);
  list = T.addBadge(list, b);
  assert.equal(list.length, 1);
  assert.equal(T.hasBadge(list, "g1"), true);
  assert.equal(T.hasBadge(list, "g2"), false);
  // 新的在前
  const b2 = T.badgeOf({ id: "g2", title: "口算" }, "2026-09-01");
  list = T.addBadge(list, b2);
  assert.equal(list[0].id, "g2");
  // 上限
  let many = [];
  for (let i = 0; i < 60; i += 1) many = T.addBadge(many, { id: `g${i}` });
  assert.equal(many.length, 50);
  // 脏输入不炸
  assert.deepEqual(T.addBadge(null, null), []);
  assert.equal(T.badgeOf(null), null);
});

test("titleMap / labelOf：任务卡上的目标标签", () => {
  const map = T.titleMap([{ id: "g1", title: " 应用题突破 " }, { id: "g2", title: "" }, null]);
  assert.equal(T.labelOf(map, "g1"), "应用题突破");
  assert.equal(T.labelOf(map, "g2"), "");
  assert.equal(T.labelOf(map, "nope"), "");
  assert.equal(T.labelOf(map, null), "");
  assert.equal(T.labelOf(null, "g1"), "");
});
