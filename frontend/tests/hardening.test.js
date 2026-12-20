// 2026-12-06 商业化前加固回归：写队列串页 / 原子数组追加 / 级联删除 / 全量拉取上限。
// 这几件事的共同点：出错时都是「静默丢数据」或「界面与云端不一致」，很难靠肉眼发现，
// 所以钉死成静态守卫 + 运行时行为断言。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

const toasts = [];
const quotaCalls = [];
const wxStub = { showToast: (o) => toasts.push(o), showModal: () => {} };
// quotaApi 打桩：分类逻辑本身在 membership.test.js 用真模块测，这里只验接线
const quotaStub = {
  isQuotaError: (m) => typeof m === "string" && m.indexOf("额度不足") === 0,
  notifyQuotaError: (m) => quotaCalls.push(m),
};

// ---------- ① 写队列：失败重拉必须排在队列里被 await ----------
function loadWriter(events, planImpl) {
  const apiStub = {
    dp: {
      async plan(uid, date) {
        events.push(["plan", uid, date]);
        if (planImpl) return planImpl(uid, date);
        await new Promise((r) => setTimeout(r, 5));
        return { plan: { id: date, user_id: uid, plan_date: date }, tasks: [] };
      },
    },
  };
  return loadReal(
    path.join(ROOT, "pages/dp-editor/dpWrite.js"),
    {
      "utils/api": apiStub,
      "utils/quotaApi": quotaStub,
      "utils/taskEventStore": { hydrate: (id, tasks) => tasks || [] },
      dpHeader: { dateTextOf: (d) => d },
    },
    { wx: wxStub }
  );
}

function page(planId) {
  return {
    data: { planId, userId: "u1" },
    setData() {},
    refresh() {},
  };
}

test("重拉按需：仅成功且标记要重拉时才拉，失败重拉由调用点决定，都在队列内 await", async () => {
  const events = [];
  const writer = loadWriter(events);
  const p = page("2026-12-01");
  // job1 失败 + reloadOnFail=true → 失败重拉
  const c1 = writer.enqueue(
    p,
    async () => {
      events.push("job1");
      throw new Error("网络断了");
    },
    true
  );
  // job2 成功但 reloadOnSuccess 缺省 → 不重拉（编辑标题等不动顺序的写）
  const c2 = writer.enqueue(
    p,
    async () => {
      events.push("job2");
    },
    false
  );
  // job3 成功且 reloadOnSuccess=true → 成功重拉（状态变更/新建）
  const c3 = writer.enqueue(
    p,
    async () => {
      events.push("job3");
    },
    false,
    true
  );
  await c1;
  await c2;
  await c3;
  assert.deepEqual(
    events,
    ["job1", ["plan", "u1", "2026-12-01"], "job2", "job3", ["plan", "u1", "2026-12-01"]],
    "只有标记要重拉的写才拉，且夹在写之间被 await（不发射后不管、不拖到队列最后）"
  );
});

test("重拉只认失败那一刻的那一天：页面已经切走就不去覆盖别的天", async () => {
  const events = [];
  const writer = loadWriter(events);
  const p = page("2026-12-01");
  const c = writer.enqueue(
    p,
    async () => {
      // 写失败的同时用户切到了另一天
      p.data.planId = "2026-12-08";
      throw new Error("网络断了");
    },
    true
  );
  await c;
  assert.deepEqual(events, [], "页面已切走，重拉不该再发请求覆盖新的一天");
});

test("页面留在原来那天时，重拉照常发生并把云端版本贴回", async () => {
  const events = [];
  const writer = loadWriter(events);
  const p = page("2026-12-01");
  let applied = null;
  p.setData = (patch) => {
    applied = patch;
  };
  const c = writer.enqueue(
    p,
    async () => {
      throw new Error("网络断了");
    },
    true
  );
  await c;
  assert.equal(events.length, 1, "重拉发了一次请求");
  assert.ok(applied && applied.tasks, "重拉后把任务贴回页面");
});

test("过期响应（串页）：代号被覆盖后这份响应直接丢弃", () => {
  const writer = loadWriter([]);
  const p = page("2026-12-01");
  const g1 = writer.beginLoad(p);
  assert.equal(writer.isStale(p, g1), false, "刚领的代号不过期");
  const g2 = writer.beginLoad(p);
  assert.equal(writer.isStale(p, g1), true, "期间又切了一次，旧代号作废");
  assert.equal(writer.isStale(p, g2), false);
});

// ---------- ①b 额度不足的呈现：升级引导弹窗，不弹通用「保存失败」 ----------
test("额度不足：写失败走升级引导，普通失败仍走通用 toast", async () => {
  toasts.length = 0;
  quotaCalls.length = 0;
  const writer = loadWriter([]);
  const p = page("2026-12-01");
  await writer.enqueue(
    p,
    async () => {
      throw new Error(
        "额度不足：今日新建任务次数已用完（剩余 0），升级青铜/钻石会员可获得更多额度"
      );
    },
    true
  );
  assert.equal(quotaCalls.length, 1, "「额度不足：」前缀必须进升级引导");
  assert.equal(toasts.length, 0, "重试解决不了额度问题，不弹通用保存失败 toast");

  quotaCalls.length = 0;
  toasts.length = 0;
  await writer.enqueue(
    p,
    async () => {
      throw new Error("网络断了");
    },
    false
  );
  assert.equal(quotaCalls.length, 0, "普通错误不进升级引导");
  assert.equal(toasts.length, 1, "普通错误仍提示保存失败");
});

// ---------- ② 编辑页：切天 / 写失败都走同一套代号与重拉语义 ----------
test("编辑页：load 与 switchPlan 都用代号丢弃过期响应，写失败也会重拉", () => {
  const s = src("pages/dp-editor/dp-editor.js");
  assert.match(s, /writer\.beginLoad\(this\)/, "拉数据要领代号");
  assert.match(s, /writer\.isStale\(this, gen\)/, "回来先校验代号，过期就丢弃");
  // 写失败要重拉：单条保存与整批定序都要（第 2 参 reloadOnFail=true）
  const persist = s.slice(s.indexOf("persist(index"), s.indexOf("onUnload()"));
  assert.match(persist, /enqueueWrite\(async[\s\S]*?\}, true, reorder\);/, "persist 失败要重拉");
  assert.match(
    persist,
    /persistOrder\(reorder\)[\s\S]*?\}, true, reorder\);/,
    "persistOrder 失败要重拉"
  );
  // persist 按 tid 认任务：队列等待期间数组可能移位，照下标写会写错行
  assert.match(persist, /findIndex\(\(x\) => x && x\.tid === tid\)/, "按 tid 找任务，不按下标");
});

test("写队列实现独立成文件，且重拉被塞回队列（不是发射后不管）", () => {
  const s = src("pages/dp-editor/dpWrite.js");
  const catchBlock = s.slice(s.indexOf(".catch("), s.indexOf("module.exports"));
  assert.match(catchBlock, /return reload\(page, target\)/, "重拉要 return 出去被 await");
  assert.ok(
    !/\.catch\([^)]*\)\s*\{\s*this\.load\(\)/.test(s),
    "不许再出现 this.load() 这种发射后不管的重拉"
  );
  assert.match(s, /page\.data\.planId !== planId/, "重拉要认准失败那一刻的那一天");
});

// ---------- ③ 原子数组追加：心愿 / 勋章 / 徽章不许整份覆盖 ----------
test("写入的目标日期在入队时就锁定：job 执行时页面已切天也不会写错计划", () => {
  const s = src("pages/dp-editor/dp-editor.js");
  const persist = s.slice(s.indexOf("persist(index"), s.indexOf("onUnload()"));
  assert.match(persist, /const planId = this\.data\.planId;/, "入队时锁定日期");
  assert.ok(
    !/api\.dp\.saveTasks?\(this\.data\.userId, this\.data\.planId/.test(persist),
    "job 执行时不能现读当前页面的日期（会串页）"
  );
  const sheet = src("pages/dp-editor/dpSheet.js");
  assert.ok(
    !sheet.includes("api.dp.postponeTask(page.data.userId"),
    "延后也要用锁定好的 uid / 日期"
  );
});

test("meta 数组（wishes / medals / badges）一律走 mutate_meta_array 原子变更", () => {
  ["pages/gifts/gifts.js", "pages/wishlist/wishlist.js", "pages/goals/goMedal.js"].forEach((f) => {
    const s = src(f);
    assert.ok(!/patchChildMeta\([^)]*\{[^}]*wishes/.test(s), `${f} 不许整份覆盖 wishes`);
    assert.ok(!/patchChildMeta\([^)]*\{[^}]*medals/.test(s), `${f} 不许整份覆盖 medals`);
  });
  const gifts = src("pages/gifts/gifts.js");
  assert.match(gifts, /mutateMetaArray\(/, "心愿追加走原子变更");
  const wishlist = src("pages/wishlist/wishlist.js");
  assert.match(wishlist, /mutateMetaArray\(/, "心愿移除走原子变更");
  const life = src("pages/goal-detail/gdLifecycle.js");
  assert.match(life, /mutateMetaArray\(/, "徽章领取走原子变更");
});

test("api.mutateMetaArray 调 mutate_meta_array，参数齐全", async () => {
  const calls = [];
  const cloudStub = {
    cloud: {
      database: {
        rpc: async (name, args) => {
          calls.push([name, args]);
          return { data: [], error: null };
        },
      },
    },
  };
  const api = loadReal(path.join(ROOT, "utils/api.js"), { cloud: cloudStub });
  await api.dp.mutateMetaArray(
    "ff482865-c0d8-4f0b-9a0e-46e825dba539",
    "wishes",
    "add",
    { name: "冰淇淋" },
    { name: "冰淇淋" }
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "mutate_meta_array");
  assert.equal(calls[0][1].p_key, "wishes");
  assert.equal(calls[0][1].p_op, "add");
  assert.equal(calls[0][1].p_item.name, "冰淇淋");
  assert.equal(calls[0][1].p_match.name, "冰淇淋");
});

test("兑换记录只传本次这一条，由服务端 append（不整份覆盖）", async () => {
  const calls = [];
  const cloudStub = {
    cloud: {
      database: {
        rpc: async (name, args) => {
          calls.push([name, args]);
          return { data: { balance: 5, applied: true }, error: null };
        },
      },
    },
  };
  const api = loadReal(path.join(ROOT, "utils/api.js"), { cloud: cloudStub });
  await api.dp.redeemGift({
    eventId: "redeem:g1:z1",
    childId: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
    cost: 10,
    record: { giftId: "g1", name: "冰淇淋" },
    ref: { giftId: "g1", name: "冰淇淋" },
  });
  assert.equal(calls[0][0], "redeem_gift");
  assert.equal(calls[0][1].p_ref.record.name, "冰淇淋", "本次这条要带在 p_ref.record");
  assert.equal(calls[0][1].p_redeemed.length, 0, "不再整份传兑换记录");
});

// ---------- ④ 删孩子不留孤儿 / profile 不造重复行 ----------
test("删孩子走 delete_child_cascade：一次事务清任务、流水、目标、常用任务", async () => {
  const calls = [];
  const cloudStub = {
    cloud: {
      database: {
        rpc: async (name, args) => {
          calls.push([name, args]);
          return { data: { ledger_deleted: 3 }, error: null };
        },
        from: () => {
          throw new Error("不该直连删表");
        },
      },
    },
  };
  const api = loadReal(path.join(ROOT, "utils/api.js"), { cloud: cloudStub });
  await api.dp.deleteUser("ff482865-c0d8-4f0b-9a0e-46e825dba539");
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "delete_child_cascade");
  assert.equal(calls[0][1].p_child_id, "ff482865-c0d8-4f0b-9a0e-46e825dba539");
});

test("profile 写入用 upsert（owner_id 唯一），不再「查了没有再插」", () => {
  const s = src("utils/api.js");
  const fn = s.slice(
    s.indexOf("async function upsertProfile"),
    s.indexOf("function genFamilyCode")
  );
  assert.match(fn, /\.upsert\(/, "主路径要用 upsert");
  assert.match(fn, /onConflict: "owner_id"/, "冲突目标是 owner_id");
  // 兜底分支（网关不支持 on_conflict 时才走）允许有 insert，但必须在 upsert 之后
  const fallbackAt = fn.indexOf("兜底");
  assert.ok(fallbackAt > 0, "要有兜底说明");
  assert.ok(fn.indexOf(".upsert(") < fallbackAt, "主路径是 upsert，不是先查后插");
});

// ---------- ⑤ 全量拉取上限：只查当天，不再有「拉全部天」的接口 ----------
test("全仓不再有「拉这个孩子所有天的任务」的全量接口", () => {
  const s = src("utils/api.js");
  assert.ok(!/async plans\(/.test(s), "api 不再提供全量 plans()");
  ["pages/dp-editor/dpCopy.js", "pages/dp-editor/dpHeader.js", "pages/index/index.js"].forEach(
    (f) => {
      assert.ok(!src(f).includes("api.dp.plans("), `${f} 不许全量拉计划 + 任务正文`);
    }
  );
  const copy = src("pages/dp-editor/dpCopy.js");
  assert.match(copy, /api\.dp\.planIdByDate\(/, "复制计划只探目标日有没有任务");
});

test("目标页拉任务分页累加：超过单次上限也不少拉", () => {
  const s = src("utils/goalApi.js");
  assert.match(s, /\.range\(/, "要按 range 分页");
  assert.match(s, /if \(rows\.length < PAGE\) break;/, "不满一页才算拉完");
});

// ---------- ⑥ 家庭码：8 位抗枚举，老的 6 位继续能用 ----------
test("新建家庭码 8 位（抗枚举），加入时不校验长度（老的 6 位码仍可用）", () => {
  const s = src("utils/api.js");
  const fn = s.slice(s.indexOf("function genFamilyCode"), s.indexOf("// ---------- 小程序用户域"));
  assert.match(fn, /i < 8/, "家庭码 8 位");
  const join = s.slice(s.indexOf("async joinFamily"), s.indexOf("async renameFamily"));
  assert.ok(!/length\s*[!=<>]=?\s*6/.test(join), "加入时不要按长度卡死，老码也得能进");
  const mine = src("pages/mine/mine.js");
  assert.ok(!mine.includes("6 位家庭码"), "文案不再说死 6 位");
});
