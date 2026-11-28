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
      // onShow 的 gate() 已经跑过 ensureLogin，登录态直接复用；
      // 之前这里再跑一遍是纯串行的 3 次往返浪费。仅当 gate 还没回来时才兜底。
      const me = this.data.me || (await auth.ensureLogin());
      if (!me.family) {
        wx.showToast({ title: "请先加入家庭", icon: "none" });
        return wx.switchTab({ url: "/pages/mine/mine" });
      }
      const users = await api.dp.users();
      // 没孩子时引导去「我的」→「孩子账户」建一个（那里已不再能建）
      if (!users || !users.length) {
        wx.showToast({ title: "先去「我的」建一个孩子", icon: "none" });
        return wx.switchTab({ url: "/pages/mine/mine" });
      }
      const lastId = wx.getStorageSync("dp_last_child");
      user = users.filter((u) => u.id === lastId)[0] || users[0];
      const today = logic.todayStr();
      // 只查今天有没有计划、拿到 id。原来用 plans() 会把该孩子所有计划的
      // 任务正文（title/data/events）整包拉回来，只为找一条今天的，纯浪费一次往返。
      let plan = await api.dp.planIdByDate(user.id, today);
      if (!plan) {
        const r = await api.dp.createPlan(user.id, today, "07:00");
        plan = { id: r.id };
      }
      wx.setStorageSync("dp_last_child", user.id);
      wx.navigateTo({
        url: `/pages/dp-editor/dp-editor?planId=${plan.id}&user=${encodeURIComponent(user.name || "")}`,
      });
    } catch (_e) {
      // 登录/网络等问题：走老路径进选择页，让用户手动选
      wx.navigateTo({ url: "/pages/dp-select/dp-select" });
    }
  },
  goGoals() {
    wx.navigateTo({ url: "/pages/goals/goals" });
  },
  goEqualSub() {
    wx.navigateTo({ url: "/pages/es-home/es-home" });
  },
  goCalc() {
    wx.navigateTo({ url: "/pages/calc-practice/calc-practice" });
  },
});
