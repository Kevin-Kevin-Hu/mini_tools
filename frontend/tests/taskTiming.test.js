// 任务计时纯逻辑单测：三态状态机 / 一轮计时 / 撤销 / 补录 / 事件重放 / 老数据迁移
import { test } from "node:test";
import assert from "node:assert/strict";
import timing from "../miniprogram/utils/taskTiming.js";
import store from "../miniprogram/utils/taskEventStore.js";

const { STATUS, ACTION, transit, migrateTask, migrateTasks, replay, cardOf } = timing;
const T0 = new Date(2026, 10, 14, 8, 0, 0).getTime();
const MIN = 60000;

function task(patch = {}) {
  return {
    kind: "task",
    title: "语文预习",
    duration_min: 30,
    reward: 4,
    tid: "t1",
    ...timing.freshFields(),
    ...patch,
  };
}

test("常量与 tid：三态齐全、tid 不重复、freshFields 是一轮未跑的状态", () => {
  assert.deepEqual(STATUS, { PENDING: "pending", RUNNING: "running", DONE: "done" });
  assert.equal(Object.keys(ACTION).length, 5);
  assert.equal(timing.freshFields().status, STATUS.PENDING);
  assert.equal(timing.freshFields().started_at, null);
  assert.deepEqual(timing.freshFields().events, []);
  const ids = new Set(Array.from({ length: 50 }, () => timing.newTid()));
  assert.equal(ids.size, 50);
});

test("normalizeStatus：兼容没有 status 的老数据（done 影子字段）", () => {
  assert.equal(timing.normalizeStatus({ done: 1 }), STATUS.DONE);
  assert.equal(timing.normalizeStatus({ done: 0 }), STATUS.PENDING);
  assert.equal(timing.normalizeStatus({}), STATUS.PENDING);
  assert.equal(timing.normalizeStatus({ status: "running", done: 1 }), STATUS.RUNNING);
  assert.equal(timing.normalizeStatus({ status: "bogus", done: 1 }), STATUS.DONE);
});

test("migrateTask：老任务确定性 tid、done→已完成·未计时、影子字段同步", () => {
  const old = { kind: "task", title: "预习", done: 1, reward: 4, duration_min: 30 };
  const a = migrateTask(old, "plan42", 2);
  const b = migrateTask(old, "plan42", 2);
  assert.equal(a.tid, "plan42:2");
  assert.equal(a.tid, b.tid, "同一份老计划多次加载 tid 必须一致");
  assert.equal(a.status, STATUS.DONE);
  assert.equal(a.done, 1);
  assert.equal(a.started_at, null, "不能编造开始时间");
  assert.equal(a.finished_at, null);
  assert.equal(a.timing_source, "legacy");
  assert.deepEqual(a.events, []);
  const pending = migrateTask({ done: 0 }, "plan42", 0);
  assert.equal(pending.status, STATUS.PENDING);
  assert.equal(pending.done, 0);
  assert.equal(pending.timing_source, "");
  // 已有 tid/status 的新任务原样保留，不重新生成
  const modern = migrateTask(task({ tid: "abc", status: STATUS.RUNNING }), "plan42", 7);
  assert.equal(modern.tid, "abc");
  assert.equal(modern.status, STATUS.RUNNING);
});

test("migrateTasks：过滤脏数据，索引按原位置生成 tid", () => {
  const out = migrateTasks(
    [null, { title: "A", done: 0 }, undefined, { title: "B", done: 1 }],
    "p9"
  );
  assert.equal(out.length, 2);
  assert.equal(out[0].tid, "p9:1");
  assert.equal(out[1].tid, "p9:3");
  assert.deepEqual(migrateTasks(null, "p"), []);
});

test("start：待开始→进行中，记开始时间、追加事件、不加星", () => {
  const r = transit(task(), ACTION.START, T0, "n1");
  assert.equal(r.ok, true);
  assert.equal(r.task.status, STATUS.RUNNING);
  assert.equal(r.task.started_at, T0);
  assert.equal(r.task.finished_at, null);
  assert.equal(r.task.timing_source, "auto");
  assert.equal(r.task.done, 0);
  assert.equal(r.starDelta, 0);
  assert.deepEqual(r.task.events, [{ type: "start", at: T0, nonce: "n1" }]);
});

test("不支持重新开始第二轮：已完成再 start 被拒，start 两次也不产生两轮", () => {
  const running = transit(task(), ACTION.START, T0, "n1").task;
  assert.equal(transit(running, ACTION.START, T0 + MIN, "n2").ok, false);
  const done = transit(running, ACTION.FINISH, T0 + 30 * MIN, "n2").task;
  const again = transit(done, ACTION.START, T0 + 60 * MIN, "n3");
  assert.equal(again.ok, false);
  assert.equal(again.reason, "not-pending");
  assert.equal(done.started_at, T0, "原开始时间不被覆盖");
});

test("finish：进行中→已完成，记完成时间、结算 +reward，实际用时可算", () => {
  const running = transit(task(), ACTION.START, T0, "n1").task;
  const r = transit(running, ACTION.FINISH, T0 + 32 * MIN, "n2");
  assert.equal(r.ok, true);
  assert.equal(r.task.status, STATUS.DONE);
  assert.equal(r.task.done, 1);
  assert.equal(r.task.finished_at, T0 + 32 * MIN);
  assert.equal(r.starDelta, 4);
  assert.equal(timing.elapsedMinutes(r.task, T0 + 999 * MIN), 32);
  assert.equal(r.task.events.length, 2);
  assert.equal(transit(r.task, ACTION.FINISH, T0 + 40 * MIN, "n3").ok, false);
});

test("pending 直接完成 = 未计时完成，不编造开始时间但仍结算星星", () => {
  const r = transit(task(), ACTION.FINISH, T0 + 10 * MIN, "n1");
  assert.equal(r.task.status, STATUS.DONE);
  assert.equal(r.task.started_at, null);
  assert.equal(r.task.timing_source, "untimed");
  assert.equal(r.starDelta, 4);
  assert.equal(timing.elapsedMinutes(r.task, T0), null);
  assert.equal(cardOf(r.task, T0).detailText, "未计时完成");
});

test("撤销开始：回到待开始并清空开始时间，事件保留历史", () => {
  const running = transit(task(), ACTION.START, T0, "n1").task;
  const r = transit(running, ACTION.UNDO_START, T0 + 5 * MIN, "n2");
  assert.equal(r.task.status, STATUS.PENDING);
  assert.equal(r.task.started_at, null);
  assert.equal(r.task.timing_source, "");
  assert.equal(r.starDelta, 0);
  assert.deepEqual(
    r.task.events.map((e) => e.type),
    ["start", "undo_start"],
    "撤销不删历史"
  );
});

test("撤销完成：回到进行中、沿用原开始时间、扣回星星、记住原完成时间", () => {
  const running = transit(task(), ACTION.START, T0, "n1").task;
  const done = transit(running, ACTION.FINISH, T0 + 20 * MIN, "n2").task;
  const r = transit(done, ACTION.UNDO_FINISH, T0 + 25 * MIN, "n3");
  assert.equal(r.task.status, STATUS.RUNNING);
  assert.equal(r.task.started_at, T0, "沿用原开始时间，不开新一轮");
  assert.equal(r.task.finished_at, null);
  assert.equal(r.task.last_finished_at, T0 + 20 * MIN);
  assert.equal(r.task.done, 0);
  assert.equal(r.starDelta, -4);
});

test("撤销完成后再完成：沿用原完成时间，不新增一轮，星星不会重复累加", () => {
  const running = transit(task(), ACTION.START, T0, "n1").task;
  const done = transit(running, ACTION.FINISH, T0 + 20 * MIN, "n2").task;
  const back = transit(done, ACTION.UNDO_FINISH, T0 + 25 * MIN, "n3").task;
  const r = transit(back, ACTION.FINISH, T0 + 90 * MIN, "n4");
  assert.equal(r.task.status, STATUS.DONE);
  assert.equal(r.task.started_at, T0);
  assert.equal(r.task.finished_at, T0 + 20 * MIN, "沿用原完成时间");
  assert.equal(r.starDelta, 4, "只结算一次（撤销时已扣回）");
  assert.equal(timing.elapsedMinutes(r.task, T0), 20);
  assert.deepEqual(
    r.task.events.map((e) => e.type),
    ["start", "finish", "undo_finish", "finish"]
  );
});

test("未计时完成撤销：回到待开始而不是进行中", () => {
  const done = transit(task(), ACTION.FINISH, T0, "n1").task;
  const r = transit(done, ACTION.UNDO_FINISH, T0 + MIN, "n2");
  assert.equal(r.task.status, STATUS.PENDING);
  assert.equal(r.starDelta, -4);
});

test("补录：手工修正时间并标注 manual，非法动作被拒", () => {
  const r = transit(task(), ACTION.MANUAL, T0, "n1", {
    started_at: T0 - 10 * MIN,
    finished_at: T0 + 20 * MIN,
  });
  assert.equal(r.task.status, STATUS.DONE);
  assert.equal(r.task.timing_source, "manual");
  assert.equal(timing.elapsedMinutes(r.task, T0), 30);
  assert.equal(r.starDelta, 4);
  assert.equal(r.task.events[0].patch.finished_at, T0 + 20 * MIN);
  assert.equal(transit(task(), "bogus", T0, "n").ok, false);
  assert.equal(transit(null, ACTION.START, T0, "n").ok, false);
  // 只补开始时间 → 进行中
  const onlyStart = transit(task(), ACTION.MANUAL, T0, "n", { started_at: T0 });
  assert.equal(onlyStart.task.status, STATUS.RUNNING);
  assert.equal(onlyStart.starDelta, 0);
});

test("rewardDelta：只在进出已完成时结算，reward=0 不返回 -0", () => {
  assert.equal(timing.rewardDelta(STATUS.PENDING, STATUS.DONE, 4), 4);
  assert.equal(timing.rewardDelta(STATUS.RUNNING, STATUS.DONE, 4), 4);
  assert.equal(timing.rewardDelta(STATUS.DONE, STATUS.RUNNING, 4), -4);
  assert.equal(timing.rewardDelta(STATUS.PENDING, STATUS.RUNNING, 4), 0);
  assert.equal(timing.rewardDelta(STATUS.DONE, STATUS.PENDING, 0), 0);
  assert.ok(Object.is(timing.rewardDelta(STATUS.DONE, STATUS.PENDING, 0), 0));
  assert.equal(timing.rewardDelta(STATUS.DONE, STATUS.PENDING, "abc"), 0);
  assert.equal(timing.rewardDelta(STATUS.DONE, STATUS.PENDING, -5), 0);
});

test("replay：从事件序列重建状态，过期快照不会带偏，事件数组原样保留", () => {
  const events = [
    { type: "start", at: T0, nonce: "a" },
    { type: "finish", at: T0 + 15 * MIN, nonce: "b" },
    { type: "undo_finish", at: T0 + 16 * MIN, nonce: "c" },
  ];
  // 故意给一个过期的 done 快照：重放必须以事件为准得到 running
  const stale = task({ status: STATUS.DONE, done: 1, finished_at: T0 + 99 * MIN });
  const r = replay(stale, events);
  assert.equal(r.status, STATUS.RUNNING);
  assert.equal(r.started_at, T0);
  assert.equal(r.finished_at, null);
  assert.equal(r.last_finished_at, T0 + 15 * MIN);
  assert.equal(r.tid, "t1");
  assert.deepEqual(r.events, events);
  assert.equal(r.events.length, 3, "重放不能把事件再追加一遍");
  // 非法事件跳过
  const withJunk = replay(task(), [null, { type: "wat", at: T0 }, events[0]]);
  assert.equal(withJunk.status, STATUS.RUNNING);
});

test("fmtHm：耗时统一「xx时xx分」，分钟补零，负数/脏数据收敛到 0时00分", () => {
  assert.equal(timing.fmtHm(0), "0时00分");
  assert.equal(timing.fmtHm(7), "0时07分");
  assert.equal(timing.fmtHm(32), "0时32分");
  assert.equal(timing.fmtHm(60), "1时00分");
  assert.equal(timing.fmtHm(65), "1时05分");
  assert.equal(timing.fmtHm(125), "2时05分");
  assert.equal(timing.fmtHm(-3), "0时00分");
  assert.equal(timing.fmtHm("abc"), "0时00分");
  assert.equal(timing.fmtMinutes(30), "30 分钟", "预计时长仍是分钟口径");
});

test("elapsedMinutes / fmtClock / isStale", () => {
  assert.equal(timing.elapsedMinutes(task(), T0), null);
  assert.equal(timing.elapsedMinutes({ started_at: T0, finished_at: T0 + 45 * MIN }, T0), 45);
  assert.equal(timing.elapsedMinutes({ started_at: T0 }, T0 + 12 * MIN), 12);
  assert.equal(timing.elapsedMinutes({ started_at: T0 }, T0 - MIN), 0, "未来时间不产生负数");
  assert.equal(timing.fmtClock(T0), "08:00");
  assert.equal(timing.fmtClock(0), "--:--");
  assert.equal(timing.fmtClock("bogus"), "--:--");
  assert.equal(
    timing.isStale({ status: STATUS.RUNNING, started_at: T0 }, T0 + timing.STALE_MS + 1),
    true
  );
  assert.equal(timing.isStale({ status: STATUS.RUNNING, started_at: T0 }, T0 + MIN), false);
  assert.equal(timing.isStale({ status: STATUS.DONE, started_at: T0 }, T0 + 99 * 60 * MIN), false);
});

test("cardOf：三态文案与主按钮，超时进行中提示补录", () => {
  const p = cardOf(task(), T0);
  assert.equal(p.statusLabel, "待开始");
  assert.equal(p.detailText, "预计 30 分钟");
  assert.equal(p.timeLineText, "", "待开始不展示时间行");
  assert.equal(p.actLabel, "开始");
  const running = transit(task(), ACTION.START, T0, "n1").task;
  const r = cardOf(running, T0 + 7 * MIN);
  assert.equal(r.statusLabel, "进行中");
  assert.equal(r.detailText, "已用 0时07分");
  assert.equal(r.timeLineText, "08:00 开始", "开始后必须展示开始时间");
  assert.equal(r.startText, "08:00 开始");
  assert.equal(r.actLabel, "完成");
  assert.equal(cardOf(running, T0 + timing.STALE_MS + 1).detailText, "疑似未结束 · 去补录");
  const done = transit(running, ACTION.FINISH, T0 + 32 * MIN, "n2").task;
  const d = cardOf(done, T0);
  assert.equal(d.detailText, "耗时 0时32分");
  assert.equal(d.timeLineText, "08:00 开始 · 08:32 结束", "完成后要同时给开始与结束");
  assert.equal(d.startText, "08:00 开始");
  assert.equal(d.finishText, "08:32 结束");
  assert.equal(d.rangeText, "08:00–08:32");
  assert.equal(d.actLabel, "✓");
  assert.equal(d.isDone, true);
});

test("cardOf：未计时完成不编造开始时刻，只有完成时刻时也不冒充计时", () => {
  const untimed = transit(task(), ACTION.FINISH, T0 + 10 * MIN, "n1").task;
  const c = cardOf(untimed, T0);
  assert.equal(c.detailText, "未计时完成");
  assert.equal(c.timeLineText, "08:10 结束 · 未计时完成");
  const legacy = cardOf({ status: STATUS.DONE, done: 1, reward: 4 }, T0);
  assert.equal(legacy.timeLineText, "未计时完成");
  assert.equal(legacy.startText, "");
  assert.equal(legacy.finishText, "");
});

test("statusCount / totalActualMinutes：仅任务计入实际用时", () => {
  const running = transit(task(), ACTION.START, T0, "n1").task;
  const done = transit(task({ title: "数学" }), ACTION.FINISH, T0 + 20 * MIN, "n").task;
  const meal = task({ kind: "meal", title: "午餐" });
  assert.deepEqual(timing.statusCount([running, done, meal]), {
    total: 3,
    done: 1,
    running: 1,
  });
  // 进行中用 now 作终点（12 分钟），未计时完成不计，休息/用餐排除
  assert.equal(timing.totalActualMinutes([running, done, meal], T0 + 12 * MIN), 12);
  assert.deepEqual(timing.statusCount(null), { total: 0, done: 0, running: 0 });
});

test("taskEventStore：hydrate 兼容老数据，serialize 同步 done 影子字段并可往返", () => {
  const rows = [{ kind: "task", title: "预习", done: 1, reward: 4, duration_min: 30 }];
  const tasks = store.hydrate("p1", rows);
  assert.equal(tasks[0].status, STATUS.DONE);
  assert.equal(tasks[0].tid, "p1:0");
  const started = transit(tasks[0], ACTION.UNDO_FINISH, T0, "n1").task;
  const json = store.serialize(started);
  assert.equal(json.status, STATUS.PENDING);
  assert.equal(json.done, 0, "影子字段跟着 status 走");
  assert.equal(json.events.length, 1);
  assert.equal(json.tid, "p1:0");
  assert.equal(store.hydrate("p1", [json])[0].status, STATUS.PENDING);
  assert.equal(typeof store.stamp(), "number");
  assert.ok(store.nonce().length > 4);
  assert.equal(store.persist({}, {}), undefined);
});

test("store.serialize 落库后再 hydrate：事件重放不破坏状态", () => {
  const running = transit(task({ tid: "x" }), ACTION.START, T0, "n1").task;
  const done = transit(running, ACTION.FINISH, T0 + 18 * MIN, "n2").task;
  const round = store.hydrate("p", [store.serialize(done)])[0];
  assert.equal(round.status, STATUS.DONE);
  assert.equal(round.finished_at, T0 + 18 * MIN);
  assert.equal(round.events.length, 2);
  assert.equal(round.done, 1);
});
