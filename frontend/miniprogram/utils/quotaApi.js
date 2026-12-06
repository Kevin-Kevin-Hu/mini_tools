// 会员 / 额度的 RPC 封装（服务端函数见 scripts/mp_membership_quota.sql 与 mp_quota_enforce.sql）。
// 会员与额度都是家庭维度：family_code 必传，不允许无家庭用户。
//
// ⚠️ 额度消耗已在服务端写接口内强制（2026-12-06 用户拍板「消耗在服务端做」）：
//   · save_task_items 逐「新增行」扣 task 额度（不足 → 整个保存原子回滚）
//   · goals BEFORE INSERT 触发器扣 goal 额度（不足 → 插入回滚）
// 前端不调 quota_consume，只做三件事：
//   · 展示：membership_of / quota_plans
//   · 呈现：服务端错误带「额度不足：」前缀 → isQuotaError + notifyQuotaError
//     弹「查看会员」引导（不要用通用「保存失败」toast 盖掉它）
//   · 管理：家庭 owner 发放会员 grant_membership（服务端校验 owner，会员表前端不可直写）
const { cloud } = require("./cloud");

function fail(error) {
  if (!error) return null;
  return new Error(error.message || (error.code ? String(error.code) : "请求失败"));
}

// RPC 统一解包：数据库函数返回 jsonb，SDK 返回 { data, error }（与 api.js 同约定）。
async function call(name, args) {
  const res = await cloud.database.rpc(name, args);
  if (res && res.error) throw fail(res.error);
  return res ? res.data : null;
}

// 会员状态：{ level, expire_at, active }；未开通/到期 → level 'free'、active false
async function membershipOf(familyCode) {
  if (!familyCode) throw new Error("尚未加入家庭");
  return call("membership_of", { p_family_code: familyCode });
}

// 权益配置（quota_plans 对前端只读，RLS 全员可读）——会员说明页的对比表数据源
async function plans() {
  const res = await cloud.database.from("quota_plans").select("*");
  if (res && res.error) throw fail(res.error);
  return (res && res.data) || [];
}

// 家庭 owner 手动发放会员（购买/管理员/试用/补偿共用同一服务端入口）。
// ref 是幂等键：同 ref 重放直接返回当前状态，不重复顺延。
async function grantMembership(familyCode, level, days, kind, ref) {
  if (!familyCode) throw new Error("尚未加入家庭");
  return call("grant_membership", {
    p_family_code: familyCode,
    p_level: level,
    p_days: days,
    p_kind: kind || "admin",
    p_ref: ref || "",
  });
}

// 服务端额度不足的异常消息统一带这个前缀（mp_quota_enforce.sql 的 RAISE 模板），
// 前端靠它把「保存失败」升级成「引导开通会员」的弹窗。模板改了要同步改这里。
const QUOTA_ERROR_PREFIX = "额度不足";

function isQuotaError(message) {
  return typeof message === "string" && message.indexOf(QUOTA_ERROR_PREFIX) === 0;
}

// 额度不足的统一呈现：弹窗 + 可选跳会员说明页。msg 会剥掉「额度不足：」前缀。
function notifyQuotaError(message) {
  const detail = isQuotaError(message)
    ? message.slice(QUOTA_ERROR_PREFIX.length).replace(/^[：:\s]+/, "")
    : String(message || "额度已用完");
  wx.showModal({
    title: "额度已用完",
    content: detail,
    confirmText: "查看会员",
    cancelText: "知道了",
    success: (r) => {
      if (r.confirm) wx.navigateTo({ url: "/pages/membership/membership" });
    },
  });
}

module.exports = { membershipOf, plans, grantMembership, isQuotaError, notifyQuotaError };
