// 会员说明：当前等级 + 权益对比（读 quota_plans 配置）+ 规则说明（纯展示，无写操作）
const auth = require("../../utils/auth");
const membership = require("../../utils/membership");
const quotaApi = require("../../utils/quotaApi");

Page({
  data: {
    badge: null, // 会员等级徽章 {icon,name,active,sub}
    familyName: "",
    planRows: [], // 权益对比行 [{icon,name,period,free,bronze,diamond}]
    loaded: false,
  },

  onShow() {
    this.load();
  },

  async load() {
    let badge = membership.badgeOf(null);
    let familyName = "";
    let planRows = [];
    try {
      const me = await auth.ensureLogin();
      const fam = me && me.family;
      familyName = fam ? fam.name : "";
      if (fam && fam.code) {
        try {
          badge = membership.badgeOf(await quotaApi.membershipOf(fam.code));
        } catch (_e) {
          // 等级查询失败按免费兜底，权益表照常展示
        }
      }
      try {
        planRows = membership.planRows(await quotaApi.plans());
      } catch (_e) {
        // 配置表读不到就不展示对比表，页面仍可用
      }
    } catch (_e) {
      // 未登录成功：只展示规则说明
    }
    this.setData({ badge, familyName, planRows, loaded: true });
  },
});
