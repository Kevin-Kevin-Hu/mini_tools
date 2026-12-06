// 访问切面守卫：UUID 格式、本人校验、家长-孩子归属校验。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import guard from "../miniprogram/utils/accessGuard.js";
import { ROOT } from "./printTestUtils.js";

const CHILD = "ff482865-c0d8-4f0b-9a0e-46e825dba539";
const OTHER = "9d1a3c7e-6b52-4f18-8a9c-2e7b5d0f1a44";

test("isUuid：只认标准 uuid 字符串", () => {
  assert.equal(guard.isUuid(CHILD), true);
  assert.equal(guard.isUuid(CHILD.toUpperCase()), true);
  assert.equal(guard.isUuid(""), false);
  assert.equal(guard.isUuid("c1"), false);
  assert.equal(guard.isUuid(null), false);
  assert.equal(guard.isUuid(CHILD + "x"), false);
});

test("assertChildId：脏 id 必须抛错，好 id 原样返回", () => {
  assert.equal(guard.assertChildId(CHILD), CHILD);
  assert.throws(() => guard.assertChildId(""), /格式不正确/);
  assert.throws(() => guard.assertChildId("wx:attacker"), /格式不正确/);
  assert.throws(() => guard.assertChildId(undefined), /格式不正确/);
});

test("assertSameUser：actor 与 target 必须一致", () => {
  assert.equal(guard.assertSameUser(CHILD, CHILD), CHILD);
  assert.throws(() => guard.assertSameUser(CHILD, OTHER), /只能操作自己的资料/);
  assert.throws(() => guard.assertSameUser("", CHILD), /只能操作自己的资料/);
});

test("assertChildManaged：孩子必须在可见列表里", () => {
  const list = [{ id: CHILD }, { id: OTHER }];
  assert.equal(guard.assertChildManaged(CHILD, list), CHILD);
  assert.throws(
    () => guard.assertChildManaged("00000000-0000-4000-8000-000000000000", list),
    /不能操作其他孩子/
  );
  assert.throws(() => guard.assertChildManaged(CHILD, []), /不能操作其他孩子/);
  assert.equal(guard.assertChildManaged(CHILD, null), CHILD);
});

test("前端 API 边界已接入切面：所有孩子 id 参数先过 assertChildId", () => {
  const api = fs.readFileSync(path.join(ROOT, "utils/api.js"), "utf8");
  const goal = fs.readFileSync(path.join(ROOT, "utils/goalApi.js"), "utf8");
  const postpone = fs.readFileSync(path.join(ROOT, "utils/taskPostpone.js"), "utf8");
  for (const src of [api, goal, postpone]) {
    assert.ok(src.includes("guard.assertChildId"), "缺少 assertChildId 接入");
  }
  assert.ok(api.includes("guard.assertChildId(a && a.childId)"), "状态 RPC 未校验 childId");
  assert.ok(goal.includes('guard.assertUuid(id, "目标")'), "目标 id 未校验 uuid");
});
