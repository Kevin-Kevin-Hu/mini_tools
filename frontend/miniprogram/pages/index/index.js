// 入口/工具页：登录门槛 —— 未登录静默登录，未加入家庭引导去「我的」
const auth = require("../../utils/auth");
const api = require("../../utils/api");
const activeChild = require("../../utils/activeChild");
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
      // 全局当前孩子（别处切过就用那个；失效自动回退第一个）
      const uid = activeChild.pick(users);
      user = users.filter((u) => u.id === uid)[0] || users[0];
      const today = logic.todayStr();
      // planId 就是日期串，空日期无需建计划（task_items 直挂日期，没任务就是空页）。
      activeChild.set(user.id);
      wx.navigateTo({
        url: `/pages/dp-editor/dp-editor?planId=${today}&uid=${user.id}&user=${encodeURIComponent(
          user.name || ""
        )}`,
      });
    } catch (_e) {
      // 登录/网络等问题：选择页已移除，直接提示重试（用户可再点入口）
      wx.showToast({ title: "加载失败，请重试", icon: "none" });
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
