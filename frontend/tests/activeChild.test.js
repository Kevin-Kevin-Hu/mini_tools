// 全局当前孩子 activeChild 的行为守卫：
//   set/get 往返、广播与退订、pick 的失效回退、remove 清空。
// 模块依赖 wx storage，这里用 global.wx 的内存 mock。
import { test } from "node:test";
import assert from "node:assert/strict";
import activeChild from "../miniprogram/utils/activeChild.js";

function freshWx() {
  return {
    _store: {},
    getStorageSync(k) {
      return this._store[k] || "";
    },
    setStorageSync(k, v) {
      this._store[k] = v;
    },
    removeStorageSync(k) {
      delete this._store[k];
    },
  };
}

const USERS = [
  { id: "c1", name: "琪琪" },
  { id: "c2", name: "豆豆" },
];

test("set/get：写入并读回当前孩子", () => {
  global.wx = freshWx();
  activeChild.set("c1");
  assert.equal(activeChild.get(), "c1");
  activeChild.set("c2");
  assert.equal(activeChild.get(), "c2");
});

test("set/remove：广播给订阅者，退订后不再收到", () => {
  global.wx = freshWx();
  const seen = [];
  const off = activeChild.subscribe((uid) => seen.push(uid));
  activeChild.set("c1");
  assert.deepEqual(seen, ["c1"]);
  off();
  activeChild.set("c2");
  assert.deepEqual(seen, ["c1"], "退订后不应再收到广播");
});

test("remove：清空并广播空串", () => {
  global.wx = freshWx();
  activeChild.set("c1");
  const seen = [];
  activeChild.subscribe((uid) => seen.push(uid));
  activeChild.remove();
  assert.equal(activeChild.get(), "");
  assert.deepEqual(seen, [""]);
});

test('set("")：等价于 remove', () => {
  global.wx = freshWx();
  activeChild.set("c1");
  activeChild.set("");
  assert.equal(activeChild.get(), "");
});

test("pick：缓存有效返回缓存", () => {
  global.wx = freshWx();
  activeChild.set("c2");
  assert.equal(activeChild.pick(USERS), "c2");
});

test("pick：缓存的孩子已被删，回退到现存第一个", () => {
  global.wx = freshWx();
  activeChild.set("c9"); // 已不存在
  assert.equal(activeChild.pick(USERS), "c1");
  // 换家庭后列表完全不同的孩子也能正确回退
  assert.equal(activeChild.pick([{ id: "d1", name: "新家的孩子" }]), "d1");
});

test("pick：没有缓存 / 空列表", () => {
  global.wx = freshWx();
  assert.equal(activeChild.pick(USERS), "c1", "无缓存回退第一个");
  assert.equal(activeChild.pick([]), "", "空列表返回空串");
  assert.equal(activeChild.pick(), "");
});

test("subscribe：非函数参数安全返回退订函数", () => {
  global.wx = freshWx();
  const off = activeChild.subscribe(null);
  assert.equal(typeof off, "function");
  assert.doesNotThrow(() => off());
});

test("广播回调抛错不影响其他订阅者", () => {
  global.wx = freshWx();
  const seen = [];
  activeChild.subscribe(() => {
    throw new Error("boom");
  });
  activeChild.subscribe((uid) => seen.push(uid));
  assert.doesNotThrow(() => activeChild.set("c1"));
  assert.deepEqual(seen, ["c1"]);
});

// ---- 静态守卫：写入口统一 + child-chip 接线 ----
import fs from "node:fs";
import path from "node:path";

const MP = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "miniprogram");
function src(rel) {
  return fs.readFileSync(path.join(MP, rel), "utf8");
}

test("写入口统一：业务页面不再直接读写 dp_last_child", () => {
  for (const f of [
    "pages/dp-editor/dpHeader.js",
    "pages/dp-editor/dp-editor.js",
    "pages/goals/goals.js",
    "pages/mine/mine.js",
    "pages/index/index.js",
    "pages/child-home/child-home.js",
    "pages/gifts/gifts.js",
    "pages/wishlist/wishlist.js",
  ]) {
    assert.ok(!src(f).includes("dp_last_child"), `${f} 不再直接碰 dp_last_child`);
  }
  assert.ok(
    src("utils/activeChild.js").includes('KEY = "dp_last_child"'),
    "唯一持有点是 activeChild"
  );
});

test("child-chip：接入页面注册组件并接线 switch 事件", () => {
  const wired = {
    "pages/dp-editor/dp-editor.json": "pages/dp-editor/dp-editor.wxml",
    "pages/goals/goals.json": "pages/goals/goals.wxml",
    "pages/child-home/child-home.json": "pages/child-home/child-home.wxml",
    "pages/gifts/gifts.json": "pages/gifts/gifts.wxml",
  };
  for (const [json, wxml] of Object.entries(wired)) {
    assert.ok(src(json).includes("child-chip"), `${json} 注册 child-chip`);
    assert.ok(src(wxml).includes("<child-chip"), `${wxml} 使用 child-chip`);
  }
  // 组件的 switch 由页面落全局（dp-editor / goals），gifts / child-home 靠广播重载
  assert.ok(src("pages/dp-editor/dp-editor.js").includes("onChildSwitch"), "编辑页接 switch");
  assert.ok(src("pages/goals/goals.js").includes("onChildSwitch"), "目标页接 switch");
});

test("child-chip：订阅全局广播并自拉数据，页面无需传孩子信息", () => {
  const comp = src("components/child-chip/index.js");
  assert.ok(comp.includes("activeChild.subscribe"), "订阅全局广播");
  assert.ok(comp.includes("activeChild.pick"), "失效回退用 pick");
  assert.ok(comp.includes("triggerEvent"), "切孩子走 switch 事件");
  assert.ok(!/wx\.showActionSheet\s*\(/.test(comp), "切孩子不用 showActionSheet（6 项上限）");
});
