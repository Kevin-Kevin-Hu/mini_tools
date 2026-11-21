// 三条 UI 需求的回归守卫（2026-11-14）：
//   ① 已完成任务可改开始 / 完成时间（文案 + 先后校验）
//   ② 所有删除入口都有二次确认
//   ③ 任务标题旁有低调的编辑 / 删除小按钮
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

let confirmed = false;
const log = { modals: [] };
const g = {
  wx: {
    showModal: (o) => {
      log.modals.push(o);
      if (o.success) o.success({ confirm: confirmed });
    },
    showToast: () => {},
  },
};
const taskOps = loadReal(path.join(ROOT, "pages/dp-editor/dpTasks.js"), {}, g);

function makePage(tasks) {
  return {
    data: { tasks },
    _saves: 0,
    _refreshes: 0,
    setData(patch) {
      Object.assign(this.data, patch);
    },
    refresh() {
      this._refreshes += 1;
    },
    // 新模型：每次操作即时落库，persist 单条 / persistOrder 定序，都算一次保存
    persist() {
      this._saves += 1;
    },
    persistOrder() {
      this._saves += 1;
    },
  };
}

const T = (title) => ({ kind: "task", title, tid: title, reward: 1 });

test("删除任务：取消二次确认 → 不删、不落库", async () => {
  confirmed = false;
  log.modals.length = 0;
  const p = makePage([T("语文预习")]);
  const ok = await taskOps.removeWithConfirm(p, { currentTarget: { dataset: { i: 0 } } });
  assert.equal(ok, false);
  assert.equal(p.data.tasks.length, 1);
  assert.equal(p._saves, 0);
  assert.equal(log.modals.length, 1);
  assert.ok(log.modals[0].content.includes("语文预习"));
});

test("删除任务：确认后才删并落库一次", async () => {
  confirmed = true;
  const p = makePage([T("A"), T("B")]);
  const ok = await taskOps.removeWithConfirm(p, { currentTarget: { dataset: { i: 0 } } });
  assert.equal(ok, true);
  assert.deepEqual(
    p.data.tasks.map((t) => t.title),
    ["B"]
  );
  assert.equal(p._refreshes, 1);
  assert.equal(p._saves, 1);
});

test("删除任务：越界下标不弹窗、不误删", async () => {
  log.modals.length = 0;
  const p = makePage([T("A")]);
  const ok = await taskOps.removeWithConfirm(p, { currentTarget: { dataset: { i: 99 } } });
  assert.equal(ok, false);
  assert.equal(p.data.tasks.length, 1);
  assert.equal(log.modals.length, 0);
});

// 全仓删除入口清单：新增删除功能时必须同步补二次确认 + 补进这张表。
const DELETE_SITES = [
  ["pages/dp-editor/dpTasks.js", "async function removeWithConfirm"],
  ["pages/dp-editor/dpCommon.js", "async function remove("],
  ["pages/gifts/gifts.js", "async removeGift("],
  ["pages/wishlist/wishlist.js", "async onRemoveWant("],
  ["pages/dp-select/dp-select.js", "async deleteUser("],
  ["pages/dp-select/dp-select.js", "async deletePlan("],
  ["pages/goals/goals.js", "async deleteGoal("],
  ["pages/goal-detail/goal-detail.js", "async deleteGoal("],
  ["pages/goal-detail/gdChildren.js", "async function removeChild("],
  ["pages/mine/mine.js", "async leaveFamily("],
];

test("排查守卫：每个删除入口都必须有二次确认", () => {
  DELETE_SITES.forEach(([file, marker]) => {
    const s = src(file);
    const at = s.indexOf(marker);
    assert.ok(at >= 0, `${file} 找不到删除入口 ${marker}`);
    const snippet = s.slice(at, at + 900);
    assert.ok(
      snippet.includes("showModal") || snippet.includes("confirm("),
      `${file} 的 ${marker} 缺少二次确认`
    );
  });
});

test("WXML：任务标题旁有编辑 / 删除小按钮，且都带 data-i 与 catch:tap", () => {
  const wxml = src("pages/dp-editor/dp-editor.wxml");
  assert.ok(wxml.includes('class="v-head"'));
  assert.ok(wxml.includes('class="v-mini" data-i="{{index}}"'));
  assert.ok(wxml.includes('catch:tap="openSheet">✎'));
  assert.ok(wxml.includes('catch:tap="delTask">✕'));
  const wxss = src("pages/dp-editor/dp-editor.wxss");
  assert.ok(wxss.includes(".v-mini {"), "小按钮要有低调样式");
  assert.ok(wxss.includes(".v-mini-hover"));
});

// 键盘遮挡回归（2026-11-21 两次真机反馈后的定稿）：
// fixed 底部浮层只能用微信原生 adjust-position=true 让位；scroll-into-view /
// 自定义高度收缩都试过，前者会把 fixed 浮层连页面一起滚出视口（表现为浮层消失），
// 后者又挡住下半截。这里守住「不再走回头路」。
test("编辑浮层键盘避让：用原生 adjust-position，不用 scroll-into-view / 键盘高度收缩", () => {
  const wxml = src("pages/dp-editor/dp-editor.wxml");
  assert.equal(
    (wxml.match(/adjust-position="{{true}}"/g) || []).length,
    2,
    "任务名 + 详情两个输入框都要交给微信原生避让键盘"
  );
  assert.ok(!wxml.includes('adjust-position="{{false}}"'), "不能关掉原生避让");
  assert.ok(!wxml.includes("scroll-into-view"), "禁止用 scroll-into-view：会把浮层滚出视口");
  assert.ok(!wxml.includes("bindkeyboardheightchange"), "禁止自定义键盘高度收缩");
  assert.ok(!wxml.includes("sheetBodyStyle"), "表单区高度不随键盘变");
  const sheet = src("pages/dp-editor/dpSheet.js");
  assert.ok(!sheet.includes("function keyboard("), "自定义键盘逻辑已移除");
  assert.ok(!sheet.includes("function focusField("), "自动滚动逻辑已移除");
});

test("已完成任务可改时刻：浮层按钮文案区分「改」与「补录」，并有先后校验", () => {
  const sheet = src("pages/dp-editor/dpSheet.js");
  assert.ok(sheet.includes('t.started_at ? "改开始时间" : "补录开始"'));
  assert.ok(sheet.includes('t.finished_at ? "改完成时间" : "补录完成"'));
  assert.ok(
    sheet.includes("canManualFinish: s === timing.STATUS.DONE"),
    "已完成任务要能看到改时间入口"
  );
  const wxml = src("pages/dp-editor/dp-editor.wxml");
  assert.ok(wxml.includes("{{sheetTiming.manualStartLabel}}"));
  assert.ok(wxml.includes("{{sheetTiming.manualFinishLabel}}"));
  assert.ok(wxml.includes("已完成任务也可修改开始 / 完成时间"));
  const tm = src("pages/dp-editor/dpTiming.js");
  assert.ok(tm.includes("完成时间不能早于开始"));
  assert.ok(tm.includes("开始时间不能晚于完成"));
  assert.ok(tm.includes("timing.ACTION.MANUAL"), "改时间要追加 append-only 事件");
});
