// 勋章机制：预设种子 + 自定义目录 + 目标绑定快照 + 手动领取（与完成解绑）+ 幂等。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import medals from "../miniprogram/utils/medals.js";

const ROOT = path.join(import.meta.dirname, "..", "miniprogram");
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function meta(patch = {}) {
  return { stars: 12, wishes: [], redeemed: [], ...patch };
}

test("预设勋章是低年级场景，目录只做一次性种子", () => {
  assert.ok(medals.PRESET_MEDALS.length >= 6);
  const names = medals.PRESET_MEDALS.map((m) => m.name).join("|");
  assert.match(names, /阅读|数学|坚持/);
  assert.equal(medals.hasMedalList(meta()), false);
  assert.equal(medals.hasMedalList(meta({ medals: [] })), true, "删光了不能再补回");
  const seeded = medals.seedMedals(meta({ customMedals: [{ id: "x", name: "自造" }] }));
  assert.equal(seeded.medals.length, medals.PRESET_MEDALS.length + 1);
  assert.equal(seeded.stars, 12, "其它字段不动");
  assert.equal(meta().medals, undefined, "不改原对象");
});

test("勋章目录增删改：id 不变，删除不碰目标绑定和已领记录", () => {
  let m = medals.seedMedals(meta());
  const custom = { id: "m-1", name: "古诗小达人", icon: "📜" };
  m = medals.addMedal(m, custom);
  assert.equal(medals.buildMedalList(m).length, medals.PRESET_MEDALS.length + 1);
  m = medals.updateMedal(m, "m-1", { name: "古诗大王", icon: "🏆" });
  const hit = medals.buildMedalList(m).filter((g) => g.id === "m-1")[0];
  assert.deepEqual(hit, { id: "m-1", name: "古诗大王", icon: "🏆" }, "id 不变");
  const withBadges = Object.assign({}, m, { badges: [{ goalId: "g1" }] });
  m = medals.deleteMedal(withBadges, "m-1");
  assert.equal(
    medals.buildMedalList(m).some((g) => g.id === "m-1"),
    false
  );
  assert.equal(m.badges.length, 1, "已领记录不动");
});

test("bindMedal 只存 id/name/icon 快照", () => {
  assert.deepEqual(medals.bindMedal({ id: "r", name: "阅读之星", icon: "📖", extra: 1 }), {
    id: "r",
    name: "阅读之星",
    icon: "📖",
  });
  assert.equal(medals.bindMedal(null), null);
});

test("领取按目标 id 幂等：重复点只留一条，新在前，上限 50", () => {
  const goal = { id: "g1", title: "背古诗" };
  const medal = { id: "poem", name: "古诗小达人", icon: "📜" };
  let badges = medals.claimBadge([], goal, medal, "2026-11-27");
  assert.equal(badges.length, 1);
  assert.equal(badges[0].goalId, "g1");
  assert.equal(badges[0].name, "古诗小达人");
  badges = medals.claimBadge(badges, goal, medal, "2026-11-28");
  assert.equal(badges.length, 1, "同一目标重复领取不新增");
  assert.equal(badges[0].at, "2026-11-28", "刷新领取日期");
  const many = Array.from({ length: 60 }, (_, i) => ({
    goalId: "g" + i,
    id: "g" + i,
  }));
  assert.equal(medals.claimBadge(many, goal, medal, "x").length, 50);
  assert.equal(medals.hasBadge(badges, "g1"), true);
  assert.equal(medals.hasBadge(badges, "other"), false);
});

test("没有绑定勋章时领取退回目标名 + 默认图标，不抛错", () => {
  const b = medals.claimBadge([], { id: "g", title: "Runner" }, null, "2026-11-27");
  assert.equal(b[0].name, "Runner");
  assert.equal(b[0].icon, "🏅");
});

test("勋章墙：已领的亮色在前，done 未领的占位，已领的不重复占位", () => {
  const goal1 = {
    id: "g1",
    title: "背古诗",
    data: { medal: { id: "poem", name: "古诗小达人", icon: "📜" } },
  };
  const goal2 = {
    id: "g2",
    title: "阅读",
    data: { medal: { id: "read", name: "阅读之星", icon: "📖" } },
  };
  const m = { badges: [medals.claimBadge([], goal1, goal1.data.medal, "2026-11-27")[0]] };
  const wall = medals.buildWall(m, [goal1, goal2]);
  assert.equal(wall.length, 2);
  assert.equal(wall[0].claimed, true);
  assert.equal(wall[0].name, "古诗小达人");
  assert.equal(wall[1].claimed, false, "g2 未领 → 待领取占位");
  assert.equal(wall.filter((x) => x.goalId === "g1").length, 1, "已领不重复占位");
});

test("完成与领取解绑：markDone 不再自动发勋章，领取是独立入口", () => {
  const life = src("pages/goal-detail/gdLifecycle.js");
  const markDone = life.slice(life.indexOf("async function markDone"), life.indexOf("// 重新开启"));
  assert.ok(!markDone.includes("awardBadge"), "标记完成不能再自动发勋章");
  assert.ok(!markDone.includes("claimBadge"), "完成里也不能偷偷领，必须孩子主动点");
  assert.match(life, /async function claimMedal\(/, "有独立的领取入口");
  assert.match(life, /medals\.claimBadge\(/, "领取走勋章模块的幂等逻辑");
  const wxml = src("pages/goal-detail/goal-detail.wxml");
  assert.match(wxml, /bind:tap="claimMedal"/, "详情页有领取按钮");
});
