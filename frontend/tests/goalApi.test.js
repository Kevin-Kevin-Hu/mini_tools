// 目标数据访问层单测：用假 cloud 客户端跑真实的 goalApi 逻辑。
// 钉住的都是「一旦写错就静默丢数据」的地方：
//   ① 可写字段白名单（owner_id / child_user_id 不能被前端随手改）
//   ② appendTasks 当天没有计划时要先建计划，再把「已有 + 新增」整批 upsert
//   ③ goalTasks 要把 plan_date 摊到每条任务上（目标页按日期分组全靠它）
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

const build = loadReal(path.join(ROOT, "utils/goalApi.js"));

function matches(row, f) {
  if (f.list) return f.list.indexOf(row[f.c]) >= 0;
  return row[f.c] === f.v;
}

// 极简 supabase 风格链式客户端：只实现 goalApi 用到的几个方法
function makeDb(seed) {
  const tables = {};
  Object.keys(seed || {}).forEach((k) => {
    tables[k] = (seed[k] || []).map((r) => ({ ...r }));
  });
  const run = (ctx) => {
    const list = (tables[ctx.table] = tables[ctx.table] || []);
    if (ctx.op === "insert") {
      const row = { id: `id-${list.length + 1}`, ...ctx.row };
      list.push(row);
      return { data: [row], error: null };
    }
    const hit = list.filter((r) => ctx.filters.every((f) => matches(r, f)));
    if (ctx.op === "update") {
      hit.forEach((r) => Object.assign(r, ctx.patch));
      return { data: null, error: null };
    }
    if (ctx.op === "delete") {
      hit.forEach((r) => list.splice(list.indexOf(r), 1));
      return { data: null, error: null };
    }
    if (ctx.single) return { data: hit[0] || null, error: null };
    return { data: hit, error: null };
  };
  function from(table) {
    const ctx = {
      table,
      op: "select",
      cols: "*",
      row: null,
      patch: null,
      filters: [],
      single: false,
    };
    const chain = {
      select(cols) {
        ctx.cols = cols || "*";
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
      delete() {
        ctx.op = "delete";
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
      single() {
        ctx.single = true;
        return chain;
      },
      maybeSingle() {
        ctx.single = true;
        return chain;
      },
      then(res, rej) {
        try {
          res(run(ctx));
        } catch (e) {
          rej(e);
        }
      },
    };
    return chain;
  }
  return { database: { from }, tables };
}

function rowToTask(r) {
  return {
    ...(r.data || {}),
    tid: r.tid,
    title: r.title || "",
    status: r.status || "pending",
    ord: Number(r.ord) || 0,
  };
}

function makeApi(seed, dpCalls) {
  const db = makeDb(seed);
  const dp = {
    async createPlan(uid, date, firstStart) {
      dpCalls.push(["createPlan", uid, date, firstStart]);
      const row = { id: `p-new-${dpCalls.length}`, child_user_id: uid, plan_date: date };
      db.tables.plans = db.tables.plans || [];
      db.tables.plans.push(row);
      return { id: row.id };
    },
    async taskItems(planId) {
      dpCalls.push(["taskItems", planId]);
      return [{ tid: "old", title: "已有任务" }];
    },
    async saveTasks(planId, list) {
      dpCalls.push(["saveTasks", planId, list.map((t) => t.title)]);
    },
  };
  const api = build({
    cloud: db,
    fail: (e) => new Error((e && e.message) || "db error"),
    rowToTask,
    dp,
  });
  return { api, db };
}

test("createGoal：补 child_user_id / created_by，多余字段一律不落库", async () => {
  const calls = [];
  const { api, db } = makeApi({ goals: [] }, calls);
  const row = await api.createGoal("child-1", {
    title: "暑假数学",
    weight: 3,
    // 这三个必须被白名单挡掉：写了就等于能把行「送」给家庭外的人
    owner_id: "someone-else",
    id: "fake-id",
    created_at: "1999-01-01",
    whatever: 1,
  });
  assert.equal(row.child_user_id, "child-1");
  assert.equal(row.created_by, "parent");
  assert.equal(row.title, "暑假数学");
  assert.equal(row.weight, 3);
  assert.equal(row.owner_id, undefined);
  assert.equal(row.id, "id-1"); // 用的是库生成的 id，不是前端塞的
  assert.equal(db.tables.goals[0].whatever, undefined);
});

test("updateGoal：只写白名单字段，并带上 updated_at", async () => {
  const calls = [];
  const { api, db } = makeApi({ goals: [{ id: "g1", title: "旧", weight: 1 }] }, calls);
  await api.updateGoal("g1", { weight: 5, owner_id: "hacker", child_user_id: "other" });
  const g = db.tables.goals[0];
  assert.equal(g.weight, 5);
  assert.equal(g.owner_id, undefined);
  assert.equal(g.child_user_id, undefined);
  assert.ok(g.updated_at, "要写 updated_at");
});

test("planByDate：当天有计划返回该行，没有返回 null", async () => {
  const calls = [];
  const { api } = makeApi(
    {
      plans: [
        { id: "p1", child_user_id: "c1", plan_date: "2026-08-01" },
        { id: "p2", child_user_id: "c2", plan_date: "2026-08-01" },
      ],
    },
    calls
  );
  assert.equal((await api.planByDate("c1", "2026-08-01")).id, "p1");
  assert.equal(await api.planByDate("c1", "2026-08-02"), null);
});

test("goalTasks：扁平返回并带 plan_id / plan_date", async () => {
  const calls = [];
  const { api } = makeApi(
    {
      plans: [
        { id: "p1", child_user_id: "c1", plan_date: "2026-08-01" },
        { id: "p2", child_user_id: "c1", plan_date: "2026-08-02" },
      ],
      task_items: [
        { id: "i1", plan_id: "p1", tid: "t1", title: "口算", data: { goal_id: "g1" } },
        { id: "i2", plan_id: "p2", tid: "t2", title: "应用题", data: {} },
      ],
    },
    calls
  );
  const list = await api.goalTasks("c1");
  assert.equal(list.length, 2);
  assert.equal(list[0].plan_date, "2026-08-01");
  assert.equal(list[0].goal_id, "g1");
  assert.equal(list[1].plan_date, "2026-08-02");
  assert.equal(list[1].tid, "t2");
});

test("goalTasks：一个计划都没有时直接返回空，不再发第二次查询", async () => {
  const calls = [];
  const { api } = makeApi({ plans: [], task_items: [] }, calls);
  // 注意：返回值来自 vm 沙箱，跨 realm 的数组不能用 deepEqual（原型不同）
  const list = await api.goalTasks("c1");
  assert.equal(list.length, 0);
});

test("appendTasks：当天没有计划 → 先建计划，再整批 upsert 已有 + 新增", async () => {
  const calls = [];
  const { api } = makeApi({ plans: [] }, calls);
  const planId = await api.appendTasks("c1", "2026-08-03", [
    { tid: "n1", title: "口算 10 道", goal_id: "g1" },
    { tid: "n2", title: "  ", goal_id: "g1" }, // 空标题被过滤
  ]);
  assert.equal(planId, "p-new-1");
  assert.deepEqual(calls[0], ["createPlan", "c1", "2026-08-03", "07:00"]);
  assert.deepEqual(calls[1], ["taskItems", "p-new-1"]);
  assert.deepEqual(calls[2], ["saveTasks", "p-new-1", ["已有任务", "口算 10 道"]]);
});

test("appendTasks：当天已有计划 → 不重复建计划", async () => {
  const calls = [];
  const { api } = makeApi(
    { plans: [{ id: "p9", child_user_id: "c1", plan_date: "2026-08-03" }] },
    calls
  );
  const planId = await api.appendTasks("c1", "2026-08-03", [{ tid: "n1", title: "读书" }]);
  assert.equal(planId, "p9");
  assert.equal(calls.filter((c) => c[0] === "createPlan").length, 0);
  assert.deepEqual(calls[calls.length - 1], ["saveTasks", "p9", ["已有任务", "读书"]]);
});

test("appendTasks：全是空标题 → 什么都不做，返回 null", async () => {
  const calls = [];
  const { api } = makeApi({ plans: [] }, calls);
  assert.equal(await api.appendTasks("c1", "2026-08-03", [{ title: " " }, null]), null);
  assert.equal(calls.length, 0);
});

test("deleteGoal：只删目标本身（任务在 task_items 里不受影响）", async () => {
  const calls = [];
  const { api, db } = makeApi(
    { goals: [{ id: "g1" }, { id: "g2" }], task_items: [{ id: "i1" }] },
    calls
  );
  await api.deleteGoal("g1");
  assert.deepEqual(
    db.tables.goals.map((g) => g.id),
    ["g2"]
  );
  assert.equal(db.tables.task_items.length, 1);
});
