// 孩子个人主页：星星 / 礼物 / 勋章统计 + 连续打卡 + 勋章墙。
// 只读展示，所有数据来自 child_users.meta / goals / planDayFlags（轻量标记）。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");
const medals = require("../../utils/medals");
const home = require("../../utils/childHome");

Page({
  data: {
    loading: true,
    error: "",
    uid: "",
    name: "",
    avatar: "孩",
    streak: 0,
    stats: { stars: 0, gifts: 0, badges: 0, wishes: 0, redeemed: 0 },
    wall: [],
    today: "",
  },

  onLoad(q) {
    this.setData({ today: logic.todayStr() });
    this._uid = (q && q.uid) || "";
  },

  onShow() {
    this.load();
  },

  async load() {
    try {
      const users = await api.dp.users();
      if (!users || !users.length) {
        this.setData({ loading: false, error: "还没有孩子账户" });
        return;
      }
      const last = wx.getStorageSync("dp_last_child");
      const u =
        (this._uid && users.filter((x) => x.id === this._uid)[0]) ||
        users.filter((x) => x.id === last)[0] ||
        users[0];
      const uid = u.id;
      wx.setStorageSync("dp_last_child", uid);
      // meta / goals / 最近 30 天打卡标记并行拉，首屏一次往返
      const dates = [];
      for (let i = -29; i <= 0; i++) dates.push(logic.addDays(this.data.today, i));
      const [meta, goals, flags] = await Promise.all([
        api.dp.getChildMeta(uid),
        api.dp.goals(uid),
        api.dp.planDayFlags(uid, dates),
      ]);
      this.setData({
        loading: false,
        error: "",
        uid,
        name: u.name || "",
        avatar: home.avatarOf(meta, u.name),
        streak: home.streak(flags, this.data.today),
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
