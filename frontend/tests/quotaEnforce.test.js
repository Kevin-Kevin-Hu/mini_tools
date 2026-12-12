// 服务端额度强制的守卫（2026-12-06）：消耗必须发生在服务端写接口事务里，
// 前端只做错误呈现。SQL 静态守卫防回退（比如有人把 consume 挪回客户端编排），
// quotaApi 行为测试锁定「额度不足：」前缀契约与升级引导。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { loadReal, ROOT } from "./printTestUtils.js";

function src(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

// ---------- ① SQL 静态守卫：mp_quota_enforce.sql ----------
test("SQL：save_task_items 对新增行扣 task 额度，修改行跳过，不足即原子回滚", () => {
  const sql = src("../../scripts/mp_quota_enforce.sql");
  const fn = sql.slice(
    sql.indexOf("CREATE OR REPLACE FUNCTION public.save_task_items("),
    sql.indexOf("CREATE OR REPLACE FUNCTION public.goals_quota_enforce()")
  );
  assert.ok(
    fn.includes("quota_consume(v_family, 'task', 1, 'task:' || r.tid"),
    "新增行必须逐条消耗"
  );
  assert.ok(fn.includes("'task:' || r.tid"), "消耗 ref 必须是 task:<tid>（幂等键）");
  assert.ok(fn.includes("CONTINUE WHEN EXISTS"), "已存在的行 = 修改，不消耗");
  assert.ok(fn.includes("额度不足：今日新建任务次数已用完"), "余额不足必须 RAISE（整个保存回滚）");
  assert.ok(
    fn.includes("current_user IN ('anon', 'authenticated')"),
    "migrate 管理通道要放过（迁移/审计直写不受额度约束）"
  );
  assert.ok(fn.includes("family_code_of_child(p_child_id)"), "消耗前要先把孩子映射到家庭额度池");
});

test("SQL：goals BEFORE INSERT 触发器扣 goal 额度", () => {
  const sql = src("../../scripts/mp_quota_enforce.sql");
  const trig = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.goals_quota_enforce()"));
  assert.ok(
    trig.includes("quota_consume(v_family, 'goal', 1, 'goal:' || NEW.id::text"),
    "插目标必须消耗"
  );
  assert.ok(trig.includes("'goal:' || NEW.id::text"), "消耗 ref 必须是 goal:<uuid>");
  assert.ok(trig.includes("额度不足：本月新建目标次数已用完"), "余额不足必须 RAISE（插入回滚）");
  assert.ok(trig.includes("current_user NOT IN ('anon', 'authenticated')"), "管理通道不拦");
  assert.ok(sql.includes("BEFORE INSERT ON public.goals"), "触发器必须挂在 goals 插入上");
  // 消耗下沉后，这份脚本绝不能再引入删除语义（save_task_items 是纯 upsert）
  assert.ok(!sql.includes("DELETE FROM public.task_items"), "不许出现删行");
});

// ---------- ② quotaApi：RPC 封装 + 「额度不足」前缀契约 ----------
function loadQuotaApi(rpcLog, wxLog) {
  const fakeCloud = {
    cloud: {
      database: {
        rpc: async (name, args) => {
          rpcLog.push([name, args]);
          return { data: { ok: true } };
        },
        from: () => {
          throw new Error("quotaApi 不应直查业务表");
        },
      },
    },
  };
  const wxStub = {
    showModal: (o) => {
      wxLog.modals.push(o);
      if (o.success) o.success({ confirm: true });
    },
    navigateTo: (o) => wxLog.navs.push(o.url),
  };
  // quotaApi require("./cloud") 归一化后的 stub 键是 "cloud"（不带 utils/ 前缀）
  return loadReal(path.join(ROOT, "utils/quotaApi.js"), { cloud: fakeCloud }, { wx: wxStub });
}

test("grantMembership：管理员发放走 grant_membership RPC，参数原样透传", async () => {
  const rpcLog = [];
  const wxLog = { modals: [], navs: [] };
  const q = loadQuotaApi(rpcLog, wxLog);
  await q.grantMembership("26FJQS", "diamond", 30, "admin", "admin:x1");
  assert.equal(rpcLog.length, 1);
  assert.equal(rpcLog[0][0], "grant_membership");
  assert.equal(rpcLog[0][1].p_family_code, "26FJQS");
  assert.equal(rpcLog[0][1].p_level, "diamond");
  assert.equal(rpcLog[0][1].p_days, 30);
  assert.equal(rpcLog[0][1].p_kind, "admin");
  assert.equal(rpcLog[0][1].p_ref, "admin:x1");

  await assert.rejects(() => q.grantMembership("", "diamond", 30), /尚未加入家庭/);
});

test("isQuotaError：只认服务端「额度不足：」前缀（RAISE 模板与前端契约同步）", () => {
  const rpcLog = [];
  const wxLog = { modals: [], navs: [] };
  const q = loadQuotaApi(rpcLog, wxLog);
  assert.equal(q.isQuotaError("额度不足：今日新建任务次数已用完（剩余 0）…"), true);
  assert.equal(q.isQuotaError("额度不足"), true);
  assert.equal(q.isQuotaError("今日额度不足：xxx"), false, "前缀必须打头");
  assert.equal(q.isQuotaError("网络断了"), false);
  assert.equal(q.isQuotaError(""), false);
  assert.equal(q.isQuotaError(null), false);
  assert.equal(q.isQuotaError(undefined), false);
});

test("notifyQuotaError：剥前缀弹升级引导，确认跳会员说明页", () => {
  const rpcLog = [];
  const wxLog = { modals: [], navs: [] };
  const q = loadQuotaApi(rpcLog, wxLog);
  q.notifyQuotaError("额度不足：今日新建任务次数已用完（剩余 0），升级青铜/钻石会员可获得更多额度");
  assert.equal(wxLog.modals.length, 1);
  assert.equal(wxLog.modals[0].title, "额度已用完");
  assert.equal(
    wxLog.modals[0].content,
    "今日新建任务次数已用完（剩余 0），升级青铜/钻石会员可获得更多额度",
    "展示内容不带「额度不足：」前缀"
  );
  assert.equal(wxLog.modals[0].confirmText, "查看会员");
  assert.equal(wxLog.navs[0], "/pages/membership/membership");
});
