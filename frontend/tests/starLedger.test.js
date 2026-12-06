// 积分账本回归：幂等键、事件分类、余额解释、对账，
// 以及 api 适配层「只走 RPC、绝不整份覆盖 meta / plans.tasks」的守卫。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

const ledger = loadReal(path.join(ROOT, "utils/starLedger.js"));

function loadApi(calls) {
  // require("./cloud") 返回 { cloud, publicConfig }，桩要保持同一形状
  const cloudStub = {
    cloud: {
      database: {
        rpc: async (name, args) => {
          calls.push([name, args]);
          return { data: { balance: 11, applied: true }, error: null };
        },
      },
    },
  };
  return loadReal(path.join(ROOT, "utils/api.js"), { cloud: cloudStub });
}

const T = {
  tid: "t1",
  kind: "task",
  title: "语文预习",
  reward: 1,
  duration_min: 30,
  status: "done",
  done: 1,
  events: [{ type: "finish", at: 1, nonce: "n1" }],
};

test("eventIdOf：由 tid + 事件类型 + nonce 组成，重试复用同一事件得到同一键", () => {
  const ev = { type: "finish", at: 1794653973389, nonce: "n-abc" };
  const a = ledger.eventIdOf("t1", ev);
  assert.equal(a, "task:t1:finish:n-abc");
  assert.equal(ledger.eventIdOf("t1", { ...ev }), a, "同一事件重试必须幂等");
  assert.notEqual(ledger.eventIdOf("t1", { ...ev, nonce: "n-def" }), a);
  assert.notEqual(ledger.eventIdOf("t2", ev), a);
  // 没有 nonce 的老事件退化为时间戳，也不能是空串
  assert.equal(ledger.eventIdOf("t1", { type: "start", at: 42 }), "task:t1:start:42");
});

test("adjustIdOf / redeemIdOf：补差额与兑换都有稳定可辨识的幂等键", () => {
  assert.match(ledger.adjustIdOf("t1", 4, 6, "z1"), /^adjust:t1:4:6:z1$/);
  assert.match(ledger.redeemIdOf("icecream", "z2"), /^redeem:icecream:z2$/);
});

test("kindOf：正数 earn、负数 undo、零 delta 记 event（状态事件也要留痕）", () => {
  assert.equal(ledger.kindOf("finish", 4), "earn");
  assert.equal(ledger.kindOf("undo_finish", -4), "undo");
  assert.equal(ledger.kindOf("start", 0), "event");
});

test("balanceOf / sumOf / reconcile：余额下限 0，账本合计与派生缓存必须对平", () => {
  assert.equal(ledger.balanceOf({ stars: 10 }), 10);
  assert.equal(ledger.balanceOf({ stars: "12" }), 12);
  assert.equal(ledger.balanceOf({ stars: -3 }), 0);
  assert.equal(ledger.balanceOf(null), 0);
  assert.equal(ledger.sumOf(null), 0);
  assert.equal(ledger.sumOf([{ delta: 10 }, { delta: 4 }, { delta: -4 }]), 10);

  const rows = [{ delta: 10 }, { delta: 4 }, { delta: -4 }];
  const r = ledger.reconcile(rows, { stars: 10 });
  // 跨 vm realm 的对象原型不同，deepEqual 会误判 → 逐字段比
  assert.equal(r.expected, 10);
  assert.equal(r.actual, 10);
  assert.equal(r.diff, 0);
  assert.equal(r.balanced, true);
  const bad = ledger.reconcile(rows, { stars: 12 });
  assert.equal(bad.balanced, false);
  assert.equal(bad.diff, 2, "正是线上实测多出来的 2 颗");
});

test("resultOf：统一解释 RPC 返回，余额不足 / 重复兑换都能识别", () => {
  const ok = ledger.resultOf({ balance: 6, applied: true });
  assert.equal(ok.balance, 6);
  assert.equal(ok.applied, true);
  assert.equal(ok.reason, "");
  assert.equal(
    ledger.resultOf({ balance: 1, applied: false, reason: "insufficient" }).reason,
    "insufficient"
  );
  const empty = ledger.resultOf(null);
  assert.equal(empty.balance, null);
  assert.equal(empty.applied, false);
  assert.equal(empty.reason, "");
});

test("完成→撤销→再完成：流水恰好抵消，账本与余额始终对平", () => {
  const evs = [
    { type: "finish", nonce: "n1" },
    { type: "undo_finish", nonce: "n2" },
    { type: "finish", nonce: "n3" },
  ];
  const deltas = [1, -1, 1];
  const rows = [{ delta: 10 }]; // init 基线
  evs.forEach((ev, i) => {
    const id = ledger.eventIdOf("t1", ev);
    assert.equal(new Set(rows.map((r) => r.id)).has(id), false, "同一事件不能记两次");
    rows.push({ id, delta: deltas[i], kind: ledger.kindOf(ev.type, deltas[i]) });
  });
  const meta = { stars: ledger.sumOf(rows) + 10 - 10 };
  const r = ledger.reconcile(rows, { stars: 11 });
  assert.equal(r.balanced, true);
  assert.equal(ledger.balanceOf(meta), 11);
});

test("api.applyStarEvent：一次 rpc 传齐幂等键 / 完整任务 / delta，不碰 plans.tasks", async () => {
  const calls = [];
  const api = loadApi(calls);
  const res = await api.dp.applyStarEvent({
    eventId: "task:t1:finish:n1",
    childId: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
    planId: "p1",
    tid: "t1",
    task: T,
    delta: 1,
    kind: "earn",
    ref: { action: "finish" },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "apply_star_event");
  const a = calls[0][1];
  assert.equal(a.p_event_id, "task:t1:finish:n1");
  assert.equal(a.p_child_id, "ff482865-c0d8-4f0b-9a0e-46e825dba539");
  assert.equal(a.p_tid, "t1");
  assert.equal(a.p_delta, 1);
  assert.equal(a.p_kind, "earn");
  assert.equal(a.p_task.tid, "t1");
  assert.equal(a.p_task.events.length, 1, "完整任务（含事件）必须一起落库");
  assert.equal(res.balance, 11);
});

test("api.saveTasks 走 save_task_items，按 uid + 日期定位（task_items 直挂日期）", async () => {
  const calls = [];
  const api = loadApi(calls);
  await api.dp.saveTasks("ff482865-c0d8-4f0b-9a0e-46e825dba539", "2026-11-29", [T]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "save_task_items");
  assert.equal(calls[0][1].p_child_id, "ff482865-c0d8-4f0b-9a0e-46e825dba539");
  assert.equal(calls[0][1].p_plan_date, "2026-11-29");
  assert.ok(Array.isArray(calls[0][1].p_items));
  assert.equal(calls[0][1].p_items[0].tid, "t1");
});

test("api.updateChildMeta 剔除 stars 并只 patch：旧快照再也冲不掉余额", async () => {
  const calls = [];
  const api = loadApi(calls);
  await api.dp.updateChildMeta("ff482865-c0d8-4f0b-9a0e-46e825dba539", {
    stars: 999,
    wishes: [],
    gifts: [],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "patch_child_meta");
  assert.equal(calls[0][1].p_patch.stars, undefined, "stars 只能由账本函数写");
  assert.deepEqual(calls[0][1].p_patch.wishes, []);
});

test("api.redeemGift 走 redeem_gift，兑换记录与扣星同一次调用", async () => {
  const calls = [];
  const api = loadApi(calls);
  await api.dp.redeemGift({
    eventId: "redeem:icecream:z1",
    childId: "ff482865-c0d8-4f0b-9a0e-46e825dba539",
    cost: 10,
    record: { giftId: "icecream", name: "冰淇淋" },
    ref: { giftId: "icecream", name: "冰淇淋" },
  });
  assert.equal(calls[0][0], "redeem_gift");
  assert.equal(calls[0][1].p_cost, 10);
  assert.equal(calls[0][1].p_event_id, "redeem:icecream:z1");
  // 兑换记录只传「本次这一条」，由服务端 append 进 meta.redeemed。
  // 整份数组传上来会被双端并发时后写的一端冲掉先写的记录。
  assert.equal(calls[0][1].p_ref.record.name, "冰淇淋");
  assert.equal(calls[0][1].p_redeemed.length, 0, "不再整份传兑换记录数组");
});

test("静态守卫：事务函数必须有行锁 + 幂等检查，且不再整体覆盖 plans.tasks", () => {
  const apiSrc = fs.readFileSync(path.join(ROOT, "utils/api.js"), "utf8");
  assert.ok(!apiSrc.includes("update({ tasks })"), "api 不得再整体覆盖 plans.tasks");
  assert.ok(!apiSrc.includes("update({ meta })"), "api 不得再整体覆盖 child_users.meta");
  const sql = fs.readFileSync(path.resolve(ROOT, "../../scripts/mp_star_ledger.sql"), "utf8");
  assert.ok(sql.includes("FOR UPDATE"), "积分函数必须对 child_users 加行锁串行化");
  assert.ok(
    sql.includes("EXISTS (SELECT 1 FROM public.star_ledger WHERE id = p_event_id)"),
    "必须按 event_id 幂等"
  );
  assert.ok(sql.includes("SECURITY INVOKER") || !sql.includes("SECURITY DEFINER"), "不得绕过 RLS");
  assert.ok(sql.includes("UNIQUE (plan_id, tid)"), "task_items 按 tid 唯一，保证单行更新");
});
