// 小程序版 dailyPlanLogic 单测（CommonJS 移植版）
// 覆盖科目标签 + 任务分类 + 完成奖励星星
import { test } from "node:test";
import assert from "node:assert/strict";
import logic from "../miniprogram/utils/dailyPlanLogic.js";

const {
  SUBJECTS,
  NO_SUBJECT,
  CATEGORIES,
  DEFAULT_REWARD,
  AVATARS,
  avatarOf,
  defaultIconFor,
  subjectChips,
  blankTask,
  fromCommon,
  subjectMinutes,
  rewardDeltaOnToggle,
  PRESETS,
} = logic;

test("SUBJECTS 为四个科目（含运动）", () => {
  assert.deepEqual(SUBJECTS, ["语文", "数学", "英语", "运动"]);
});

test("blankTask 默认不选科目（科目是选填项）", () => {
  const b = blankTask();
  assert.equal(b.subject, NO_SUBJECT);
  assert.equal(b.subject, "");
  assert.equal(b.icon, "🌟", "没科目就不带学科图标");
});

test("fromCommon 继承常用任务的科目，缺省回退「不选」", () => {
  const a = fromCommon({ title: "背单词", kind: "task", subject: "英语" });
  assert.equal(a.subject, "英语");
  const b = fromCommon({ title: "抄写", kind: "task" });
  assert.equal(b.subject, NO_SUBJECT);
  assert.equal(b.icon, "🌟");
});

test("defaultIconFor：运动有专属图标，未知科目回退 🌟", () => {
  assert.equal(defaultIconFor("运动"), "⚽");
  assert.equal(defaultIconFor(""), "🌟");
});

test("subjectChips：只有 4 个科目（没有「不设」），选中态在 JS 里算好", () => {
  const chips = subjectChips("数学");
  assert.equal(chips.length, 4);
  assert.deepEqual(
    chips.map((c) => c.label),
    ["语文", "数学", "英语", "运动"]
  );
  assert.equal(chips[1].on, true, "数学高亮");
  assert.equal(chips[0].on, false);
  assert.equal(chips.filter((c) => c.on).length, 1, "同一时刻只有一个选中");
  // 没选科目时没有任何 chip 高亮，取消靠再点一次已选科目
  const none = subjectChips("");
  assert.equal(none.filter((c) => c.on).length, 0);
});

test("subjectMinutes 按科目汇总，仅统计 kind=task", () => {
  const tasks = [
    { kind: "task", subject: "语文", duration_min: 45 },
    { kind: "task", subject: "数学", duration_min: 30 },
    { kind: "task", subject: "英语", duration_min: 60 },
    { kind: "task", subject: "语文", duration_min: 15 },
    { kind: "task", subject: "运动", duration_min: 25 },
    { kind: "break", duration_min: 20 }, // 休息不计入
    { kind: "meal", duration_min: 60 }, // 用餐不计入
    { kind: "task", subject: "物理", duration_min: 25 }, // 非法科目 → 未分类
    { kind: "task", duration_min: 10 }, // 没选科目 → 未分类
  ];
  const s = subjectMinutes(tasks);
  assert.equal(s.语文, 60); // 45 + 15
  assert.equal(s.数学, 30);
  assert.equal(s.英语, 60);
  assert.equal(s.运动, 25);
  assert.equal(s.未分类, 35); // 25 + 10
  // 休息/用餐合计 80 分钟不应出现在任何科目里
  const total = s.语文 + s.数学 + s.英语 + s.运动 + s.未分类;
  assert.equal(total, 45 + 30 + 60 + 15 + 25 + 25 + 10);
});

test("subjectMinutes 容错空/非法入参", () => {
  const empty = { 语文: 0, 数学: 0, 英语: 0, 运动: 0, 未分类: 0 };
  assert.deepEqual(subjectMinutes([]), empty);
  assert.deepEqual(subjectMinutes(undefined), empty);
  assert.deepEqual(subjectMinutes(null), empty);
  // 脏 duration 按 0 处理
  assert.equal(subjectMinutes([{ kind: "task", subject: "数学", duration_min: "abc" }]).数学, 0);
});

test("PRESETS 不带科目（休息/用餐不属于科目）", () => {
  PRESETS.forEach((p) => {
    assert.ok(p.subject === undefined || p.subject === "");
  });
});

test("AVATARS 预置 20 个头像，icon 不重复且都带粉彩底色", () => {
  assert.equal(AVATARS.length, 20);
  const icons = AVATARS.map((a) => a.icon);
  assert.equal(new Set(icons).size, 20); // 不重复
  AVATARS.forEach((a) => {
    assert.ok(a.icon, "icon 非空");
    assert.match(a.bg, /^#[0-9a-f]{6}$/i); // 合法 hex 底色
  });
});

test("avatarOf 查表命中；未预置的 emoji 借用 🌟 底色", () => {
  assert.deepEqual(avatarOf("📖"), { icon: "📖", bg: "#eaf1ff" });
  // 老数据里不在 20 个预置内的 emoji：显示原 emoji，底色回退 🌟 的
  const legacy = avatarOf("🏃");
  assert.equal(legacy.icon, "🌟");
  assert.equal(legacy.bg, avatarOf("🌟").bg);
  // 空/undefined 同样回退
  assert.equal(avatarOf(undefined).icon, "🌟");
  assert.equal(avatarOf("").icon, "🌟");
});

test("defaultIconFor 按科目给默认头像", () => {
  assert.equal(defaultIconFor("语文"), "📖");
  assert.equal(defaultIconFor("数学"), "🔢");
  assert.equal(defaultIconFor("英语"), "🔤");
  assert.equal(defaultIconFor(""), "🌟");
  assert.equal(defaultIconFor("体育"), "🌟");
});

test("CATEGORIES 为固定的三类（学习/兴趣/生活）", () => {
  assert.deepEqual(CATEGORIES, ["学习", "兴趣", "生活"]);
});

test("blankTask 默认带分类(学习)与奖励(默认 1 颗星)", () => {
  const b = blankTask();
  assert.equal(DEFAULT_REWARD, 1);
  assert.equal(b.category, "学习");
  assert.equal(b.reward, DEFAULT_REWARD);
  assert.equal(b.reward, 1);
});

test("fromCommon 继承常用任务的分类与奖励，缺省回退默认", () => {
  const a = fromCommon({ title: "画画", kind: "task", category: "兴趣", reward: 8 });
  assert.equal(a.category, "兴趣");
  assert.equal(a.reward, 8);
  // 常用任务没有分类/奖励字段时回退默认
  const b = fromCommon({ title: "抄写", kind: "task" });
  assert.equal(b.category, "学习");
  assert.equal(b.reward, 1);
});

test("rewardDeltaOnToggle 完成加、取消扣，reward 取非负", () => {
  // 未完成的任务被打勾（oldDone=0 → 完成）→ +reward
  assert.equal(rewardDeltaOnToggle(0, 4), 4);
  assert.equal(rewardDeltaOnToggle(0, 0), 0);
  // 已完成的任务被取消（oldDone=1 → 取消）→ -reward
  assert.equal(rewardDeltaOnToggle(1, 4), -4);
  // reward 非法/负值按 0 处理，不产生负结算
  assert.equal(rewardDeltaOnToggle(0, "abc"), 0);
  assert.equal(rewardDeltaOnToggle(1, -5), 0);
});

test("weekdayIndex：周一=0 … 周日=6，非法日期返回 -1", () => {
  assert.equal(logic.weekdayIndex("2026-11-09"), 0); // 周一
  assert.equal(logic.weekdayIndex("2026-11-14"), 5); // 周六
  assert.equal(logic.weekdayIndex("2026-11-15"), 6); // 周日
  assert.equal(logic.weekdayIndex("2026-13-01"), -1); // 月份越界
  assert.equal(logic.weekdayIndex("2026-02-30"), -1); // 日期越界（不会被滚成 3-2）
  assert.equal(logic.weekdayIndex(""), -1);
});

test("weekDates：返回该天所在周的周一→周日 7 天，且包含该天", () => {
  const days = logic.weekDates("2026-11-14"); // 周六
  assert.equal(days.length, 7);
  assert.equal(days[0], "2026-11-09"); // 周一
  assert.equal(days[6], "2026-11-15"); // 周日
  assert.ok(days.includes("2026-11-14"));
  // 周一本身不能往前退到上一周
  assert.equal(logic.weekDates("2026-11-09")[0], "2026-11-09");
  // 周日要落在同一个周一开头的那周
  assert.equal(logic.weekDates("2026-11-15")[0], "2026-11-09");
  // 非法入参回退到今天所在周（同样是 7 天、周一起）
  const fb = logic.weekDates("bad");
  assert.equal(fb.length, 7);
  assert.equal(logic.weekdayIndex(fb[0]), 0);
});

test("childAvatarOf：同名永远同一个、空名回退第一个、值都在预置集合里", () => {
  assert.equal(logic.childAvatarOf("泡泡"), logic.childAvatarOf("泡泡"));
  assert.equal(logic.childAvatarOf(""), logic.CHILD_AVATARS[0]);
  ["泡泡", "小雨", "", "Kevin", "🐯"].forEach((n) => {
    assert.ok(logic.CHILD_AVATARS.includes(logic.childAvatarOf(n)));
  });
});

test("avatarOptions：预置头像全在、当前选中项唯一标记", () => {
  const opts = logic.avatarOptions("🎨");
  assert.equal(opts.length, AVATARS.length);
  assert.equal(opts.filter((o) => o.on).length, 1);
  assert.equal(opts.filter((o) => o.on)[0].ic, "🎨");
  // 缺省/空值回退 🌟 被标记
  const def = logic.avatarOptions("");
  assert.equal(def.filter((o) => o.on)[0].ic, "🌟");
  // 老数据里不在预置列表的 emoji：一个都不标记（卡片照旧显示原 emoji）
  assert.equal(logic.avatarOptions("🍇").filter((o) => o.on).length, 0);
});
