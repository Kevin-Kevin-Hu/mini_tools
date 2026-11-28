// 目标详情页「批量排期」页面层单测（从 goalUi.test.js 拆出，守 500 行）。
// 覆盖：星期 chips / 预览 / 校验 / 二次确认 / 按星期分批写入 / 失败提示 / WXML 接线。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

// vm 沙箱内造出的数组原型不同，deepStrictEqual 会误判 → 先过一遍 JSON
function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

const log = { modals: [], toasts: [] };
let confirmed = true;
const wxStub = {
  showModal: (o) => {
    log.modals.push(o);
    if (o.success) o.success({ confirm: confirmed });
  },
  showToast: (o) => log.toasts.push(o.title),
};

const batchCalls = [];
const batchApi = {
  dp: {
    async appendTasks(uid, date, tasks) {
      batchCalls.push([uid, date, tasks]);
    },
  },
};
const batchOps = loadReal(
  path.join(ROOT, "pages/goal-detail/gdTasks.js"),
  { "utils/api": batchApi },
  { wx: wxStub }
);

function batchPage() {
  return {
    data: {
      uid: "c1",
      today: "2026-11-21",
      goal: {
        id: "g1",
        title: "口算",
        target_count: 6,
        start_date: "2026-11-21",
        due_date: "",
      },
      taskDate: "2026-11-21",
      drafts: [{ k: "a", title: "口算", duration_min: 30 }],
      subj: "数学",
      batchTitle: "口算",
      batchWeeks: [1, 3, 5],
      weekOptions: [],
      batchPreview: "",
      showAddTask: true,
    },
    loads: 0,
    setData(p) {
      Object.assign(this.data, p);
    },
    async load() {
      this.loads += 1;
    },
  };
}

test("批量面板：选星期切换 chips 并刷新预览文案", () => {
  const p = batchPage();
  p.data.batchWeeks = []; // 从空选开始，验证新增/再点取消
  batchOps.onBatchWeek(p, { currentTarget: { dataset: { v: 1 } } });
  assert.deepEqual(plain(p.data.batchWeeks), [1]);
  assert.ok(p.data.weekOptions[0].on, "周一高亮");
  assert.ok(p.data.batchPreview.includes("每周一"));
  batchOps.onBatchWeek(p, { currentTarget: { dataset: { v: 3 } } });
  assert.deepEqual(plain(p.data.batchWeeks), [1, 3]);
  assert.ok(p.data.batchPreview.includes("每周一、三"));
});

test("submitBatch：缺次数 / 没选星期 / 空任务名都不写库", async () => {
  batchCalls.length = 0;
  log.toasts.length = 0;
  confirmed = true;
  const noCount = batchPage();
  noCount.data.goal.target_count = 0;
  await batchOps.submitBatch(noCount);
  assert.ok(log.toasts[0].includes("计划做多少次"));

  const noWeek = batchPage();
  noWeek.data.batchWeeks = [];
  await batchOps.submitBatch(noWeek);
  assert.ok(log.toasts[1].includes("每周哪几天"));

  const noTitle = batchPage();
  noTitle.data.batchTitle = "   ";
  await batchOps.submitBatch(noTitle);
  assert.ok(log.toasts[2].includes("任务名"));
  assert.equal(batchCalls.length, 0);
});

test("submitBatch：二次确认取消后一条都不写", async () => {
  batchCalls.length = 0;
  log.modals.length = 0;
  confirmed = false;
  const p = batchPage();
  await batchOps.submitBatch(p);
  assert.equal(batchCalls.length, 0);
  assert.ok(log.modals[0].content.includes("生成 6 个"));
  assert.ok(log.modals[0].title.includes("批量排期"));
});

test("submitBatch：按星期生成 6 个任务、每条带 goal_id、写完关闭面板并刷新", async () => {
  batchCalls.length = 0;
  log.modals.length = 0;
  confirmed = true;
  const p = batchPage();
  await batchOps.submitBatch(p);
  assert.equal(batchCalls.length, 6);
  assert.deepEqual(
    batchCalls.map((c) => c[1]),
    ["2026-11-23", "2026-11-25", "2026-11-27", "2026-11-30", "2026-12-02", "2026-12-04"]
  );
  batchCalls.forEach((c) => {
    assert.equal(c[0], "c1");
    assert.equal(c[2].length, 1, "每个日期只放一个同名任务");
    assert.equal(c[2][0].goal_id, "g1", "批量任务必须带目标 id，否则进度不回流");
    assert.equal(c[2][0].title, "口算");
    assert.equal(c[2][0].duration_min, 30);
    assert.equal(c[2][0].subject, "数学");
  });
  assert.equal(p.loads, 1);
  assert.equal(p.data.showAddTask, false);
});

test("submitBatch：中途失败提示已排到哪天，并刷新已落库的部分", async () => {
  batchCalls.length = 0;
  log.toasts.length = 0;
  confirmed = true;
  const original = batchApi.dp.appendTasks;
  let n = 0;
  batchApi.dp.appendTasks = async () => {
    n += 1;
    if (n === batchOps.BATCH_SIZE + 1) throw new Error("网络断了");
    batchCalls.push([]);
  };
  try {
    const p = batchPage();
    await batchOps.submitBatch(p);
    assert.ok(
      log.toasts.some((t) => t.includes("已排到")),
      JSON.stringify(log.toasts)
    );
    assert.equal(p.loads, 1, "失败也要刷新，让已落库的任务可见");
  } finally {
    batchApi.dp.appendTasks = original;
  }
});

test("WXML/JS 接线：批量区有星期 chips、预览文案和提交按钮", () => {
  const wxml = src("pages/goal-detail/goal-detail.wxml");
  assert.ok(wxml.includes('class="batch-box"'), "加任务面板里有批量区");
  assert.ok(wxml.includes('wx:for="{{weekOptions}}"'), "星期多选 chips");
  assert.ok(wxml.includes('catch:tap="onBatchWeek"'));
  assert.ok(wxml.includes('bindblur="onBatchTitle"'), "中文任务名用 blur 回填，不打断组字");
  assert.ok(wxml.includes("{{batchPreview}}"), "有实时预览文案");
  assert.ok(wxml.includes('bind:tap="submitBatch"'));

  const page = src("pages/goal-detail/goal-detail.js");
  assert.ok(page.includes("onBatchWeek(e)"));
  assert.ok(page.includes("submitBatch()"));
  assert.ok(page.includes('require("../../utils/goalBatch")'));
});
