// 家庭维度礼物：纯列表函数 + 页面接线 + SQL 守卫
// 钉住：礼物不再写 child_users.meta.gifts；心愿/兑换历史不跟着商品下架；
//      空列表 ≠ 没初始化（meta.familyGiftsSeeded 区分）；SQL 迁移只 INSERT 不改源数据。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import catalog from "../miniprogram/utils/gifts.js";

const {
  DEFAULT_GIFTS,
  nameKey,
  hasGiftList,
  initialGifts,
  buildGiftList,
  deleteGift,
  addGift,
  updateGift,
} = catalog;
const CUSTOM = { id: "gift-1", name: "贴纸一套", cost: 12, icon: "🎁" };

test("initialGifts：默认种子只有 8 条且每次返回新对象，调用方改不到常量", () => {
  const a = initialGifts();
  assert.equal(a.length, 8);
  assert.deepEqual(a, DEFAULT_GIFTS);
  a[0].cost = 999;
  assert.equal(DEFAULT_GIFTS[0].cost, 10);
  assert.notEqual(initialGifts()[0], a[0]);
});

test("nameKey：与 SQL lower(btrim(name)) 对齐，前后端去重键一致", () => {
  assert.equal(nameKey("  冰淇淋  "), "冰淇淋");
  assert.equal(nameKey(" IceCream "), "icecream");
  assert.equal(nameKey(null), "");
});

test("hasGiftList：只有数组算已初始化，空数组也算（不自动补种子）", () => {
  assert.equal(hasGiftList([]), true);
  assert.equal(hasGiftList("bad"), false);
  assert.equal(hasGiftList(null), false);
});

test("buildGiftList：只读列表，按心愿名字打 wanted，不改原对象", () => {
  const list = initialGifts().concat([CUSTOM]);
  const out = buildGiftList(list, [{ name: "贴纸一套" }]);
  assert.equal(out.length, 9);
  assert.equal(out[8].wanted, true);
  assert.equal(out[0].wanted, false);
  assert.equal(out[0].wanted === undefined, false);
  assert.equal(list[8].wanted, undefined, "不改原对象");
  assert.deepEqual(buildGiftList(null, null), []);
  assert.deepEqual(buildGiftList([{ id: "" }], []), []);
});

test("deleteGift：真删一条且幂等，默认礼物与自定义礼物一视同仁", () => {
  const list = initialGifts().concat([CUSTOM]);
  const a = deleteGift(list, "icecream");
  assert.equal(a.length, 8);
  assert.equal(
    a.some((g) => g.id === "icecream"),
    false
  );
  assert.deepEqual(deleteGift(a, "icecream"), a);
  assert.equal(deleteGift(a, CUSTOM.id).length, 7);
  assert.equal(list.length, 9, "不改原数组");
});

test("addGift / updateGift：id 不变（历史 giftId 引用有效），不改原数组", () => {
  const list = initialGifts();
  assert.deepEqual(addGift(list, null), list);
  const a = addGift(list, CUSTOM);
  assert.equal(a.length, 9);
  const b = updateGift(a, "icecream", { cost: 88, name: "大冰淇淋", id: "hacked" });
  const edited = b.filter((g) => g.id === "icecream")[0];
  assert.equal(edited.cost, 88);
  assert.equal(edited.name, "大冰淇淋");
  assert.equal(edited.id, "icecream", "patch 里的 id 不许生效");
  assert.equal(a[0].cost, 10, "不改原数组");
  assert.deepEqual(updateGift(b, "nope", { cost: 5 }), b);
});

test("WXML 回归：编辑/删除角标对每条礼物都在，且不再有内置/自定义之分与恢复入口", () => {
  const wxml = readFileSync(
    new URL("../miniprogram/pages/gifts/gifts.wxml", import.meta.url),
    "utf8"
  );
  assert.ok(wxml.includes('class="g-corner g-edit"'), "编辑角标存在");
  assert.ok(wxml.includes('class="g-corner g-del"'), "删除角标存在");
  assert.ok(!wxml.includes("item.isCustom"), "不再区分内置/自定义");
  assert.ok(wxml.includes('catch:tap="editGift"'), "编辑角标绑定编辑事件");
  assert.ok(wxml.includes('catch:tap="removeGift"'), "删除角标绑定删除事件");
  assert.ok(wxml.includes("{{formEditing ? '编辑礼物' : '添加礼物'}}"), "标题随模式切换");
  assert.ok(!wxml.includes("restoreBuiltin"), "不再需要恢复内置礼物入口");
});

test("页面接线：礼物走 api.dp.familyGifts，不再 patchChildMeta({ gifts })", () => {
  const js = readFileSync(new URL("../miniprogram/pages/gifts/gifts.js", import.meta.url), "utf8");
  for (const call of ["list", "seed", "add", "update", "remove"]) {
    assert.ok(js.includes(`api.dp.familyGifts.${call}`), `缺少 familyGifts.${call} 接线`);
  }
  assert.ok(js.includes("auth.ensureLogin()"), "要拿 me.family.code 当家庭码");
  assert.ok(js.includes("familyGiftsSeeded"), "空列表靠标记区分，不能盲目补种子");
  assert.ok(
    !js.includes("patchChildMeta(this.data.childUserId, { gifts:"),
    "礼物绝不能再写回 child meta"
  );
  assert.ok(js.includes("catalog.updateGift(oldList,"), "编辑按家庭列表更新");
  assert.ok(js.includes("catalog.addGift(oldList,"), "新增按家庭列表追加");
});

test("SQL 守卫：family_gifts 双唯一 + 家庭 RLS + 只 INSERT 迁移，不动孩子源数据", () => {
  const sql = readFileSync(new URL("../../scripts/mp_family_gifts.sql", import.meta.url), "utf8");
  for (const piece of [
    "CREATE TABLE IF NOT EXISTS public.family_gifts",
    "UNIQUE (family_code, gift_id)",
    "UNIQUE (family_code, name_key)",
    "CREATE POLICY family_gifts_owner",
    "CREATE POLICY family_gifts_family",
    "ON CONFLICT DO NOTHING",
    "former_ids",
  ]) {
    assert.ok(sql.includes(piece), `SQL 缺少 ${piece}`);
  }
  assert.ok(!sql.includes("UPDATE public.child_users"), "迁移不得改孩子 meta");
  assert.ok(!sql.includes("DELETE FROM public.child_users"), "迁移不得删孩子数据");
});
