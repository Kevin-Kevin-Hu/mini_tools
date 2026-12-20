// 任务写入安全回归 —— 2026-11-18 事故：前端传空数组导致整份计划的任务被删光。
// 护栏分四层：数据库函数不许删行、ord 随任务传、删除走独立 RPC、页面加载前禁止写。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}
function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

// ROOT 指向 miniprogram/，SQL 在仓库根 scripts/，要上两级
const SQL = "../../scripts/mp_task_items_safe.sql";

// ---------- ① 数据库：save_task_items 永不删行 ----------
test("save_task_items 函数体不含 DELETE：纯 upsert，空数组零写入零删除", () => {
  const sql = src(SQL);
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.save_task_items");
  const end = sql.indexOf("CREATE OR REPLACE FUNCTION public.delete_task_item", start);
  assert.ok(start >= 0 && end > start, "两个函数都要在脚本里");
  const body = sql.slice(start, end);
  assert.ok(!/\bDELETE\s+FROM\b/i.test(body), "save_task_items 不许删任何行 —— 这是事故根因");
  assert.ok(!/tid\s+NOT\s+IN/i.test(body), "不许保留 tid NOT IN 全量同步语义");
  assert.ok(body.includes("ON CONFLICT"), "必须是 upsert");
  assert.ok(
    body.includes("COALESCE((e.value->>'ord')::integer"),
    "ord 必须随每条任务传，否则单条保存会打乱排序"
  );
});

test("初始化脚本 mp_star_ledger.sql 不会再装回危险的旧函数", () => {
  const sql = src("../../scripts/mp_star_ledger.sql");
  const start = sql.indexOf("FUNCTION public.save_task_items");
  const end = sql.indexOf("-- 唯一允许删除任务的入口", start);
  assert.ok(start >= 0 && end > start, "要能定位到初始化脚本里的任务函数");
  const body = sql.slice(start, end);
  assert.ok(!/\bDELETE\s+FROM\b/i.test(body), "初始化脚本不许把全量删行的旧函数装回去");
  assert.match(sql, /FUNCTION public\.delete_task_item\(p_plan_id uuid, p_tid text\)/);
});

test("删除任务有独立显式入口，按 plan_id + tid 精确到一条", () => {
  const sql = src(SQL);
  assert.match(
    sql,
    /CREATE OR REPLACE FUNCTION public\.delete_task_item\(p_plan_id uuid, p_tid text\)/
  );
  const s = sql.indexOf("FUNCTION public.delete_task_item");
  const body = sql.slice(s, s + 500);
  assert.match(body, /DELETE FROM public\.task_items WHERE plan_id = p_plan_id AND tid = p_tid/);
  assert.ok(!/tid NOT IN/.test(body), "删除入口也不许批量删");
});

// ---------- ② 序列化：ord 随任务落库 ----------
test("serialize 带 ord：单条保存也能写回正确位置；缺省为 0 不产生 undefined", () => {
  const store = loadReal(path.join(ROOT, "utils/taskEventStore.js"));
  assert.equal(store.serialize({ tid: "t1", ord: 4, title: "x" }).ord, 4);
  assert.equal(store.serialize({ tid: "t1", title: "x" }).ord, 0);
  // 原白名单字段不能因为这次改动丢失
  const row = store.serialize({ tid: "t1", title: "x", goal_id: "g1", status: "done" });
  assert.equal(row.goal_id, "g1");
  assert.equal(row.done, 1);
});

// ---------- ③ api.deleteTask 走独立 RPC ----------
test("api.deleteTask 调 delete_task_item，一次只删一条", async () => {
  const calls = [];
  const cloudStub = {
    cloud: {
      database: {
        rpc: async (name, args) => {
          calls.push([name, args]);
          return { data: true, error: null };
        },
      },
    },
  };
  const api = loadReal(path.join(ROOT, "utils/api.js"), { cloud: cloudStub });
  await api.dp.deleteTask("ff482865-c0d8-4f0b-9a0e-46e825dba539", "2026-11-29", "t1");
  assert.equal(calls.length, 1);
  assert.deepEqual(plain(calls[0]), [
    "delete_task_item",
    { p_child_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539", p_plan_date: "2026-11-29", p_tid: "t1" },
  ]);
});

test("api.saveTasks 传空数组也不报错（纯 upsert 语义，空列表是合法的 no-op）", async () => {
  const calls = [];
  const cloudStub = {
    cloud: {
      database: {
        rpc: async (name, args) => {
          calls.push([name, args]);
          return { data: 0, error: null };
        },
      },
    },
  };
  const api = loadReal(path.join(ROOT, "utils/api.js"), { cloud: cloudStub });
  await api.dp.saveTasks("ff482865-c0d8-4f0b-9a0e-46e825dba539", "2026-11-29", []);
  assert.deepEqual(plain(calls[0]), [
    "save_task_items",
    { p_child_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539", p_plan_date: "2026-11-29", p_items: [] },
  ]);
});

// ---------- ④ 页面守卫：加载前绝不写 ----------
test("编辑页在任务加载完成前禁止任何保存（单条与定序都要拦）", () => {
  const s = src("pages/dp-editor/dp-editor.js");
  assert.ok(s.includes("this._tasksLoaded = false"), "load 开始要把标志置回 false");
  const persist = s.slice(s.indexOf("persist(index"), s.indexOf("onUnload()"));
  assert.match(persist, /if \(!this\._tasksLoaded\) return/, "单条保存要拦加载前");
  const g1 = persist.indexOf("persist(index");
  const g2 = persist.indexOf("persistOrder(", 1);
  assert.ok(g1 >= 0 && g2 > g1, "persistOrder 也要在守卫段里");
  assert.match(persist.slice(g2), /if \(!this\._tasksLoaded\) return/, "定序保存同样要拦加载前");
  assert.match(s, /map\(\(t, i\) => \(\{ \.\.\.t, ord: i \}\)\)/);
});

test("删除任务：先显式删库成功，再改内存", () => {
  const s = src("pages/dp-editor/dpTasks.js");
  const fn = s.slice(s.indexOf("async function removeWithConfirm"), s.indexOf("// ↑↓ 上下移动"));
  assert.match(fn, /api\.dp\.deleteTask\(uid, date, t\.tid\)/);
  assert.ok(
    fn.indexOf("deleteTask") < fn.indexOf("remove(page, e)"),
    "删库成功后才动内存，否则界面和云端会不一致"
  );
});

// ---------- ⑤ 即时保存：每次操作落库，没有防抖窗口 ----------
test("写路径全文无 scheduleSave / _saveTimer / 离开兜底写", () => {
  [
    "pages/dp-editor/dp-editor.js",
    "pages/dp-editor/dpTasks.js",
    "pages/dp-editor/dpSheet.js",
    "pages/dp-editor/dpDrag.js",
    "pages/dp-editor/dpHeader.js",
    "pages/dp-editor/dpCopy.js",
  ].forEach((f) => {
    const s = src(f);
    assert.ok(!s.includes("scheduleSave"), `${f} 不许有防抖保存`);
    assert.ok(!s.includes("_saveTimer"), `${f} 不许有防抖定时器`);
    assert.ok(!s.includes("flushAll"), `${f} 不许有离开兜底整批写`);
  });
});

test("dpTasks 每个改任务的操作都即时落库", () => {
  const s = src("pages/dp-editor/dpTasks.js");
  const insert = s.slice(s.indexOf("function insert("), s.indexOf("function addCustom"));
  assert.match(insert, /page\.persist\(/, "新增任务即时单条落库");
  ["function dup(", "function remove(", "function move("].forEach((fn) => {
    const at = s.indexOf(fn);
    const body = s.slice(at, s.indexOf("\n}", at));
    assert.match(body, /page\.persistOrder\((?:true)?\)/, `${fn} 要即时定序落库`);
  });
});

test("dpDrag 松手即定序、dpSheet 保存即落库", () => {
  const drag = src("pages/dp-editor/dpDrag.js");
  assert.match(drag, /function end\([\s\S]*?page\.persistOrder\(\)/, "拖动松手即时落库");
  const sheet = src("pages/dp-editor/dpSheet.js");
  const save = sheet.slice(sheet.indexOf("function save("), sheet.indexOf("function addAndOpen"));
  assert.match(save, /page\.persist\(/, "浮层保存即时落库");
});
