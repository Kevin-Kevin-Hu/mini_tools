// 家庭礼物 API 单测：用假 cloud 链式客户端跑真实 familyGiftsApi。
// 钉住：只读 family_gifts、不传 owner_id、gift_id 不变、种子不重复、删除按家庭隔离。
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

const build = loadReal(path.join(ROOT, "utils/familyGiftsApi.js"));
const FAM = "26FJQS";
const OTHER = "OTHER1";

function makeDb(seed) {
  const rows = (seed || []).map((r) => ({ ...r }));
  const inserts = [];
  const run = (ctx) => {
    const list = rows;
    if (ctx.op === "insert") {
      const row = { ...ctx.row };
      inserts.push(row);
      const dup = list.some(
        (r) =>
          r.family_code === row.family_code &&
          (r.gift_id === row.gift_id || r.name_key === row.name_key)
      );
      if (dup) return { data: null, error: { code: "23505", message: "duplicate" } };
      list.push(row);
      return { data: [row], error: null };
    }
    let hit = list.filter((r) => ctx.filters.every((f) => r[f.c] === f.v));
    if (ctx.op === "update") {
      hit.forEach((r) => Object.assign(r, ctx.patch));
      return { data: null, error: null };
    }
    if (ctx.op === "delete") {
      hit.forEach((r) => list.splice(list.indexOf(r), 1));
      return { data: null, error: null };
    }
    if (ctx.order) hit = hit.slice().sort((a, b) => (a[ctx.order] || 0) - (b[ctx.order] || 0));
    return { data: hit, error: null };
  };
  function from(table) {
    const ctx = { table, op: "select", row: null, patch: null, filters: [], order: null };
    const chain = {
      select() {
        return chain;
      },
      insert(row) {
        ctx.op = "insert";
        ctx.row = row;
        return chain;
      },
      update(patch) {
        ctx.op = "update";
        ctx.patch = patch;
        return chain;
      },
      delete() {
        ctx.op = "delete";
        return chain;
      },
      eq(c, v) {
        ctx.filters.push({ c, v });
        return chain;
      },
      order(c) {
        ctx.order = c;
        return chain;
      },
      then(res, rej) {
        try {
          res(run(ctx));
        } catch (e) {
          rej(e);
        }
      },
    };
    return chain;
  }
  return { cloud: { database: { from } }, rows, inserts };
}

function apiOf(db) {
  return build({ cloud: db.cloud, fail: (e) => new Error((e && e.message) || "db error") });
}

test("list：只取本家庭礼物，按 ord 排序，gift_id → id、cost → 数字", async () => {
  const db = makeDb([
    { family_code: OTHER, gift_id: "x", name: "别人家的", cost: 1, ord: 0 },
    {
      family_code: FAM,
      gift_id: "b",
      name: "B",
      cost: "20",
      ord: 1,
      data: { former_ids: ["old"] },
    },
    { family_code: FAM, gift_id: "a", name: "A", cost: 5, ord: 0 },
  ]);
  const list = await apiOf(db).list(FAM);
  assert.deepEqual(
    list.map((g) => g.id),
    ["a", "b"]
  );
  assert.equal(list[1].cost, 20);
  assert.deepEqual(list[1].former_ids, ["old"]);
  assert.equal(list.length, 2, "不能读到别的家庭");
});

test("seed：一次性种子，重复调用 / 已有同名或同 id 都不建双份，且不传 owner_id", async () => {
  const db = makeDb([]);
  const api = apiOf(db);
  const seeds = [
    { id: "icecream", name: "冰淇淋", cost: 10, icon: "🍦" },
    { id: "game", name: "游戏时间1小时", cost: 15, icon: "🎮" },
  ];
  const first = await api.seed(FAM, seeds);
  assert.equal(first.length, 2);
  const second = await api.seed(FAM, seeds);
  assert.equal(second.length, 2);
  assert.equal(db.inserts.length, 2);
  assert.equal(db.inserts[0].name_key, "冰淇淋");
  assert.equal(db.inserts[0].owner_id, undefined, "owner_id 只能由数据库默认填");
  // 同名不同 id 也要跳过（RLS 下并发另一个家长刚加过）
  const third = await api.seed(FAM, [{ id: "another", name: " 冰淇淋 ", cost: 9 }]);
  assert.equal(third.length, 2);
});

test("add / update：写 name_key、不传 owner_id；gift_id 永远不被改写", async () => {
  const db = makeDb([]);
  const api = apiOf(db);
  await api.add(FAM, { id: "gift-1", name: "  贴纸一套 ", cost: 12, icon: "🎁", ord: 3 });
  const row = db.rows[0];
  assert.equal(row.name_key, "贴纸一套");
  assert.equal(row.ord, 3);
  assert.equal(row.owner_id, undefined);

  await api.update(FAM, "gift-1", { id: "hacked", name: "新名字", cost: 8 });
  assert.equal(db.rows[0].gift_id, "gift-1", "历史 giftId 引用不能失效");
  assert.equal(db.rows[0].name_key, "新名字");
  assert.equal(db.rows[0].cost, 8);
});

test("remove：只删指定家庭的指定礼物，空 id 直接拒绝", async () => {
  const db = makeDb([
    { family_code: FAM, gift_id: "a", name: "A", cost: 1, ord: 0 },
    { family_code: FAM, gift_id: "b", name: "B", cost: 2, ord: 1 },
    { family_code: OTHER, gift_id: "a", name: "A2", cost: 1, ord: 0 },
  ]);
  const api = apiOf(db);
  await api.remove(FAM, "a");
  assert.deepEqual(
    db.rows.map((r) => r.family_code + ":" + r.gift_id).sort(),
    [FAM + ":b", OTHER + ":a"].sort()
  );
  await assert.rejects(() => api.remove(FAM, ""), /缺少礼物 id/);
  await assert.rejects(() => api.add("", { id: "x", name: "X" }), /尚未确定家庭/);
});
