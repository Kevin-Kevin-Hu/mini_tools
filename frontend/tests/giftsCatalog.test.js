// 礼物全部数据化：默认礼物只做一次性种子，之后任何一条都能真删
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import catalog from "../miniprogram/utils/gifts.js";

const { DEFAULT_GIFTS, hasGiftList, seedGifts, buildGiftList, deleteGift, addGift } = catalog;
const CUSTOM = { id: "gift-1", name: "贴纸一套", cost: 12, icon: "🎁" };

function meta(patch = {}) {
  return { stars: 30, wishes: [], redeemed: [], ...patch };
}

test("hasGiftList：空数组也算已初始化，删光后不能自动补回", () => {
  assert.equal(hasGiftList(meta()), false);
  assert.equal(hasGiftList(meta({ gifts: [] })), true, "家长全删光了就保持空");
  assert.equal(hasGiftList(meta({ gifts: "bad" })), false);
  assert.equal(hasGiftList(null), false);
});

test("seedGifts：默认礼物 + 旧 customGifts 一次性写入 meta.gifts，其它字段原样保留", () => {
  const m = meta({
    wishes: [{ name: "冰淇淋" }],
    redeemed: [{ giftId: "icecream", name: "冰淇淋" }],
    customGifts: [CUSTOM],
  });
  const a = seedGifts(m);
  assert.equal(a.gifts.length, DEFAULT_GIFTS.length + 1);
  assert.equal(a.gifts[0].id, DEFAULT_GIFTS[0].id);
  assert.equal(a.gifts[a.gifts.length - 1].id, CUSTOM.id);
  assert.equal(a.stars, 30);
  assert.deepEqual(a.wishes, m.wishes);
  assert.deepEqual(a.redeemed, m.redeemed);
  assert.equal(m.gifts, undefined, "不改原对象");
  assert.equal(hasGiftList(a), true, "种子写完后不再重复 seed");
  assert.equal(seedGifts(null).gifts.length, DEFAULT_GIFTS.length);
});

test("buildGiftList：只读 meta.gifts，代码里的默认目录不再参与渲染", () => {
  const m = seedGifts(meta({ wishes: [{ name: "贴纸一套" }], customGifts: [CUSTOM] }));
  const list = buildGiftList(m);
  assert.equal(list.length, DEFAULT_GIFTS.length + 1);
  assert.equal(list[list.length - 1].wanted, true, "心愿按名字命中");
  assert.equal(list[0].wanted, false);
  // 删光之后就是空列表，绝不能把默认礼物补回来
  assert.deepEqual(buildGiftList(meta({ gifts: [] })), []);
  assert.deepEqual(buildGiftList(null), []);
  assert.deepEqual(buildGiftList(meta({ gifts: "bad", wishes: null })), []);
});

test("deleteGift：默认礼物和自定义礼物一样真删，重复删幂等，历史字段不动", () => {
  const m = seedGifts(meta({ customGifts: [CUSTOM] }));
  const a = deleteGift(m, "icecream");
  assert.equal(a.gifts.length, m.gifts.length - 1);
  assert.equal(
    a.gifts.some((g) => g.id === "icecream"),
    false
  );
  assert.equal(a.deletedGiftIds, undefined, "不再有软删列表");
  assert.equal(a.stars, 30);
  assert.equal(m.gifts.length, DEFAULT_GIFTS.length + 1, "不改原对象");
  assert.deepEqual(deleteGift(a, "icecream").gifts, a.gifts);
  const b = deleteGift(a, CUSTOM.id);
  assert.equal(b.gifts.length, DEFAULT_GIFTS.length - 1);
  assert.equal(
    buildGiftList(b).some((g) => g.id === CUSTOM.id),
    false
  );
});

test("deleteGift / addGift：空 id、脏数据容错", () => {
  const dirty = meta({ gifts: null, customGifts: null });
  assert.equal(deleteGift(dirty, "").gifts, null);
  assert.deepEqual(deleteGift(dirty, "x").gifts, []);
  assert.deepEqual(addGift(dirty, null).gifts, null);
  assert.deepEqual(addGift(dirty, CUSTOM).gifts, [CUSTOM]);
  assert.equal(addGift(null, CUSTOM).gifts.length, 1);
});

test("端到端：种子 → 删掉默认礼物 → 下次进入不会自动补回", () => {
  let m = seedGifts(meta());
  m = deleteGift(m, "book");
  assert.equal(hasGiftList(m), true);
  const nextLoad = hasGiftList(m) ? m : seedGifts(m);
  assert.equal(nextLoad.gifts.length, DEFAULT_GIFTS.length - 1);
  assert.equal(
    buildGiftList(nextLoad).some((g) => g.id === "book"),
    false
  );
  m = addGift(m, CUSTOM);
  assert.equal(
    buildGiftList(m).some((g) => g.id === CUSTOM.id),
    true
  );
});

test("WXML 回归：删除角标对每条礼物都在，且不再有内置/自定义之分与恢复入口", () => {
  const wxml = readFileSync(
    new URL("../miniprogram/pages/gifts/gifts.wxml", import.meta.url),
    "utf8"
  );
  assert.ok(wxml.includes('class="g-del"'), "删除角标存在");
  assert.ok(!wxml.includes("item.isCustom"), "不再区分内置/自定义");
  assert.ok(wxml.includes('catch:tap="removeGift"'), "角标绑定删除事件");
  assert.ok(!wxml.includes("restoreBuiltin"), "不再需要恢复内置礼物入口");
});
