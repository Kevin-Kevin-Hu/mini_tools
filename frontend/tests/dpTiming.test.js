// 任务计时「页面层」闭环回归：状态按钮 → 事件 → 星星 → 日期条 → 落库，
// 以及编辑浮层的中文草稿不丢字。用真实 CommonJS 模块 + 桩，在 vm 里加载。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

const T0 = new Date(2026, 10, 14, 8, 0, 0).getTime();
const MIN = 60000;

function load(file, stubs = {}, g = {}) {
  return loadReal(path.join(ROOT, file), stubs, g);
}

const headerStub = {
  renderWeek: (p) => {
    p._weekCalls = (p._weekCalls || 0) + 1;
  },
};
const stubs = { dpHeader: headerStub };
const log = { toasts: [] };
const g = {
  wx: {
    showModal: (o) => o.success && o.success({ confirm: false }),
    showToast: (o) => log.toasts.push(o.title),
    vibrateShort: () => {},
  },
};

function makePage(tasks, extra = {}) {
  const p = {
    data: {
      planId: "p1",
      userId: "c1",
      plan: { id: "p1", plan_date: "2026-11-14", first_start: "07:00" },
      tasks,
      view: [],
      stars: 10,
      subjectStatsList: [],
      actualTotal: 0,
      sheetOpen: false,
      sheetIsNew: false,
      sheetIndex: -1,
      sheet: {},
      sheetTiming: {},
      ...extra,
    },
    _deltas: [],
    _saves: 0,
    _starEvents: [],
    _opened: null,
    _weekCalls: 0,
    setData(patch) {
      Object.assign(this.data, patch);
    },
    applyStarDelta(d) {
      this._deltas.push(d);
      this.data.stars += d;
    },
    // 新模型：每次操作即时落库。persist/persistOrder 都计一次保存。
    persist() {
      this._saves += 1;
    },
    persistOrder() {
      this._saves += 1;
    },
    applyStarEvent(payload, reloadOnSuccess) {
      this._starEvents.push(payload); // 记录发给原子事务 RPC 的 payload
      // 新契约：状态变更前端不写本地任务，靠重拉取回权威状态。
      // 桩在这里模拟重拉：把 payload.task 写回对应位置并重算视图。
      if (reloadOnSuccess) {
        const i = this.data.tasks.findIndex((x) => x.tid === payload.tid);
        if (i >= 0) {
          const arr = [...this.data.tasks];
          arr[i] = payload.task;
          this.setData({ tasks: arr });
          this.refresh();
        }
      }
    },
    openSheet(i) {
      this._opened = i;
    },
    syncSheet() {},
  };
  p.refresh = () => tm.refresh(p);
  p.resched = p.refresh;
  return p;
}

function task(patch = {}) {
  return {
    kind: "task",
    title: "语文预习",
    duration_min: 30,
    reward: 4,
    subject: "语文",
    icon: "📖",
    tid: "t1",
    ...timing.freshFields(),
    ...patch,
  };
}

const timing = load("utils/taskTiming.js");
const store = load("utils/taskEventStore.js");
const logic = load("utils/dailyPlanLogic.js", stubs, g);
const tm = load("pages/dp-editor/dpTiming.js", stubs, g);
const sheet = load("pages/dp-editor/dpSheet.js", stubs, g);

test("onCardBtn：待开始点「开始」→ 记开始时间、追加事件、不加星", () => {
  const p = makePage([task()]);
  tm.onCardBtn(p, { currentTarget: { dataset: { i: 0 } } });
  assert.equal(p.data.tasks[0].status, "running");
  assert.equal(p.data.tasks[0].events[0].type, "start");
  assert.equal(p.data.tasks[0].started_at > 0, true);
  assert.deepEqual(p._deltas, []);
  assert.equal(p.data.view[0].actLabel, "完成");
  assert.equal(p._saves, 0, "状态转换走原子 RPC，不再触发整批保存");
  assert.equal(p._starEvents.length, 1);
  assert.equal(p._starEvents[0].delta, 0);
  assert.equal(p._starEvents[0].kind, "event");
  assert.match(p._starEvents[0].eventId, /^task:t1:start:/);
  assert.ok(p._weekCalls >= 1, "日期条应刷新");
});

test("onCardBtn：进行中点「完成」→ 记完成时间、+reward 星、视图转已完成", () => {
  const running = timing.transit(task(), "start", T0, "n1").task;
  const p = makePage([running]);
  tm.onCardBtn(p, { currentTarget: { dataset: { i: 0 } } });
  const t = p.data.tasks[0];
  assert.equal(t.status, "done");
  assert.equal(t.done, 1, "影子字段同步，日期条/打印不用改");
  assert.equal(t.finished_at > T0, true);
  assert.deepEqual(p._deltas, [4]);
  assert.equal(p.data.stars, 14);
  assert.equal(p._starEvents.length, 1);
  assert.equal(p._starEvents[0].delta, 4);
  assert.equal(p._starEvents[0].kind, "earn");
  assert.equal(p.data.view[0].isDone, true);
  assert.equal(p.data.view[0].detailText.startsWith("耗时"), true);
  assert.ok(/\d{2}:\d{2} 开始/.test(p.data.view[0].timeLineText), "完成后要有开始时刻");
});

test("onCardBtn：已完成点「✓」不重开第二轮，只打开浮层看记录", () => {
  const done = timing.transit(task(), "finish", T0, "n1").task;
  const p = makePage([done]);
  tm.onCardBtn(p, { currentTarget: { dataset: { i: 0 } } });
  assert.equal(p._opened, 0);
  assert.equal(p.data.tasks[0].status, "done");
  assert.deepEqual(p._deltas, []);
});

test("撤销完成：扣回星星，再完成时沿用原完成时间不重复加星", () => {
  const running = timing.transit(task(), "start", T0, "n1").task;
  const done = timing.transit(running, "finish", T0 + 20 * MIN, "n2").task;
  const p = makePage([done]);
  tm.apply(p, 0, "undo_finish");
  assert.equal(p.data.tasks[0].status, "running");
  assert.deepEqual(p._deltas, [-4]);
  tm.apply(p, 0, "finish");
  assert.equal(p.data.tasks[0].status, "done");
  assert.equal(p.data.tasks[0].finished_at, T0 + 20 * MIN);
  assert.deepEqual(p._deltas, [-4, 4]);
  assert.equal(p.data.stars, 10, "一进一出，余额回到原值");
  assert.deepEqual(
    p._starEvents.map((x) => x.delta),
    [-4, 4]
  );
  assert.equal(p._starEvents[0].kind, "undo");
  assert.equal(p._starEvents[1].kind, "earn");
});

test("refresh：视图字段与统计卡（预计 / 实际双口径）", () => {
  const running = timing.transit(task(), "start", T0, "n1").task;
  const done = timing.transit(task({ subject: "数学" }), "finish", T0 + 20 * MIN, "n2").task;
  const p = makePage([running, done]);
  p._plansByDate = { "2026-11-14": { tasks: [] } };
  tm.refresh(p);
  assert.equal(p.data.view.length, 2);
  assert.equal(p.data.view[0].statusLabel, "进行中");
  assert.equal(p.data.view[0].timeLineText, "08:00 开始", "进行中展示开始时间");
  assert.equal(p.data.view[1].isDone, true);
  assert.ok(p.data.view[1].timeLineText.includes("结束"), "完成后展示结束时间");
  assert.equal(p.data.subjectStatsList.length, 4, "语数英运动四列固定展示");
  assert.equal(p.data.subjectStatsList[0].est, 30, "语文预计 30");
  assert.equal(p.data.subjectStatsList[1].est, 30, "数学预计 30");
  assert.equal(p.data.subjectStatsList[2].est, 0, "英语无任务为 0");
  assert.equal(p.data.subjectStatsList[3].label, "运动", "新增运动列");
  assert.equal(p.data.subjectStatsList[3].est, 0);
  assert.equal(p.data.subjectStatsList[1].actual, 0, "未计时的完成不计实际用时");
  assert.equal(p._plansByDate["2026-11-14"].tasks.length, 2, "日期条缓存同步");
});

test("编辑浮层：中文草稿只存内存，保存时整体写回不丢字", () => {
  const p = makePage([task()]);
  sheet.openPanel(p, 0);
  assert.equal(p.data.sheetOpen, true);
  assert.equal(p.data.sheet.title, "语文预习");
  // 模拟逐字输入：不 setData，只有 _sheet 变化
  sheet.input(p, "title", { detail: { value: "语文" } });
  sheet.input(p, "title", { detail: { value: "语文预习和复习" } });
  sheet.input(p, "detail", { detail: { value: "第三单元" } });
  assert.equal(p.data.sheet.title, "语文预习", "输入期间不能重渲染打断 IME");
  sheet.save(p);
  assert.equal(p.data.tasks[0].title, "语文预习和复习");
  assert.equal(p.data.tasks[0].detail, "第三单元");
  assert.equal(p.data.sheetOpen, false);
  assert.equal(p._saves, 1);
});

test("编辑浮层：改已完成任务的星星补差额；取消不写回", () => {
  const done = timing.transit(task(), "finish", T0, "n1").task;
  const p = makePage([done]);
  sheet.openPanel(p, 0);
  sheet.onReward(p, { detail: { value: 6 } });
  sheet.save(p);
  assert.equal(p.data.tasks[0].reward, 6);
  assert.deepEqual(p._deltas, [2], "4→6 补 +2");
  assert.equal(p._starEvents.length, 1, "改奖励的差额也要走原子事务");
  assert.equal(p._starEvents[0].kind, "adjust");
  assert.equal(p._starEvents[0].delta, 2);
  assert.match(p._starEvents[0].eventId, /^adjust:t1:4:6:/);

  const q = makePage([task()]);
  sheet.openPanel(q, 0);
  sheet.input(q, "title", { detail: { value: "不该保存" } });
  sheet.closePanel(q);
  assert.equal(q.data.tasks[0].title, "语文预习", "取消应丢弃草稿");
});

test("添加任务：浮层只是草稿，点「取消」/点遮罩都不添加、不落库", () => {
  const p = makePage([task()]);
  sheet.addAndOpen(p, task({ title: "", tid: "t2" }));
  assert.equal(p.data.tasks.length, 1, "打开浮层不能先把任务塞进列表");
  assert.equal(p.data.sheetIsNew, true);
  assert.equal(p.data.sheetIndex, -1);
  assert.equal(p._saves, 0, "打开浮层不能触发落库");
  sheet.input(p, "title", { detail: { value: "新任务" } });
  sheet.closePanel(p); // 「取消」/ 遮罩走同一个入口
  assert.equal(p.data.tasks.length, 1, "取消后任务数必须不变");
  assert.equal(p.data.sheetOpen, false);
  assert.equal(p.data.sheetIsNew, false);
  assert.equal(p._saves, 0);
});

test("添加任务：填了标题点保存才追加到末尾，视图同步、只落库一次", () => {
  const p = makePage([task()]);
  sheet.addAndOpen(p, task({ title: "", tid: "t2" }));
  sheet.input(p, "title", { detail: { value: "练字" } });
  assert.equal(sheet.save(p), true);
  assert.equal(p.data.tasks.length, 2);
  assert.equal(p.data.tasks[1].title, "练字");
  assert.equal(p.data.tasks[1].tid, "t2");
  assert.equal(p.data.sheetOpen, false);
  assert.equal(p.data.sheetIsNew, false);
  assert.equal(p._saves, 1);
  assert.equal(p.data.view.length, 2);
});

test("新建任务默认积分 1 颗：blankTask → 浮层 → 保存 → 落库 → 完成结算全链路", () => {
  const p = makePage([]);
  const b = logic.blankTask();
  assert.equal(b.reward, 1, "常量改动要真的落到新建任务上");
  sheet.addAndOpen(p, b);
  assert.equal(p.data.sheet.reward, 1, "浮层「完成得星」默认显示 1");
  sheet.input(p, "title", { detail: { value: "口算" } });
  assert.equal(sheet.save(p), true);
  assert.equal(p.data.tasks.length, 1);
  assert.equal(p.data.tasks[0].reward, 1);
  assert.equal(store.serialize(p.data.tasks[0]).reward, 1, "落库字段也必须是 1");
  tm.onCardBtn(p, { currentTarget: { dataset: { i: 0 } } }); // 开始：不加星
  tm.onCardBtn(p, { currentTarget: { dataset: { i: 0 } } }); // 完成：只加 1 颗
  assert.deepEqual(p._deltas, [1]);
});

test("空标题拒绝保存：浮层保持打开、任务不产生、不落库", () => {
  log.toasts.length = 0;
  const p = makePage([task()]);
  sheet.addAndOpen(p, task({ title: "", tid: "t2" }));
  assert.equal(sheet.save(p), false);
  assert.equal(p.data.tasks.length, 1);
  assert.equal(p.data.sheetOpen, true, "要留在浮层让用户继续填");
  assert.equal(p._saves, 0);
  assert.ok(
    log.toasts.some((t) => String(t).includes("任务名称")),
    "应提示填写名称"
  );
  // 纯空格同样算空
  sheet.input(p, "title", { detail: { value: "   " } });
  assert.equal(sheet.save(p), false);
  assert.equal(p.data.tasks.length, 1);
});

test("编辑既有任务时清空标题也拒绝保存，不破坏原任务；合法标题自动 trim", () => {
  const p = makePage([task()]);
  sheet.openPanel(p, 0);
  sheet.input(p, "title", { detail: { value: "  " } });
  assert.equal(sheet.save(p), false);
  assert.equal(p.data.tasks[0].title, "语文预习", "拒绝保存不能把空标题写回去");
  assert.equal(p.data.sheetOpen, true);
  assert.equal(p._saves, 0);
  sheet.input(p, "title", { detail: { value: "  语文预习  " } });
  assert.equal(sheet.save(p), true);
  assert.equal(p.data.tasks[0].title, "语文预习", "首尾空格去掉");
  assert.equal(p._saves, 1);
});

test("浮层「插入」也走草稿态：不产生空标题任务，取消即丢弃", () => {
  const p = makePage([task({ title: "A", tid: "a" }), task({ title: "B", tid: "b" })]);
  sheet.openPanel(p, 0);
  sheet.insertBelow(p, { currentTarget: { dataset: { i: 0 } } });
  assert.equal(p.data.tasks.length, 2, "插入时不能立刻写进列表");
  assert.equal(p.data.sheetIsNew, true);
  sheet.input(p, "title", { detail: { value: "插队任务" } });
  assert.equal(sheet.save(p), true);
  assert.equal(p.data.tasks.length, 3);
  assert.equal(p.data.tasks[1].title, "插队任务", "插在原任务后面");
});

test("新建态下复制/移动/删除不会误伤已有任务", () => {
  const p = makePage([task({ title: "A", tid: "a" })]);
  sheet.addAndOpen(p, task({ title: "", tid: "t2" }));
  const e = { currentTarget: { dataset: { i: -1, dir: 1 } } };
  sheet.dup(p, e);
  sheet.move(p, e);
  assert.equal(p.data.tasks.length, 1);
  assert.equal(p.data.sheetOpen, true, "误触也不能把草稿关掉丢掉");
});

test("页面守卫：没有 flushAll 兜底，未确认的新建草稿取消即丢弃；WXML 新建态隐藏计时/操作区", () => {
  const js = fs.readFileSync(path.join(ROOT, "pages/dp-editor/dp-editor.js"), "utf8");
  assert.ok(!js.includes("flushAll"), "编辑已即时落库，不再有离开兜底整批写");
  assert.ok(
    /persist\(index(?:, reorder)?\)/.test(js) && /persistOrder\((?:reorder)?\)/.test(js),
    "必须是即时单条 / 定序落库"
  );
  const wxml = fs.readFileSync(path.join(ROOT, "pages/dp-editor/dp-editor.wxml"), "utf8");
  // 计时区与任务操作区只在「已存在的当天任务」显示；常用任务模板同样要隐藏
  assert.equal(
    (wxml.match(/wx:if="\{\{!sheetIsNew && sheetMode !== 'common'\}\}"/g) || []).length,
    2
  );
  assert.ok(wxml.includes("任务名称（必填）"));
});

test("浮层内上下移：sheetIndex 跟着任务走，不会编辑到邻居", () => {
  const p = makePage([task({ title: "A", tid: "a" }), task({ title: "B", tid: "b" })]);
  sheet.openPanel(p, 0);
  sheet.move(p, { currentTarget: { dataset: { i: 0, dir: 1 } } });
  assert.equal(p.data.sheetIndex, 1);
  assert.equal(p.data.sheet.title, "A", "仍编辑原来那条 A");
  assert.equal(p.data.tasks[1].title, "A");
});

test("直接完成（忘点开始）：未计时完成仍结算星星", () => {
  const p = makePage([task()]);
  sheet.openPanel(p, 0);
  sheet.finishDirect(p);
  assert.equal(p.data.tasks[0].status, "done");
  assert.equal(p.data.tasks[0].started_at, null);
  assert.deepEqual(p._deltas, [4]);
  assert.equal(p.data.sheetOpen, false, "状态变更后浮层关闭，等重拉显示权威顺序");
});

test("浮层计时信息：实际用时也是「xx时xx分」，与卡片口径一致", () => {
  const running = timing.transit(task(), "start", T0, "n1").task;
  const done = timing.transit(running, "finish", T0 + 20 * MIN, "n2").task;
  const p = makePage([done]);
  sheet.openPanel(p, 0);
  assert.equal(p.data.sheetTiming.startText, "08:00 开始");
  assert.equal(p.data.sheetTiming.finishText, "08:20 完成");
  assert.equal(p.data.sheetTiming.actualText, "实际用时 0时20分");
  assert.equal(p.data.sheetTiming.isDone, true);
});

test("store.serialize 落库字段：计时字段齐全且 done 影子字段同步", () => {
  const done = timing.transit(task(), "finish", T0, "n1").task;
  const json = store.serialize(done);
  assert.equal(json.done, 1);
  assert.equal(json.status, "done");
  assert.equal(json.events.length, 1);
  assert.equal(json.tid, "t1");
  assert.equal(json.started_at, null);
  assert.ok(json.finished_at > 0);
});

// ---- 时间组件编辑 + 跨天显示（2026-12-06）----

test("改时间走组件：打开时带出计划日期与当前时刻，不手输、不落库", () => {
  const p = makePage([task()]);
  tm.manual(p, 0, "started_at");
  assert.equal(p.data.timePickerVisible, true);
  assert.equal(p.data.timePickerTitle, "设置开始时间");
  assert.equal(p.data.timePickerField, "started_at");
  assert.equal(p.data.timePickerBaseDate, "2026-11-14");
  assert.match(p.data.timePickerValue, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(p._saves, 0, "只是打开面板，不写库");
});

test("跨天改时间：时间戳改写、MANUAL 事件追加、状态与积分不变，卡片带月日", () => {
  const started = timing.transit(task(), "start", T0, "n1").task;
  const done = timing.transit(started, "finish", T0 + 20 * MIN, "n2").task;
  const p = makePage([done]);
  sheet.openPanel(p, 0);
  tm.manual(p, 0, "started_at");
  const prevDay = new Date(2026, 10, 13, 21, 30, 0, 0).getTime();
  tm.onTimePicked(p, { detail: { stamp: prevDay, value: "2026-11-13 21:30" } });
  assert.equal(p.data.tasks[0].started_at, prevDay);
  assert.equal(p.data.tasks[0].status, "done", "跨天只改时刻，任务仍在原计划里");
  assert.equal(p.data.tasks[0].plan_date, undefined, "不往任务上塞日期字段");
  assert.equal(p.data.tasks[0].events.length, 3, "追加一条 manual，不删历史");
  assert.equal(p.data.tasks[0].events[2].type, "manual");
  assert.equal(p.data.timePickerVisible, false, "成功后收起面板");
  assert.deepEqual(p._deltas, [], "改时间不结算星星");
  assert.ok(p.data.view[0].timeLineText.includes("11-13 21:30 开始"), "跨天卡片带月日");
  assert.ok(p.data.view[0].timeLineText.includes("08:20 结束"), "同日结束仍只显示时刻");
});

test("时间先后校验：完成早于开始则不写入、不关面板", () => {
  log.toasts.length = 0;
  const started = timing.transit(task(), "start", T0, "n1").task;
  const p = makePage([started]);
  tm.manual(p, 0, "finished_at");
  const tooEarly = new Date(2026, 10, 14, 7, 0, 0, 0).getTime();
  tm.onTimePicked(p, { detail: { stamp: tooEarly } });
  assert.equal(p.data.timePickerVisible, true, "让用户留在面板重选");
  assert.equal(p.data.tasks[0].finished_at, null);
  assert.equal(p.data.tasks[0].events.length, 1);
  assert.ok(log.toasts.some((t) => t.includes("完成时间不能早于开始")));
});

test("取消时间面板：只关闭，不改任何任务字段", () => {
  const p = makePage([task()]);
  tm.manual(p, 0, "finished_at");
  tm.onTimeCancel(p);
  assert.equal(p.data.timePickerVisible, false);
  assert.equal(p.data.tasks[0].finished_at, null);
  assert.equal(p._starEvents.length, 0);
});
