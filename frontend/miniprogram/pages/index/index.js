// 入口/工具页：登录门槛 —— 未登录静默登录，未加入家庭引导去「我的」
const auth = require("../../utils/auth");
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");

Page({
  data: {
    me: null,
    ready: false,
  },

  onShow() {
    this.gate();
  },

  async gate() {
    try {
      const me = await auth.ensureLogin();
      this.setData({ me, ready: true });
      if (!me.family) {
        wx.showToast({ title: "请先加入家庭", icon: "none" });
        wx.switchTab({ url: "/pages/mine/mine" });
      }
    } catch (e) {
      wx.showToast({ title: e.message || "登录失败", icon: "none" });
    }
  },

  // 每日计划：直接进「当日任务页」——上次用的孩子（没有则第一个）+ 今天的计划，
  // 今天还没计划就先建一份空的再进编辑页；没有孩子/出错兜底回选择页。
  async goDailyPlan() {
    let user = null;
    try {
      const me = await auth.ensureLogin();
      if (!me.family) {
        wx.showToast({ title: "请先加入家庭", icon: "none" });
        return wx.switchTab({ url: "/pages/mine/mine" });
      }
      const users = await api.dp.users();
      if (!users || !users.length) return wx.navigateTo({ url: "/pages/dp-select/dp-select" });
      const lastId = wx.getStorageSync("dp_last_child");
      user = users.filter((u) => u.id === lastId)[0] || users[0];
      const today = logic.todayStr();
      const plans = await api.dp.plans(user.id);
      let planId = (plans || []).filter((p) => p.plan_date === today)[0];
      if (!planId) {
        const r = await api.dp.createPlan(user.id, today, "07:00");
        planId = { id: r.id };
      }
      wx.setStorageSync("dp_last_child", user.id);
      wx.navigateTo({
        url: `/pages/dp-editor/dp-editor?planId=${planId.id}&user=${encodeURIComponent(user.name || "")}`,
      });
    } catch (_e) {
      // 登录/网络等问题：走老路径进选择页，让用户手动选
      wx.navigateTo({ url: "/pages/dp-select/dp-select" });
    }
  },
  goEqualSub() {
    wx.navigateTo({ url: "/pages/es-home/es-home" });
  },
  goCalc() {
    wx.navigateTo({ url: "/pages/calc-practice/calc-practice" });
  },
});
