// 我的心愿单：想要的礼物 + 已兑换的礼物合并展示（按日期+礼物去重，已得到优先）。
// 数据来源仍是 child_users.meta 的 wishes / redeemed，合并逻辑在 utils/wishlist.js。
const api = require("../../utils/api");
const activeChild = require("../../utils/activeChild");
const wl = require("../../utils/wishlist");
const guard = require("../../utils/accessGuard");

Page({
  data: {
    loading: true,
    error: "",
    childUserId: "",
    childName: "",
    filter: "all",
    want: 0,
    got: 0,
    total: 0,
    spent: 0,
    groups: [],
    empty: false,
  },

  onLoad(query) {
    // 显式带 childUserId 的入口 = 切换全局当前孩子；没带就读全局
    if (query && query.childUserId) {
      activeChild.set(guard.assertChildId(decodeURIComponent(query.childUserId)));
    }
    // 别处切了孩子就重载（自己入口 set 先于订阅，不会广播到自己）
    this._offChild = activeChild.subscribe(() => this.load());
  },

  onUnload() {
    if (this._offChild) {
      this._offChild();
      this._offChild = null;
    }
  },

  // 从礼物商店加完「想要」返回、或兑换后返回，都重新拉一次 meta
  onShow() {
    this.load();
  },

  async load() {
    try {
      // 全局当前孩子（失效自动回退第一个）；childName 只用于顶部文案
      const users = (await api.dp.users()) || [];
      const uid = users.length ? activeChild.pick(users) : this.data.childUserId;
      const u = users.filter((x) => x.id === uid)[0];
      this.setData({ childUserId: uid, childName: u ? u.name || "" : "" });
      const meta = await api.dp.getChildMeta(this.data.childUserId);
      this._meta = meta || {};
      this._items = wl.mergeWishlist(this._meta.wishes, this._meta.redeemed);
      this.render();
      this.setData({ loading: false, error: "" });
    } catch (e) {
      this.setData({ loading: false, error: e.message });
    }
  },

  render(filter) {
    const f = filter || this.data.filter;
    const s = wl.summary(this._items || []);
    const list = wl.filterItems(this._items || [], f);
    const groups = wl.groupByDate(list, wl.todayStr());
    this.setData(Object.assign({}, s, { groups, empty: list.length === 0 }));
  },

  onFilter(e) {
    const f = e.currentTarget.dataset.f;
    this.setData({ filter: f });
    this.render(f);
  },

  // 移除一条「想要」（已兑换的记录不能删，是历史）
  async onRemoveWant(e) {
    const key = e.currentTarget.dataset.key;
    const it = (this._items || []).filter((x) => x.key === key)[0];
    if (!it || it.got) return;
    // 所有删除操作都要二次确认
    const ok = await new Promise((r) =>
      wx.showModal({
        title: "移出心愿单",
        content: `从心愿单移除「${it.name}」？`,
        success: (x) => r(!!x.confirm),
      })
    );
    if (!ok) return;
    // 原子剔除：服务端按「名字 + 日期」定位并删这一条。
    // 以前是整份数组 patch，双端同时操作会互相覆盖。
    const match = it.date ? { name: it.name, date: it.date } : { name: it.name };
    try {
      const list = await api.dp.mutateMetaArray(
        this.data.childUserId,
        "wishes",
        "remove",
        {},
        match
      );
      this._meta.wishes = list || [];
      wx.showToast({ title: "已移出心愿单", icon: "none" });
      this.load();
    } catch (_e) {
      wx.showToast({ title: "操作失败", icon: "none" });
    }
  },

  goShop() {
    const q =
      "?childUserId=" +
      encodeURIComponent(this.data.childUserId) +
      "&childName=" +
      encodeURIComponent(this.data.childName);
    // 从礼物商店进来就直接返回；从别处进来则切到商店
    wx.navigateBack({
      fail: () => wx.redirectTo({ url: "/pages/gifts/gifts" + q }),
    });
  },

  noop() {},
});
