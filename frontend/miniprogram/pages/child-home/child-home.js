// 孩子个人主页：星星 / 礼物 / 勋章统计 + 连续打卡 + 勋章墙。
// 只读展示，所有数据来自 child_users.meta / goals / planDayFlags（轻量标记）。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");
const activeChild = require("../../utils/activeChild");
const medals = require("../../utils/medals");
const home = require("../../utils/childHome");
const guard = require("../../utils/accessGuard");

Page({
  data: {
    loading: true,
    error: "",
    uid: "",
    name: "",
    avatar: "孩",
    streak: 0,
    streakText: "",
    stats: { stars: 0, gifts: 0, badges: 0, wishes: 0, redeemed: 0 },
    wall: [],
    today: "",
  },

  onLoad(q) {
    this.setData({ today: logic.todayStr() });
    // 显式带 uid 的入口（「我的」孩子列表）= 切换全局当前孩子；
    // 不带参数的入口（child-chip 点击）读全局即可
    if (q && q.uid) {
      const uid = guard.assertChildId(decodeURIComponent(q.uid));
      activeChild.set(uid);
    }
    this._offChild = activeChild.subscribe((uid) => this.onChildChanged(uid));
  },

  onUnload() {
    if (this._offChild) {
      this._offChild();
      this._offChild = null;
    }
  },

  onShow() {
    this.load();
  },

  // 全局广播：别处切了孩子就重载（自己入口 set 的广播在 data.uid 更新后
  // 触发时会被 uid 相同拦下，不双重加载）
  onChildChanged(uid) {
    if (!uid || uid === this.data.uid) return;
    this.load();
  },

  async load() {
    try {
      const users = await api.dp.users();
      if (!users || !users.length) {
        this.setData({ loading: false, error: "还没有孩子账户" });
        return;
      }
      // 全局当前孩子（失效自动回退第一个），展示与全局保持一致
      const uid = activeChild.pick(users);
      const u = users.filter((x) => x.id === uid)[0] || users[0];
      // meta / goals / 最近 30 天打卡标记并行拉，首屏一次往返
      const dates = [];
      for (let i = -29; i <= 0; i++) dates.push(logic.addDays(this.data.today, i));
      const [meta, goals, flags] = await Promise.all([
        api.dp.getChildMeta(uid),
        api.dp.goals(uid),
        api.dp.planDayFlags(uid, dates),
      ]);
      const streak = home.streak(flags, this.data.today);
      this.setData({
        loading: false,
        error: "",
        uid,
        name: u.name || "",
        avatar: home.avatarOf(meta, u.name),
        streak,
        streakText: streak > 0 ? `🔥 连续打卡 ${streak} 天` : "今天开始，攒一个连续打卡吧",
        stats: home.stats(meta),
        wall: medals.buildWall(meta, goals),
      });
    } catch (e) {
      this.setData({ loading: false, error: e.message });
    }
  },

  gotoGoals() {
    wx.navigateTo({ url: "/pages/goals/goals" });
  },
  gotoGifts() {
    wx.navigateTo({ url: `/pages/gifts/gifts?childUserId=${this.data.uid}` });
  },
  gotoWishlist() {
    wx.navigateTo({ url: `/pages/wishlist/wishlist?childUserId=${this.data.uid}` });
  },
});
