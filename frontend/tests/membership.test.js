// 会员等级展示元数据的纯函数测试（沙箱加载 CommonJS 模块，见 printTestUtils）
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

const membership = loadReal(path.join(ROOT, "utils/membership.js"));

test("等级元数据：free / bronze / diamond 各有图标与名称，未知等级回落 free", () => {
  assert.equal(membership.metaOf("free").name, "免费会员");
  assert.equal(membership.metaOf("diamond").name, "钻石会员");
  assert.equal(membership.metaOf("diamond").icon, "💎");
  assert.equal(membership.metaOf("free").icon, "🆓");
  assert.equal(membership.metaOf("bronze").name, "青铜会员");
  assert.equal(membership.metaOf("bronze").icon, "🥉");
  assert.deepEqual(membership.metaOf("gold"), membership.LEVEL_META.free);
  assert.deepEqual(membership.metaOf(undefined), membership.LEVEL_META.free);
});

test("expireText：ISO 串 → YYYY-MM-DD，非法输入返回空串", () => {
  assert.equal(membership.expireText("2027-01-05T16:00:00+00:00"), "2027-01-06"); // +8 = 1月6日 0点
  assert.equal(membership.expireText("2026-12-31T15:59:59.000Z"), "2026-12-31"); // +8 = 12-31 23:59
  assert.equal(membership.expireText(""), "");
  assert.equal(membership.expireText(null), "");
  assert.equal(membership.expireText("不是日期"), "");
});

test("badgeOf：active 钻石显示到期日；非 active 一律按免费展示", () => {
  const d = membership.badgeOf({
    level: "diamond",
    expire_at: "2030-03-08T15:59:59.000Z",
    active: true,
  });
  assert.equal(d.level, "diamond");
  assert.equal(d.icon, "💎");
  assert.equal(d.name, "钻石会员");
  assert.equal(d.active, true);
  assert.equal(d.sub, "2030-03-08 到期");

  const expired = membership.badgeOf({ level: "diamond", expire_at: "2020-01-01", active: false });
  assert.equal(expired.level, "free");
  assert.equal(expired.name, "免费会员");
  assert.equal(expired.icon, "🆓");
  assert.equal(expired.sub, "");

  // 服务端不可用时传 null：同样按免费兜底，不阻塞页面
  const fallback = membership.badgeOf(null);
  assert.equal(fallback.level, "free");
  assert.equal(fallback.name, "免费会员");

  // 青铜等级：active 时正常展示徽章
  const bronze = membership.badgeOf({
    level: "bronze",
    expire_at: "2030-01-01T00:00:00.000Z",
    active: true,
  });
  assert.equal(bronze.level, "bronze");
  assert.equal(bronze.icon, "🥉");
  assert.equal(bronze.name, "青铜会员");
});

test("planRows：quota_plans 行 → 权益对比行，0 显示「—」，未知类型忽略", () => {
  const rows = membership.planRows([
    { level: "free", quota_type: "task", per_period: 5, period: "daily" },
    { level: "bronze", quota_type: "task", per_period: 10, period: "daily" },
    { level: "diamond", quota_type: "task", per_period: 50, period: "daily" },
    { level: "free", quota_type: "archive", per_period: 0, period: "monthly" },
    { level: "bronze", quota_type: "archive", per_period: 10, period: "monthly" },
    { level: "diamond", quota_type: "archive", per_period: 50, period: "monthly" },
    { level: "free", quota_type: "goal", per_period: 5, period: "monthly" },
    { level: "diamond", quota_type: "goal", per_period: 250, period: "monthly" },
    { level: "free", quota_type: "mystery", per_period: 9, period: "daily" }, // 未知类型
  ]);
  // 跨 vm realm 的数组原型不同，deepEqual 会误判 → 逐项比（printTestUtils 的坑）
  const names = rows.map((r) => r.name);
  assert.equal(names.length, 3);
  assert.equal(names[0], "新建任务");
  assert.equal(names[1], "新建目标");
  assert.equal(names[2], "成长档案导出"); // 按 PLAN_ORDER 排序
  assert.equal(rows[0].period, "每天");
  assert.equal(rows[0].free, "5");
  assert.equal(rows[0].bronze, "10");
  assert.equal(rows[0].diamond, "50");
  assert.equal(rows[2].free, "—", "per_period=0 显示不开放");
  assert.equal(rows[2].bronze, "10");
  assert.equal(rows[2].diamond, "50");
  // 缺 bronze/diamond 行时对应列显示「—」，不炸
  const only = membership.planRows([
    { level: "free", quota_type: "task", per_period: 5, period: "daily" },
  ]);
  assert.equal(only[0].diamond, "—");
  assert.equal(only[0].bronze, "—");
  assert.equal(membership.planRows(null).length, 0);
  assert.equal(membership.planRows([]).length, 0);
});
