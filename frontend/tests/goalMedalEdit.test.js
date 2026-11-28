// 编辑目标时绑定/更换勋章：写 goals.data.medal、保留 data 其他字段、
// 已领取锁定不许改绑，以及详情页 UI 接线守卫。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

const src = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function makeHarness() {
  const calls = [];
  const toasts = [];
  const apiStub = {
    dp: {
      updateGoal: async (id, patch) => {
        calls.push(["updateGoal", id, JSON.parse(JSON.stringify(patch))]);
      },
    },
  };
  const wxStub = {
    showToast: (o) => toasts.push(o.title),
  };
  const mod = loadReal(
    path.join(ROOT, "pages/goal-detail/gdMedal.js"),
    { "utils/api": apiStub },
    { wx: wxStub }
  );
  const page = () => {
    const p = {
      data: {
        goalId: "g1",
        badgeClaimed: false,
        showMedalPicker: false,
        medalList: [
          { id: "read", name: "阅读之星", icon: "📖" },
          { id: "math", name: "数学小能手", icon: "🔢" },
        ],
        goal: { id: "g1", data: { keep: 1 } },
      },
      loads: 0,
      load() {
        this.loads += 1;
      },
    };
    p.setData = (patch) => Object.assign(p.data, patch);
    return p;
  };
  return { mod, page, calls, toasts };
}

const ev = (id) => ({ currentTarget: { dataset: { id } } });

test("pick：绑定写 data.medal，保留 goals.data 里其他字段", async () => {
  const h = makeHarness();
  const p = h.page();
  await h.mod.pick(p, ev("math"));
  assert.deepEqual(h.calls[0], [
    "updateGoal",
    "g1",
    { data: { keep: 1, medal: { id: "math", name: "数学小能手", icon: "🔢" } } },
  ]);
  assert.equal(p.data.showMedalPicker, false, "绑完收起浮层");
  assert.equal(p.loads, 1, "写后重载页面");
});

test("pick：无效 id 不写库", async () => {
  const h = makeHarness();
  const p = h.page();
  await h.mod.pick(p, ev("not-exist"));
  assert.equal(h.calls.length, 0);
});

test("clear：解绑只把 medal 置空，不动其他字段与 badges", async () => {
  const h = makeHarness();
  const p = h.page();
  p.data.goal.data = { keep: 1, medal: { id: "read", name: "阅读之星", icon: "📖" } };
  await h.mod.clear(p);
  assert.deepEqual(h.calls[0], ["updateGoal", "g1", { data: { keep: 1, medal: null } }]);
  assert.equal(p.loads, 1);
});

test("已领取锁定：绑定/解绑/开浮层都不写库，只提示", async () => {
  const h = makeHarness();
  const p = h.page();
  p.data.badgeClaimed = true;
  await h.mod.pick(p, ev("read"));
  await h.mod.clear(p);
  h.mod.togglePicker(p);
  assert.equal(h.calls.length, 0, "已领取不可改绑");
  assert.equal(p.data.showMedalPicker, false, "已领取不开浮层");
  assert.ok(h.toasts.every((t) => t.includes("已领取")));
});

test("togglePicker：未领取可开可关", () => {
  const h = makeHarness();
  const p = h.page();
  h.mod.togglePicker(p);
  assert.equal(p.data.showMedalPicker, true);
  h.mod.closePicker(p);
  assert.equal(p.data.showMedalPicker, false);
});

test("详情页接线：未绑有绑定入口、换/解绑按钮、选择浮层；已领取按钮隐藏", () => {
  const wxml = src("pages/goal-detail/goal-detail.wxml");
  assert.match(wxml, /badge-none[^>]*toggleMedalPicker/, "未绑有绑定入口");
  assert.match(wxml, /badge && !badgeClaimed/, "换/解绑仅在未领取时显示");
  assert.match(wxml, /bind:tap="clearMedal"/, "解绑按钮");
  assert.match(wxml, /showMedalPicker && !badgeClaimed/, "选择浮层已领取时不显示");
  assert.match(wxml, /catch:tap="pickMedal"/, "选勋章事件");
  const js = src("pages/goal-detail/goal-detail.js");
  assert.match(js, /medalOps\.togglePicker\(this\)/, "页面转发开浮层");
  assert.match(js, /medalOps\.pick\(this, e\)/, "页面转发选勋章");
  assert.match(js, /medalOps\.clear\(this\)/, "页面转发解绑");
  assert.match(js, /medalList: medals\.hasMedalList\(meta\)/, "目录来自 meta.medals");
});
