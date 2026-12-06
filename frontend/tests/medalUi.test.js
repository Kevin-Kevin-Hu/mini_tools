// 勋章机制 UI 接线守卫：创建页绑定、详情页领取、个人主页入口与注册。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const src = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("创建目标页：勋章选择区 + 预设/自定义 + 写入 goals.data.medal", () => {
  const wxml = src("miniprogram/pages/goals/goals.wxml");
  assert.match(wxml, /达成后可领哪枚勋章/, "表单有勋章选择区");
  assert.match(wxml, /wx:for="\{\{medalList\}\}"/, "勋章目录数据驱动");
  assert.match(wxml, /createMedal/, "有自定义勋章入口");
  assert.match(wxml, /onPickMedal/, "有选择事件");

  const js = src("miniprogram/pages/goals/goals.js");
  assert.match(js, /goMedal\.prepare\(this\)/, "进入页面准备勋章目录");
  assert.match(js, /goMedal\.selected\(this\)/, "创建时取选中的勋章");
  assert.match(js, /data: medal \? \{ medal \} : \{\}/, "勋章快照写进 goals.data.medal");
  const s = src("miniprogram/pages/goals/goMedal.js");
  assert.match(s, /seedMedals/, "预设作一次性种子");
  assert.match(s, /mutateMetaArray/, "勋章目录走原子数组变更（不整份覆盖 meta）");
  assert.match(s, /"add"/, "自定义勋章按 id 幂等追加");
  assert.ok(!s.includes("patchChildMeta"), "不许再用整份数组 patch 覆盖勋章目录");
});

test("目标列表卡片：从 data.medal 注入勋章名并显示", () => {
  const wxml = src("miniprogram/pages/goals/goals.wxml");
  assert.match(
    wxml,
    /class="g-medal"[^>]*>\{\{item\.medal\.icon\}\} \{\{item\.medal\.name\}\}/,
    "卡片显示勋章图标+名称"
  );
  const js = src("miniprogram/pages/goals/goals.js");
  assert.match(
    js,
    /r\.medal = medals\.bindMedal\(r\.data && r\.data\.medal\)/,
    "勋章来自 goals.data.medal 快照"
  );
});

test("详情页：勋章卡展示绑定状态，领取按钮仅在达成且未领时出现", () => {
  const wxml = src("miniprogram/pages/goal-detail/goal-detail.wxml");
  assert.match(wxml, /badge-card/, "有勋章卡");
  assert.match(wxml, /badgeClaimed \? '已领取 · 可在个人主页勋章墙查看'/, "已领状态可见");
  assert.match(wxml, /isDone && !badgeClaimed/, "按钮条件：达成且未领");
  assert.match(wxml, /bind:tap="claimMedal"/, "领取按钮接线");
  const js = src("miniprogram/pages/goal-detail/goal-detail.js");
  assert.match(js, /api\.dp\.getChildMeta\(d\.uid\)/, "读 meta 判断领取状态");
  assert.match(js, /medals\.hasBadge\(meta && meta\.badges, d\.goalId\)/, "按目标 id 判已领");
  assert.match(js, /badge: \(node\.data && node\.data\.medal\) \|\| null/, "读取绑定的勋章");
  assert.match(js, /claimMedal\(\)[\s\S]*life\.claimMedal\(this\)/, "页面转发领取事件");
});

test("个人主页：只从我的页孩子列表进入 + 勋章墙接线", () => {
  const app = JSON.parse(src("miniprogram/app.json"));
  assert.ok(app.pages.includes("pages/child-home/child-home"), "注册到 app.json");
  const index = src("miniprogram/pages/index/index.wxml");
  assert.ok(!index.includes("goChildHome"), "首页不放孩子主页入口卡");
  const indexJs = src("miniprogram/pages/index/index.js");
  assert.ok(!indexJs.includes("goChildHome"), "首页不保留跳转实现");
  const mine = src("miniprogram/pages/mine/mine.wxml");
  assert.match(mine, /goChildHome/, "我的页孩子列表有主页入口");
  const mineJs = src("miniprogram/pages/mine/mine.js");
  assert.match(mineJs, /child-home.*uid=/, "进主页时带上点中的孩子 uid");
  const wxml = src("miniprogram/pages/child-home/child-home.wxml");
  assert.match(wxml, /stats\.stars/, "星星统计");
  assert.match(wxml, /stats\.gifts/, "礼物数量");
  assert.match(wxml, /stats\.badges/, "勋章数量");
  assert.match(wxml, /wx:for="\{\{wall\}\}"/, "勋章墙数据驱动");
  assert.match(wxml, /\{\{item\.icon \|\| '🏅'\}\}/, "待领取也显示绑定的图标，无图标回退勋章占位");
  assert.ok(!wxml.includes("❔"), "勋章墙不许出现问号占位");
  const wxss = src("miniprogram/pages/child-home/child-home.wxss");
  assert.match(wxss, /\.m\.pending \.m-ico/, "待领取图标灰显，与已领取区分");
  const js = src("miniprogram/pages/child-home/child-home.js");
  assert.match(js, /api\.dp\.planDayFlags\(uid, dates\)/, "连续打卡走轻量标记查询");
  assert.match(js, /medals\.buildWall\(meta, goals\)/, "勋章墙组装");
});
