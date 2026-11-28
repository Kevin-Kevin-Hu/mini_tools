// 「延后1天」回归：任务本就是 task_items 里独立一行，延后只改 plan_id/ord，
// 不删不建、不碰计时与积分账本；且只有未开始的任务能延后。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

const lib = loadReal(path.join(ROOT, "utils/taskPostpone.js"));

// ---------- 纯逻辑 ----------
test("nextDate：普通加一天、跨月、跨年、闰年 2/29 都按 UTC 算准", () => {
  assert.equal(lib.nextDate("2026-11-28"), "2026-11-29");
  assert.equal(lib.nextDate("2026-11-30"), "2026-12-01");
  assert.equal(lib.nextDate("2026-12-31"), "2027-01-01");
  assert.equal(lib.nextDate("2024-02-28"), "2024-02-29"); // 闰年
  assert.equal(lib.nextDate("2025-02-28"), "2025-03-01"); // 平年
});
test("nextDate：非法/越界日期返回 null，绝不编造", () => {
  assert.equal(lib.nextDate(""), null);
  assert.equal(lib.nextDate("2026-02-30"), null);
  assert.equal(lib.nextDate("not-a-date"), null);
});

test("canPostpone：只有未开始（含老数据 done=0）能延后", () => {
  assert.equal(lib.canPostpone({ tid: "a", status: "pending" }), true);
  assert.equal(lib.canPostpone({ tid: "a" }), true); // 无 status 默认 pending
  assert.equal(lib.canPostpone({ tid: "a", done: 0 }), true);
  assert.equal(lib.canPostpone({ tid: "a", status: "running" }), false);
  assert.equal(lib.canPostpone({ tid: "a", status: "done" }), false);
  assert.equal(lib.canPostpone({ tid: "a", done: 1 }), false);
  assert.equal(lib.canPostpone(null), false);
});

// ---------- 数据访问：只改 plan_id/ord ----------
function matches(row, f) {
  return f.list ? f.list.indexOf(row[f.c]) >= 0 : row[f.c] === f.v;
}
function makeDb(seed) {
  const tables = {};
  Object.keys(seed || {}).forEach((k) => {
    tables[k] = (seed[k] || []).map((r) => ({ ...r }));
  });
  const writes = [];
  const run = (ctx) => {
    const list = (tables[ctx.table] = tables[ctx.table] || []);
    if (ctx.op === "insert") {
      const row = { id: `new-${list.length + 1}`, ...ctx.row };
      list.push(row);
      return { data: [row], error: null };
    }
    const hit = list.filter((r) => ctx.filters.every((f) => matches(r, f)));
    if (ctx.op === "update") {
      writes.push({ table: ctx.table, patch: ctx.patch, filters: ctx.filters });
      hit.forEach((r) => Object.assign(r, ctx.patch));
      return { data: null, error: null };
    }
    return { data: hit, error: null };
  };
  function from(table) {
    const ctx = { table, op: "select", row: null, patch: null, filters: [] };
    const chain = {
      select() {
        return chain;
      },
      insert(row) {
        ctx.op = "insert";
        ctx.row = row;
        return chain;
      },
      update(patch) {
        ctx.op = "update";
        ctx.patch = patch;
        return chain;
      },
      eq(c, v) {
        ctx.filters.push({ c, v });
        return chain;
      },
      in(c, list) {
        ctx.filters.push({ c, list });
        return chain;
      },
      order() {
        return chain;
      },
      then(res, rej) {
        return Promise.resolve(run(ctx)).then(res, rej);
      },
    };
    return chain;
  }
  return { from, writes, tables };
}

function buildApi(db) {
  const dp = {
    async planIdByDate(_uid, date) {
      const rows = db.tables.plans || [];
      return rows.filter((r) => r.plan_date === date)[0] || null;
    },
    async createPlan(uid, date) {
      const row = { id: `plan-${date}`, child_user_id: uid, plan_date: date };
      (db.tables.plans = db.tables.plans || []).push(row);
      return { id: row.id };
    },
    async taskItems(planId) {
      return (db.tables.task_items || []).filter((r) => r.plan_id === planId);
    },
  };
  return lib.buildPostponeApi({ cloud: { database: db }, fail: (e) => new Error(e.message), dp });
}

test("postponeTask：目标计划已存在时只 UPDATE plan_id/ord，不动计时/事件/星星", async () => {
  const db = makeDb({
    plans: [
      { id: "p-today", plan_date: "2026-11-28" },
      { id: "p-tmr", plan_date: "2026-11-29" },
    ],
    task_items: [
      {
        plan_id: "p-today",
        tid: "t1",
        ord: 0,
        status: "pending",
        reward: 1,
        data: { events: [], goal_id: "g1", title: "口算" },
      },
      { plan_id: "p-tmr", tid: "t9", ord: 2, status: "pending" },
    ],
  });
  const api = buildApi(db);
  const res = await api.postponeTask("c1", "p-today", "t1", "2026-11-29");
  assert.equal(res.planId, "p-tmr");
  assert.equal(res.ord, 3, "ord 排在目标计划末尾");
  assert.equal(db.writes.length, 1, "只有一次 UPDATE");
  assert.deepEqual(Object.keys(db.writes[0].patch).sort(), ["ord", "plan_id"], "只改这两列");
  const row = db.tables.task_items.filter((r) => r.tid === "t1")[0];
  assert.equal(row.plan_id, "p-tmr");
  assert.equal(row.status, "pending", "状态列不动");
  assert.equal(row.reward, 1, "奖励列不动");
  assert.deepEqual(
    row.data,
    { events: [], goal_id: "g1", title: "口算" },
    "data 里的事件/目标/标题原样保留"
  );
  assert.equal(db.tables.plans.length, 2, "目标计划已存在就不新建");
});

test("postponeTask：明天没有计划时先建，再挪过去", async () => {
  const db = makeDb({
    plans: [{ id: "p-today", plan_date: "2026-11-28" }],
    task_items: [{ plan_id: "p-today", tid: "t1", ord: 0, status: "pending" }],
  });
  const api = buildApi(db);
  const res = await api.postponeTask("c1", "p-today", "t1", "2026-11-29");
  assert.equal(db.tables.plans.length, 2, "自动建了明天的计划");
  assert.equal(db.tables.plans[1].plan_date, "2026-11-29");
  assert.equal(res.planId, "plan-2026-11-29");
  assert.equal(db.tables.task_items.filter((r) => r.tid === "t1")[0].plan_id, "plan-2026-11-29");
});

test("postponeTask：参数不全直接抛错，绝不写到空计划", async () => {
  const db = makeDb({ plans: [], task_items: [] });
  const api = buildApi(db);
  for (const args of [
    ["", "p", "t", "2026-11-29"],
    ["c", "", "t", "2026-11-29"],
    ["c", "p", "", "2026-11-29"],
    ["c", "p", "t", ""],
  ]) {
    await assert.rejects(() => api.postponeTask(...args));
  }
  assert.equal(db.tables.plans.length, 0);
  assert.equal(db.writes.length, 0);
});

// ---------- WXML / JS 接线守卫 ----------
test("浮层接线：延后按钮只在未开始任务显示，事件转发到 dpSheet.postpone", () => {
  const wxml = src("pages/dp-editor/dp-editor.wxml");
  assert.ok(wxml.includes('wx:if="{{sheetTiming.canPostpone}}"'), "按钮按 canPostpone 显示");
  assert.ok(wxml.includes('catch:tap="sheetPostpone"'), "按钮绑定延后事件");
  const page = src("pages/dp-editor/dp-editor.js");
  assert.ok(page.includes("sheetPostpone(e)"));
  assert.ok(page.includes("sheet.postpone(this, e)"));
  const sheet = src("pages/dp-editor/dpSheet.js");
  assert.ok(sheet.includes("canPostpone: postponeLib.canPostpone(t)"));
  // 只检查 postpone 函数体内不调 persist（文件别处的 persistOrder 属正常保存逻辑）
  const body = sheet.slice(
    sheet.indexOf("async function postpone("),
    sheet.indexOf("module.exports =")
  );
  assert.ok(body.includes("await api.dp.postponeTask("), "走数据访问层");
  assert.ok(!body.includes("persist("), "延后不能再写本地计划，否则会把已挪走的任务写回今天");
  assert.ok(body.includes("x.tid !== cur.tid"), "用 tid 移除本地这条");
});

test("api 接线：buildPostponeApi 挂回 dp 命名空间，api.js 仍守 500 行", () => {
  const api = src("utils/api.js");
  assert.ok(api.includes('require("./taskPostpone")'));
  assert.ok(api.includes("Object.assign(dp, buildPostponeApi("));
  assert.ok(api.split("\n").length <= 500, "api.js 未越 500 行守卫");
});
