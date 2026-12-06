// 「延后1天」回归：延后 = 数据库单事务 postpone_task（行锁 + 校验 + 一次 UPDATE）。
// 前端只负责发一次 RPC，绝不先删本地/查建计划/算 ord——原子性由数据库保证。
// 只有未开始的任务能延后。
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

// ---------- 数据访问：单次 RPC，原子性在数据库 ----------
function makeRpc(result) {
  const calls = [];
  const db = {
    rpc(name, args) {
      calls.push([name, args]);
      return Promise.resolve(typeof result === "function" ? result(name, args) : result);
    },
  };
  return { db, calls };
}

function buildApi(db) {
  return lib.buildPostponeApi({
    cloud: { database: db },
    fail: (e) => new Error((e && e.message) || "rpc error"),
  });
}

test("postponeTask：只发一次 postpone_task RPC，传齐 uid/日期/tid，不查建计划", async () => {
  const { db, calls } = makeRpc({ data: { moved: true, already: false, date: "2026-11-29" } });
  const api = buildApi(db);
  const res = await api.postponeTask(
    "ff482865-c0d8-4f0b-9a0e-46e825dba539",
    "2026-11-28",
    "t1",
    "2026-11-29"
  );
  assert.equal(res.moved, true);
  assert.equal(calls.length, 1, "只有一次往返");
  assert.equal(calls[0][0], "postpone_task");
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0][1])), {
    p_child_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
    p_from_date: "2026-11-28",
    p_tid: "t1",
    p_to_date: "2026-11-29",
  });
});

test("postponeTask：幂等重放返回 already=true，前端照常移除本地这条", async () => {
  const { db } = makeRpc({ data: { moved: true, already: true, date: "2026-11-29" } });
  const api = buildApi(db);
  const res = await api.postponeTask(
    "ff482865-c0d8-4f0b-9a0e-46e825dba539",
    "2026-11-28",
    "t1",
    "2026-11-29"
  );
  assert.equal(res.already, true);
});

test("postponeTask：RPC 报错（0 行/源任务不存在）必须透传，前端据此重拉云端", async () => {
  const { db } = makeRpc({ error: { message: "源任务不存在或已延后" } });
  const api = buildApi(db);
  await assert.rejects(
    () =>
      api.postponeTask("ff482865-c0d8-4f0b-9a0e-46e825dba539", "2026-11-28", "t1", "2026-11-29"),
    /源任务不存在或已延后/
  );
});

test("postponeTask：参数不全直接抛错，不发 RPC", async () => {
  const { db, calls } = makeRpc({ data: null });
  const api = buildApi(db);
  for (const args of [
    ["", "2026-11-28", "t", "2026-11-29"],
    ["c", "", "t", "2026-11-29"],
    ["c", "2026-11-28", "", "2026-11-29"],
    ["c", "2026-11-28", "t", ""],
  ]) {
    await assert.rejects(() => api.postponeTask(...args));
  }
  assert.equal(calls.length, 0, "参数不合法一次都不发");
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
