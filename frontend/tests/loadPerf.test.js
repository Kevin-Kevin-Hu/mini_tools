// 切天加载性能回归：避免「点一下日期要卡半天」反弹。
// 三道护栏：① 单日读取并行 ② 头部只取两列、不拉任务正文 ③ 切天不重复写库。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

// 极简 supabase 风格客户端：记录 select 的列，返回按列裁剪的行。
function makeDb(seed, calls) {
  const tables = {};
  Object.keys(seed || {}).forEach((k) => {
    tables[k] = (seed[k] || []).map((r) => ({ ...r }));
  });
  function from(table) {
    const ctx = { cols: "*", filters: [] };
    const chain = {
      select(cols) {
        ctx.cols = cols || "*";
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
      limit() {
        return chain;
      },
      single() {
        return chain;
      },
      then(res, rej) {
        try {
          calls.push({ table, cols: ctx.cols });
          const list = (tables[table] || []).filter((r) =>
            ctx.filters.every((f) => (f.list ? f.list.indexOf(r[f.c]) >= 0 : r[f.c] === f.v))
          );
          const cols =
            ctx.cols === "*"
              ? null
              : String(ctx.cols)
                  .split(",")
                  .map((s) => s.trim());
          const rows = list.map((r) =>
            cols ? cols.reduce((o, k) => ((o[k] = r[k]), o), {}) : { ...r }
          );
          res({ data: rows, error: null });
        } catch (e) {
          rej(e);
        }
      },
    };
    return chain;
  }
  return { from };
}

test("plan() 单次直查 task_items，不再联 plans 表、不再两段往返", () => {
  const code = src("utils/api.js");
  const start = code.indexOf("async plan(childUserId, date) {");
  const end = code.indexOf("// 头部日期条 / 月历专用", start);
  assert.ok(start >= 0 && end > start, "plan 方法要存在");
  const body = code.slice(start, end);
  assert.match(body, /dp\.taskItems\(childUserId, date\)/, "按 uid + 日期直查任务");
  assert.ok(!body.includes('from("plans")'), "不再查 plans 表");
  assert.ok(!body.includes("Promise.all"), "无联表就无需并行两段查询");
});

test("planDayFlags 只查 task_items 的 plan_date 与 status 两列，不拉任务正文", async () => {
  const calls = [];
  const db = makeDb(
    {
      task_items: [
        {
          id: "t1",
          child_user_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
          plan_date: "2026-11-18",
          status: "done",
          title: "机密标题",
          data: { events: [] },
        },
        {
          id: "t2",
          child_user_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
          plan_date: "2026-11-18",
          status: "pending",
          title: "另一条",
        },
      ],
    },
    calls
  );
  const api = loadReal(path.join(ROOT, "utils/api.js"), {
    cloud: { cloud: { database: db } },
    nickname: { checkNickname: () => null },
    taskTiming: {},
    taskEventStore: {},
    goalApi: () => ({}),
  });
  const rows = await api.dp.planDayFlags("ff482865-c0d8-4f0b-9a0e-46e825dba539");

  assert.deepEqual(
    JSON.parse(JSON.stringify(calls.map((c) => c.cols))),
    ["plan_date, status"],
    "头部单表只取这两列"
  );
  assert.equal(calls.length, 1, "无 plans 联表，一次查询就够");
  assert.deepEqual(JSON.parse(JSON.stringify(rows.map((r) => r.plan_date))), ["2026-11-18"]);
  assert.equal(rows[0].tasks.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(rows[0].tasks)), [
    { status: "done" },
    { status: "pending" },
  ]);
  assert.ok(!JSON.stringify(rows).includes("机密标题"), "任务正文不能被拉进头部数据");
});

test("planDayFlags 只查传入的可见日期，不把孩子所有历史计划拉回来", async () => {
  const db = makeDb(
    {
      task_items: [
        {
          id: "t1",
          child_user_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
          plan_date: "2026-11-18",
          status: "pending",
        },
        {
          id: "t2",
          child_user_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
          plan_date: "2026-10-01",
          status: "pending",
        }, // 范围外
      ],
    },
    []
  );
  const api = loadReal(path.join(ROOT, "utils/api.js"), {
    cloud: { cloud: { database: db } },
    nickname: { checkNickname: () => null },
    taskTiming: {},
    taskEventStore: {},
    goalApi: () => ({}),
  });
  const rows = await api.dp.planDayFlags("ff482865-c0d8-4f0b-9a0e-46e825dba539", ["2026-11-18"]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(rows.map((r) => r.plan_date))),
    ["2026-11-18"],
    "只返回可见日期，范围外的历史任务不返回"
  );
});

test("头部走轻量查询，标记只按可见日期异步补齐，不阻塞页面", () => {
  const code = src("pages/dp-editor/dpHeader.js");
  assert.match(code, /function visibleDates\(page\)/, "只算页面可见的日期");
  assert.match(code, /api\.dp\.planDayFlags\(uid, missing\)/, "只按缺失日期查询");
  assert.match(code, /known\[d\] = "pending"/, "pending 去重防重复请求");
  // 换孩子（onActiveChildChange）本来就要全量拉那个孩子的计划，属预期；画圆点这条链路不许。
  const beforeSwitchUser = code.slice(0, code.indexOf("// 切换孩子"));
  assert.ok(!beforeSwitchUser.includes("api.dp.plans("), "画圆点不许全量拉计划 + 任务正文");
  const lh = code.slice(
    code.indexOf("async function loadHeader"),
    code.indexOf("// 日期条只需重算")
  );
  assert.match(lh, /const flagsP = ensureFlags\(page\)/, "标记异步发起");
  assert.match(lh, /api\.dp\.users\(\)\.catch/, "用户信息与标记并行，任一失败不影响另一块");
  const ca = code.slice(code.indexOf("function calAction"), code.indexOf("// 点了日期条"));
  assert.ok(ca.split("ensureFlags(page)").length - 1 >= 2, "打开月历与翻月都要异步补标记");
});

test("切天就地换计划，不重建整页、不重复落库", () => {
  const head = src("pages/dp-editor/dpHeader.js");
  const editor = src("pages/dp-editor/dp-editor.js");
  // switchDay 就地切，不再 redirectTo
  const sd = head.slice(head.indexOf("async function switchDay"), head.indexOf("// 切换孩子"));
  assert.match(sd, /await page\.switchPlan\(/, "切天走就地换计划");
  assert.ok(!sd.includes("gotoPlan"), "切天不再整页重建");
  assert.ok(!sd.includes("flushAll"), "没有离开兜底写");
  // 就地切只重拉计划+任务，头像/星星/常用任务沿用旧数据
  const sp = editor.slice(editor.indexOf("async switchPlan"), editor.indexOf("// 目标名映射"));
  // WXML 根节点的 loading/error 是「整页骨架」分支：切天碰了它们，整页内容就会被卸载重建
  assert.ok(
    !/loading:\s*true/.test(sp),
    "切天不能置全局 loading（会让整页只剩「加载中…」，视觉上等于整页刷新）"
  );
  assert.ok(
    !/setData\([^)]*error:\s*\(e/.test(sp),
    "切天失败只 toast，不能设 error 把整页换成错误页"
  );
  assert.match(sp, /switching:\s*true/, "切天只开轻量的 switching 提示");
  assert.match(sp, /api\.dp\.plan\(this\.data\.userId, planId\)/, "按 uid + 日期只拉当天任务");
  assert.ok(!sp.includes("loadCommon") && !sp.includes("loadStars"), "不重拉与日期无关的数据");
  assert.match(sp, /header\.renderWeek\(this\)/, "日期条本地重算");
  assert.match(sp, /header\.ensureFlags\(this\)/, "切天后异步补新日期的标记");
  // 切页前等写队列排空 + 关保存闸门，防止旧任务写到新计划上
  assert.match(sp, /await this\._writeChain\.catch/, "切页前等在飞的写完成");
  const setDataAt = sp.indexOf("this.setData({", sp.indexOf("await this._writeChain.catch"));
  const planIdAt = sp.indexOf("planId,", setDataAt);
  assert.ok(
    sp.indexOf("await this._writeChain.catch") < planIdAt && planIdAt > 0,
    "先排空再在 setData 里换 planId，否则串页"
  );
  assert.match(sp, /this\._tasksLoaded = false/, "切页期间关保存闸门");
  // 换孩子仍走整页重建（uid 变了），但不兜底写；切换入口已统一到 activeChild
  const su = head.slice(
    head.indexOf("async function onActiveChildChange"),
    head.indexOf("function gotoPlan")
  );
  assert.match(su, /gotoPlan\(/, "换孩子仍重建");
  assert.ok(!su.includes("flushAll"), "换孩子不兜底写");
  assert.match(su, /await page\._writeChain/, "换孩子先排空在飞的写队列");
});

test("planIdByDate 只按日期探 task_items 有没有任务，不拉任务正文、不多一次往返", async () => {
  const calls = [];
  const db = makeDb(
    {
      task_items: [
        {
          id: "t1",
          child_user_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
          plan_date: "2026-11-19",
          tid: "x",
        },
        {
          id: "t2",
          child_user_id: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
          plan_date: "2026-11-18",
          tid: "y",
        },
      ],
    },
    calls
  );
  const api = loadReal(path.join(ROOT, "utils/api.js"), {
    cloud: { cloud: { database: db } },
    nickname: { checkNickname: () => null },
    taskTiming: {},
    taskEventStore: {},
    goalApi: () => ({}),
  });
  const row = await api.dp.planIdByDate("ff482865-c0d8-4f0b-9a0e-46e825dba539", "2026-11-19");
  assert.equal(row.id, "2026-11-19", "日期即计划 id");
  assert.deepEqual(
    calls.map((c) => c.table),
    ["task_items"],
    "只查 task_items，不再联 plans"
  );
  assert.deepEqual(
    calls.map((c) => c.cols),
    ["plan_date"],
    "只取一列"
  );
  assert.equal(
    await api.dp.planIdByDate("ff482865-c0d8-4f0b-9a0e-46e825dba539", "2026-11-20"),
    null,
    "当天没任务返回 null"
  );
});

test("首页进每日计划复用登录态、只查当天计划 id，不再全量拉计划", () => {
  const code = src("pages/index/index.js");
  const fn = code.slice(code.indexOf("async goDailyPlan"), code.indexOf("// 目标：列表页"));
  assert.match(
    fn,
    /this\.data\.me \|\| \(await auth\.ensureLogin\(\)\)/,
    "优先复用 onShow 已算好的登录态，只有没算好时才兜底登录"
  );
  assert.match(fn, /planId=\$\{today\}/, "日期即计划 id，直接带日期跳转");
  assert.match(fn, /uid=\$\{user\.id\}/, "带上孩子 uid，任务页按 uid + 日期查");
  assert.ok(!fn.includes("api.dp.plans("), "不再全量拉计划 + 任务正文");
  assert.ok(!fn.includes("api.dp.createPlan("), "空日期无需建计划表");
});

test("临时性能诊断日志已从小程序代码清理干净", () => {
  ["utils/api.js", "pages/dp-editor/dp-editor.js", "pages/index/index.js"].forEach((f) => {
    assert.ok(!src(f).includes("[DP-PERF]"), `${f} 不应残留 [DP-PERF] 诊断日志`);
  });
});
