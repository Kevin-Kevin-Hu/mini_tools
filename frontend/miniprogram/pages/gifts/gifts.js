// 礼物商店：双列礼物卡可「兑换」、可点「想要」进心愿单；家长可「＋礼物」自定义。
// 礼物列表存在 child_users.meta.gifts：每个孩子第一次进来时用默认礼物种子写一次，
// 之后全是数据，任何一条都能真删。meta 写入一律走 patch_child_meta（顶层合并，
// 禁止改 stars）；星星余额由 star_ledger 账本函数独占写，见 utils/gifts.js。
const api = require("../../utils/api");
const catalog = require("../../utils/gifts");
const wl = require("../../utils/wishlist");
const ledger = require("../../utils/starLedger");

// 自定义礼物时的 emoji 图标候选
const GIFT_EMOJIS = [
  "🎁",
  "🍦",
  "🧸",
  "🚲",
  "🎬",
  "🪁",
  "🎸",
  "🏀",
  "🎨",
  "🍭",
  "🛴",
  "🧩",
  "🏆",
  "🎡",
  "🍩",
  "⚽",
  "🪄",
  "🛼",
  "🚂",
  "🎮",
  "🌟",
];
const DEFAULT_COST = 20;

Page({
  data: {
    loading: true,
    error: "",
    childUserId: "",
    childName: "",
    stars: 0,
    gifts: [], // 全部来自 meta.gifts，每项带 wanted 标记
    wishCount: 0,
    gotCount: 0,
    giftEmojis: GIFT_EMOJIS,
    // 添加/编辑礼物的自绘表单：图标 + 名称 + 星星数一次填完
    formOpen: false,
    formEditing: false, // true=编辑已有礼物，false=新增
    formIcon: "🎁",
    formName: "",
    formCost: String(DEFAULT_COST),
    formEmojiOpen: false,
  },

  onLoad(query) {
    this.setData({
      childUserId: query.childUserId || "",
      childName: decodeURIComponent(query.childName || ""),
    });
  },

  // 从心愿单返回时同步星星、想要数、已得到数
  onShow() {
    if (this.data.childUserId) this.load();
  },

  async load() {
    try {
      let meta = (await api.dp.getChildMeta(this.data.childUserId)) || {};
      // 老数据首次进礼物页：把默认礼物 + 旧 customGifts 一次性写进 meta.gifts。
      // 这一步只是往已有的 meta jsonb 里写数据，不建表、不改数据库结构。
      if (!catalog.hasGiftList(meta)) {
        meta = catalog.seedGifts(meta);
        try {
          await api.dp.patchChildMeta(this.data.childUserId, { gifts: meta.gifts });
        } catch (_e) {
          // 写入失败不挡页面：本次先用种子展示，下次进入会重试落库
        }
      }
      this._meta = meta;
      this.setData({
        stars: Number(this._meta.stars) || 0,
        wishCount: (this._meta.wishes || []).length,
        gotCount: (this._meta.redeemed || []).length,
        loading: false,
        error: "",
      });
      this.buildList();
    } catch (e) {
      this.setData({ loading: false, error: e.message });
    }
  },

  // 列表完全由 meta.gifts 驱动；wanted 用于「想要 / 已想要」
  buildList() {
    this.setData({ gifts: catalog.buildGiftList(this._meta) });
  },

  wishlistUrl() {
    return (
      "/pages/wishlist/wishlist?childUserId=" +
      encodeURIComponent(this.data.childUserId) +
      "&childName=" +
      encodeURIComponent(this.data.childName)
    );
  },

  openWishlist() {
    wx.navigateTo({ url: this.wishlistUrl() });
  },

  // 点「想要」：没加过就写进 meta.wishes，然后进心愿单；加过就直接去看
  async onWant(e) {
    const i = Number(e.currentTarget.dataset.i);
    const g = this.data.gifts[i];
    if (!g) return;
    const name = String(g.name || "").trim();
    const wishes = (this._meta.wishes || []).slice();
    if (!wishes.some((w) => String((w && w.name) || "").trim() === name)) {
      wishes.push({
        id: "wish-" + Date.now(),
        giftId: g.id,
        name,
        cost: g.cost,
        icon: g.icon,
        date: wl.todayStr(),
      });
      this._meta.wishes = wishes;
      try {
        await api.dp.patchChildMeta(this.data.childUserId, { wishes });
        this.setData({ wishCount: wishes.length });
        this.buildList();
      } catch (_e) {
        return wx.showToast({ title: "添加失败", icon: "none" });
      }
    }
    this.openWishlist();
  },

  async onRedeem(e) {
    const i = Number(e.currentTarget.dataset.i);
    const g = this.data.gifts[i];
    if (!g || this._redeeming) return;
    if (this.data.stars < g.cost) {
      return wx.showToast({ title: "星星不够啦", icon: "none" });
    }
    const ok = await new Promise((r) =>
      wx.showModal({
        title: "确认兑换",
        content: `用 ${g.cost} 颗星兑换「${g.name}」？`,
        success: (x) => r(!!x.confirm),
      })
    );
    if (!ok) return;
    const redeemed = (this._meta.redeemed || []).slice();
    redeemed.push({
      giftId: g.id,
      name: g.name,
      cost: g.cost,
      icon: g.icon || wl.FALLBACK_ICON,
      at: wl.nowStamp(),
    });
    // 数据库函数内重读最新余额验 >= cost，扣星 + 写兑换记录 + 记流水同一事务；
    // event_id 幂等，连点/重试不会重复扣。
    const eventId = ledger.redeemIdOf(
      g.id,
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    );
    this._redeeming = true;
    try {
      const r = ledger.resultOf(
        await api.dp.redeemGift({
          eventId,
          childId: this.data.childUserId,
          cost: g.cost,
          redeemed,
          ref: { giftId: g.id, name: g.name },
        })
      );
      if (!r.applied) {
        wx.showToast({
          title: r.reason === "insufficient" ? "星星不够啦" : "已兑换过",
          icon: "none",
        });
        this.load();
        return;
      }
      this._meta.redeemed = redeemed;
      this.setData({ stars: r.balance, gotCount: redeemed.length });
      wx.showToast({ title: `已得到 ${g.name}`, icon: "success" });
    } catch (_e) {
      wx.showToast({ title: "兑换失败，请重试", icon: "none" });
    } finally {
      this._redeeming = false;
    }
  },

  // 所有礼物都是数据，一律真删；心愿 / 兑换记录是历史，保留
  async removeGift(e) {
    const id = e.currentTarget.dataset.id;
    const g = (this.data.gifts || []).filter((x) => x.id === id)[0];
    if (!g) return;
    const ok = await new Promise((r) =>
      wx.showModal({
        title: "删除礼物",
        content: `删除「${g.name}」？\n心愿单和兑换记录会保留`,
        success: (x) => r(!!x.confirm),
      })
    );
    if (!ok) return;
    const oldMeta = this._meta || {};
    const meta = catalog.deleteGift(oldMeta, id);
    this._meta = meta;
    try {
      await api.dp.patchChildMeta(this.data.childUserId, { gifts: meta.gifts });
      this.buildList();
      wx.showToast({ title: "已删除", icon: "success" });
    } catch (_e) {
      this._meta = oldMeta; // 落库失败就回滚本地快照，避免与云端不一致
      wx.showToast({ title: "删除失败", icon: "none" });
    }
  },

  // —— 添加 / 编辑礼物：同一自绘弹窗，新增走 addGift，编辑走 updateGift ——
  openForm() {
    this._formEditId = "";
    this._nameDraft = "";
    this._costDraft = String(DEFAULT_COST);
    this.setData({
      formOpen: true,
      formEditing: false,
      formIcon: "🎁",
      formName: "",
      formCost: String(DEFAULT_COST),
      formEmojiOpen: false,
    });
  },
  addGift() {
    this.openForm();
  },
  // 编辑入口：预填已有礼物，id 存私有字段（不进 data，也不允许改）
  editGift(e) {
    const id = e.currentTarget.dataset.id;
    const g = (this.data.gifts || []).filter((x) => x.id === id)[0];
    if (!g) return;
    this._formEditId = id;
    this._nameDraft = String(g.name || "");
    this._costDraft = String(g.cost);
    this.setData({
      formOpen: true,
      formEditing: true,
      formIcon: g.icon || "🎁",
      formName: String(g.name || ""),
      formCost: String(g.cost),
      formEmojiOpen: false,
    });
  },
  // 输入时只存草稿不 setData，避免每次重渲染打断中文输入法组字
  onFormName(e) {
    this._nameDraft = e.detail.value;
  },
  onFormCost(e) {
    this._costDraft = e.detail.value;
  },
  onFormIconTap() {
    this.setData({ formEmojiOpen: !this.data.formEmojiOpen });
  },
  onFormEmoji(e) {
    const icon = e.currentTarget.dataset.e;
    if (icon) this.setData({ formIcon: icon, formEmojiOpen: false });
  },
  closeForm() {
    this.setData({ formOpen: false, formEmojiOpen: false });
  },
  async confirmForm() {
    const name = (this._nameDraft || "").trim();
    if (!name) return wx.showToast({ title: "先填个名字吧", icon: "none" });
    const raw = Number(this._costDraft);
    const cost = raw > 0 ? Math.floor(raw) : DEFAULT_COST;
    const editing = !!this._formEditId;
    const item = {
      id: editing ? this._formEditId : "gift-" + Date.now(),
      name,
      cost,
      icon: this.data.formIcon,
    };
    const oldMeta = this._meta || {};
    const meta = editing
      ? catalog.updateGift(oldMeta, this._formEditId, item)
      : catalog.addGift(oldMeta, item);
    this._meta = meta;
    try {
      await api.dp.patchChildMeta(this.data.childUserId, { gifts: meta.gifts });
      this.setData({ formOpen: false, formEmojiOpen: false });
      this.buildList();
      wx.showToast({ title: editing ? "已保存修改" : "已添加礼物", icon: "success" });
    } catch (_e) {
      this._meta = oldMeta;
      wx.showToast({ title: editing ? "保存失败" : "添加失败", icon: "none" });
    }
  },

  noop() {},
});
