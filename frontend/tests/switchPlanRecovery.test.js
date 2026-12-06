// 切天失败后必须恢复 _tasksLoaded：否则 persist/persistOrder 永久早退，界面正常但静默丢写。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./printTestUtils.js";

const src = fs.readFileSync(path.join(ROOT, "pages/dp-editor/dp-editor.js"), "utf8");

test("switchPlan 在 try 前置 false，catch 必须恢复 true", () => {
  const start = src.indexOf("async switchPlan(");
  assert.ok(start > 0, "找不到 switchPlan");
  const body = src.slice(start, start + 2600);
  assert.ok(body.includes("this._tasksLoaded = false"), "切天前应暂停写入");
  const catchAt = body.indexOf("} catch (e) {");
  assert.ok(catchAt > 0, "找不到 catch");
  const catchBody = body.slice(catchAt, catchAt + 500);
  assert.ok(
    catchBody.includes("this._tasksLoaded = true"),
    "切天失败后必须恢复 _tasksLoaded，否则本页所有保存静默失效"
  );
});

test("persist / persistOrder 仍保留加载前禁写守卫", () => {
  const persist = src.slice(src.indexOf("  persist(index)"), src.indexOf("  persistOrder()"));
  const order = src.slice(src.indexOf("  persistOrder()"), src.indexOf("  onUnload()"));
  assert.ok(persist.includes("if (!this._tasksLoaded) return"), "persist 禁写守卫被移除");
  assert.ok(order.includes("if (!this._tasksLoaded) return"), "persistOrder 禁写守卫被移除");
});
