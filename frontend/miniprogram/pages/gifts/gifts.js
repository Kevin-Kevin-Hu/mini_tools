// 礼物商店：双列礼物卡可「兑换」、可点「想要」进心愿单；家长可「＋礼物」自定义。
// 礼物清单是家庭共享的 family_gifts（api.dp.familyGifts），不再写 child_users.meta.gifts。
// 心愿 wishes / 兑换 redeemed 仍归孩子，写 meta 走 patch_child_meta（禁止改 stars）；
// 星星余额由 star_ledger 账本函数独占写，见 utils/starLedger.js。
const api = require("../../utils/api");
const auth = require("../../utils/auth");
const activeChild = require("../../utils/activeChild");
const catalog = require("../../utils/gifts");
const wl = require("../../utils/wishlist");
const ledger = require("../../utils/starLedger");
const guard = require("../../utils/accessGuard");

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
    gifts: [], // 全部来自 family_gifts，每项带 wanted 标记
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

  // 从心愿单返回时同步星星、想要数、已得到数
  onShow() {
    this.load();
  },

  async load() {
    try {
      const me = await auth.ensureLogin();
      // 未加入家庭的账号用 owner_id 当 family_code（个人家庭），行为与以前一致
      const familyCode = (me.family && me.family.code) || me.user.id;
      this._familyCode = familyCode;
      // 全局当前孩子（失效自动回退第一个），头部 child-chip 与数据保持一致
      const users = (await api.dp.users()) || [];
      const uid = users.length ? activeChild.pick(users) : this.data.childUserId;
      const u = users.filter((x) => x.id === uid)[0];
      this.setData({ childUserId: uid, childName: u ? u.name || "" : "" });
      const [meta, rows] = await Promise.all([
        api.dp.getChildMeta(this.data.childUserId),
        api.dp.familyGifts.list(familyCode),
      ]);
      this._meta = meta || {};
      let gifts = rows;
      // 空列表有两种可能：新家庭还没种子，或家长主动删光了。
      // 用 meta.familyGiftsSeeded 区分——空但已初始化就保持空，不补默认礼物。
      if (!gifts.length && this._meta.familyGiftsSeeded !== familyCode) {
        gifts = catalog.initialGifts();
        try {
          await api.dp.familyGifts.seed(familyCode, gifts);
          await api.dp.patchChildMeta(this.data.childUserId, {
            familyGiftsSeeded: familyCode,
          });
        } catch (_e) {
          // 写入失败不挡页面：本次先用种子展示，下次进入会重试落库
        }
      }
      this._gifts = gifts;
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

  // 列表完全由 family_gifts 驱动；wanted 用于「想要 / 已想要」
  buildList() {
    this.setData({ gifts: catalog.buildGiftList(this._gifts, this._meta.wishes) });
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

  // 点「想要」：没加过就原子追加进 meta.wishes，然后进心愿单；加过就直接去看
  async onWant(e) {
    const i = Number(e.currentTarget.dataset.i);
    const g = this.data.gifts[i];
    if (!g) return;
    const name = String(g.name || "").trim();
    const wishes = (this._meta.wishes || []).slice();
    if (!wishes.some((w) => String((w && w.name) || "").trim() === name)) {
      const wish = {
        id: "wish-" + Date.now(),
        giftId: g.id,
        name,
        cost: g.cost,
        icon: g.icon,
        date: wl.todayStr(),
      };
      try {
        // 原子追加：服务端按 name 幂等去重并 append。
        // 以前是整份数组 patch，双端同时点会互相覆盖。
        const list = await api.dp.mutateMetaArray(
          this.data.childUserId,
          "wishes",
          "add",
          wish,
          { name }
        );
        this._meta.wishes = list || [];
        this.setData({ wishCount: (this._meta.wishes || []).length });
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
    // 数据库函数内重读最新余额验 >= cost，扣星 + 写兑换记录 + 记流水同一事务；
    // event_id 幂等，连点/重试不会重复扣。
    // 兑换记录只传「本次这一条」，服务端 append 进 meta.redeemed —— 整份数组
    // 传上来会被后写的一端把先写的记录冲掉（并发覆盖）。
    const eventId = ledger.redeemIdOf(
      g.id,
      `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    );
    const record = {
      giftId: g.id,
      name: g.name,
      cost: g.cost,
      icon: g.icon || wl.FALLBACK_ICON,
      at: wl.nowStamp(),
    };
    this._redeeming = true;
    try {
      const r = ledger.resultOf(
        await api.dp.redeemGift({
          eventId,
          childId: this.data.childUserId,
          cost: g.cost,
          record,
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
      // 兑换记录以服务端返回的为准，本地不再自己拼一份
      if (r.redeemed) this._meta.redeemed = r.redeemed;
      this.setData({ stars: r.balance, gotCount: (this._meta.redeemed || []).length });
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
    const oldList = this._gifts || [];
    this._gifts = catalog.deleteGift(oldList, id);
    try {
      await api.dp.familyGifts.remove(this._familyCode, id);
      this.buildList();
      wx.showToast({ title: "已删除", icon: "success" });
    } catch (_e) {
      this._gifts = oldList; // 落库失败就回滚本地快照，避免与云端不一致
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
    const oldList = this._gifts || [];
    const ord = editing ? item.ord : oldList.length;
    this._gifts = editing
      ? catalog.updateGift(oldList, this._formEditId, item)
      : catalog.addGift(oldList, Object.assign({}, item, { ord }));
    try {
      if (editing) {
        await api.dp.familyGifts.update(this._familyCode, this._formEditId, item);
      } else {
        await api.dp.familyGifts.add(
          this._familyCode,
          Object.assign({}, item, { ord })
        );
      }
      this.setData({ formOpen: false, formEmojiOpen: false });
      this.buildList();
      wx.showToast({ title: editing ? "已保存修改" : "已添加礼物", icon: "success" });
    } catch (_e) {
      this._gifts = oldList;
      wx.showToast({ title: editing ? "保存失败" : "添加失败", icon: "none" });
    }
  },

  noop() {},
});
