// 孩子账户管理迁移守卫（2026-11-21）：
//   孩子的新建/改名/删除从「每日计划」页整体迁到「我的」→「孩子账户」。
//   ① mine 页 3 个操作调用正确的 API、删除有二次确认、删后刷新列表
//   ② dp-select 页面已整体删除（切孩子/复制/礼物/建计划都在任务页）
//   ③ goals / index 的「去建孩子」入口改指「我的」（tabBar 页用 switchTab）
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadReal, ROOT } from "./printTestUtils.js";
import path from "node:path";
import fs from "node:fs";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}
function plain(x) {
  return JSON.parse(JSON.stringify(x));
}

// ---- ① mine 页实际行为 ----
const calls = [];
const modals = [];
let confirmDelete = true;
const apiStub = {
  dp: {
    async users() {
      calls.push(["users"]);
      return [
        { id: "ff482865-c0d8-4f0b-9a0e-46e825dba539", name: "琪琪" },
        { id: "9d1a3c7e-6b52-4f18-8a9c-2e7b5d0f1a44", name: "豆豆" },
      ];
    },
    async createUser(name) {
      calls.push(["createUser", name]);
      return { id: "c3", name };
    },
    async renameUser(id, name) {
      calls.push(["renameUser", id, name]);
    },
    async deleteUser(id) {
      calls.push(["deleteUser", id]);
    },
  },
  mp: {},
};
const wxStub = {
  showModal(o) {
    modals.push(o);
    if (o.success) {
      if (o.editable) o.success({ confirm: true, content: o.__answer || "新名字" });
      else o.success({ confirm: confirmDelete });
    }
  },
  showToast() {},
  getStorageSync() {
    return "ff482865-c0d8-4f0b-9a0e-46e825dba539";
  },
  removeStorageSync() {
    calls.push(["removeStorageSync"]);
  },
  switchTab(o) {
    calls.push(["switchTab", o.url]);
  },
  setClipboardData() {},
};

let mineDef = null;
loadReal(
  path.join(ROOT, "pages/mine/mine.js"),
  {
    "utils/api": apiStub,
    "utils/auth": { ensureLogin: async () => ({}), refreshMe: async () => ({}) },
    "utils/nickname": { checkNickname: (s) => s },
  },
  {
    wx: wxStub,
    Page: (def) => {
      mineDef = def;
    },
  }
);

function minePage() {
  return {
    data: { me: null, busy: false, children: [] },
    setData(p) {
      Object.assign(this.data, p);
    },
    runChild: mineDef.runChild,
    loadChildren: mineDef.loadChildren,
    ask: mineDef.ask,
  };
}
function call(name, page, arg) {
  return mineDef[name].call(page, arg);
}

test("mine.bootstrap：无家庭时不拉孩子列表", async () => {
  calls.length = 0;
  const p = minePage();
  await call("bootstrap", p);
  // auth stub 返回 {}（无 family）→ 不拉孩子
  assert.equal(calls.filter((c) => c[0] === "users").length, 0);
});

test("mine.loadChildren：按家庭共享列表读入 data.children", async () => {
  calls.length = 0;
  const p = minePage();
  await call("loadChildren", p);
  assert.equal(calls[0][0], "users");
  assert.deepEqual(
    plain(p.data.children).map((c) => c.name),
    ["琪琪", "豆豆"]
  );
});

test("mine.addChild：弹窗取名后 createUser，并刷新列表", async () => {
  calls.length = 0;
  modals.length = 0;
  const p = minePage();
  await call("addChild", p);
  assert.equal(modals[0].title, "新建孩子");
  assert.ok(calls.some((c) => c[0] === "createUser" && c[1] === "新名字"));
  assert.ok(
    calls.some((c) => c[0] === "users"),
    "写完必须重新拉列表"
  );
});

test("mine.renameChild：带 id 改名，不改其它孩子", async () => {
  calls.length = 0;
  modals.length = 0;
  const p = minePage();
  await call("renameChild", p, {
    currentTarget: { dataset: { id: "9d1a3c7e-6b52-4f18-8a9c-2e7b5d0f1a44", name: "豆豆" } },
  });
  assert.ok(
    calls.some((c) => c[0] === "renameUser" && c[1] === "9d1a3c7e-6b52-4f18-8a9c-2e7b5d0f1a44")
  );
});

test("mine.deleteChild：取消二次确认不删；确认后删并清理 last_child 缓存", async () => {
  calls.length = 0;
  modals.length = 0;
  confirmDelete = false;
  const p = minePage();
  await call("deleteChild", p, {
    currentTarget: { dataset: { id: "ff482865-c0d8-4f0b-9a0e-46e825dba539", name: "琪琪" } },
  });
  assert.equal(modals[0].title, "删除孩子");
  assert.ok(modals[0].content.includes("琪琪"));
  assert.equal(calls.filter((c) => c[0] === "deleteUser").length, 0, "取消不能删");

  calls.length = 0;
  confirmDelete = true;
  await call("deleteChild", minePage(), {
    currentTarget: { dataset: { id: "ff482865-c0d8-4f0b-9a0e-46e825dba539", name: "琪琪" } },
  });
  assert.ok(
    calls.some((c) => c[0] === "deleteUser" && c[1] === "ff482865-c0d8-4f0b-9a0e-46e825dba539")
  );
  assert.ok(
    calls.some((c) => c[0] === "removeStorageSync"),
    "删掉当前孩子要清缓存"
  );
});

// ---- ② dp-select 已删除：入口与路由都不能再指向它 ----
test("dp-select 页面已移除，点头像改为就地换头像", () => {
  assert.equal(fs.existsSync(path.join(ROOT, "pages/dp-select")), false, "dp-select 目录应已删除");
  assert.ok(!src("app.json").includes("dp-select"), "app.json 不再注册该页");
  const head = src("pages/dp-editor/dpHeader.js");
  assert.ok(!head.includes("dp-select"), "点头像不再跳选择页");
  assert.ok(head.includes("toggleAvaPick"), "头像动作改为就地面板");
  const idx = src("pages/index/index.js");
  assert.ok(!idx.includes("dp-select"), "首页异常兜底不再跳选择页");
  const ed = src("pages/dp-editor/dp-editor.js");
  assert.ok(ed.includes("header.toggleAvaPick(this)"), "onAvaTap 走就地面板");
});

// ---- ③ goals / index 入口改指我的 ----
test("goals 与首页：建孩子入口都指向「我的」tabBar 页", () => {
  const gw = src("pages/goals/goals.wxml");
  assert.ok(gw.includes('bind:tap="gotoMine"'), "goals 去建孩子改绑 gotoMine");
  assert.ok(gw.includes("我的"));
  assert.ok(!gw.includes('bind:tap="gotoDailyPlan"'));
  const gj = src("pages/goals/goals.js");
  assert.ok(gj.includes('switchTab({ url: "/pages/mine/mine" })'));

  const ij = src("pages/index/index.js");
  assert.ok(ij.includes("if (!users || !users.length)"), "首页没孩子时仍要判断");
  const seg = ij.slice(
    ij.indexOf("if (!users || !users.length)"),
    ij.indexOf("if (!users || !users.length)") + 260
  );
  assert.ok(seg.includes("switchTab"), "首页没孩子改跳我的，不再跳 dp-select");
});

// ---- ④ mine.wxml 卡片结构 ----
test("mine.wxml：孩子账户卡片有新建按钮 + 每条孩子的改名/删除入口", () => {
  const wxml = src("pages/mine/mine.wxml");
  assert.ok(wxml.includes("孩子账户"));
  assert.ok(wxml.includes('bind:tap="addChild"'));
  assert.ok(wxml.includes('bind:tap="renameChild"'));
  assert.ok(wxml.includes('bind:tap="deleteChild"'));
  assert.ok(wxml.includes('wx:if="{{me.family}}"'), "孩子列表依赖家庭，无家庭不显示");
});
