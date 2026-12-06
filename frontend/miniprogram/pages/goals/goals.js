// 目标列表页：一级目标 + 展开一层子目标。
// 进度全部由 utils/goalTree.js 现算（不落库），页面只负责取数与渲染。
const api = require("../../utils/api");
const auth = require("../../utils/auth");
const activeChild = require("../../utils/activeChild");
const logic = require("../../utils/dailyPlanLogic");
const tree = require("../../utils/goalTree");
const goalCount = require("../../utils/goalCount");
const medals = require("../../utils/medals");
const quotaApi = require("../../utils/quotaApi");
const goMedal = require("./goMedal");

// 新目标默认图标：按序轮换，避免全是同一个 🎯
const ICONS = ["🎯", "📚", "🔢", "🏃", "🎹", "🎨", "🌱", "🏆"];

// 图标候选：任务图标同一套 AVATARS；自定义图标不在预置列表里时补一个选中项
function iconOptionsWith(ic) {
  const opts = logic.avatarOptions(ic);
  if (!opts.some((o) => o.ic === ic)) opts.unshift({ ic, on: true });
  return opts;
}

Page({
  data: {
    loading: true,
    error: "",
    users: [],
    curUserId: "",
    curUserName: "",
    today: "",
    roots: [],
    // 进行中 / 已完成分开：一堆 100% 的目标混在列表里会稀释注意力
    activeRoots: [],
    doneRoots: [],
    doneCount: 0,
    showDone: false,
    overall: 0,
    count: 0,
    // 一级目标超过 5 个时的软提示（OKR 实践：目标一多就没有重点了）
    tooMany: false,
    showNew: false,
    newTitle: "",
    newDate: "",
    newCount: 0,
    // 图标候选与任务图标同一套（dailyPlanLogic.AVATARS），默认按序轮换占位
    newIcon: "",
    newIconOptions: [],
    countOptions: goalCount.options(0),
    // 新建目标时可绑定的勋章（预设 + 自定义，来自 meta.medals）
    medalList: [],
    medalId: "",
    hasUser: true,
  },

  onLoad() {
    this._folded = {};
    this._saving = false;
    // 全局当前孩子：child-chip 切换后广播到这里，就地重载目标列表
    this._offChild = activeChild.subscribe((uid) => this.onChildChanged(uid));
    this.setData({ today: logic.todayStr(), newDate: logic.todayStr() });
  },

  onUnload() {
    if (this._offChild) {
      this._offChild();
      this._offChild = null;
    }
  },

  // 从详情页返回要刷新（那边改了标题 / 权重 / 任务）
  onShow() {
    this.bootstrap();
  },

  async bootstrap() {
    try {
      const me = await auth.ensureLogin();
      if (!me.family) {
        wx.showToast({ title: "请先加入家庭", icon: "none" });
        return wx.switchTab({ url: "/pages/mine/mine" });
      }
      const users = await api.dp.users();
      if (!users.length) {
        this.setData({ loading: false, users: [], hasUser: false });
        return;
      }
      // 全局当前孩子（失效自动回退第一个），与任务页 / 礼物页保持同一个
      const uid = activeChild.pick(users);
      const u = users.filter((x) => x.id === uid)[0];
      this.setData({ users, curUserId: uid, curUserName: u ? u.name : "", hasUser: true });
      await Promise.all([this.load(uid), goMedal.prepare(this)]);
    } catch (e) {
      this.setData({ loading: false, error: e.message });
    }
  },

  async load(uid) {
    const [goals, tasks] = await Promise.all([api.dp.goals(uid), api.dp.goalTasks(uid)]);
    const roots = tree.buildTree(goals, tasks, this.data.today);
    roots.forEach((r) => {
      r.open = !this._folded[r.id];
      // 卡片上直接显示绑定的勋章名（goals.data.medal 的快照），没绑就不显示
      r.medal = medals.bindMedal(r.data && r.data.medal);
    });
    const parts = tree.partitionDone(roots);
    this.setData({
      roots,
      activeRoots: parts.active,
      doneRoots: parts.done,
      doneCount: parts.done.length,
      // 总体进度只看进行中的目标：已完成的目标已经 100%，算进去会掩盖真实进展
      overall: tree.overallPct(parts.active.length ? parts.active : roots),
      count: roots.length,
      tooMany: parts.active.length > 5,
      loading: false,
      error: "",
    });
  },

  // child-chip 的切换事件：只写全局，重载由广播回调统一处理
  onChildSwitch(e) {
    if (e && e.detail && e.detail.uid) activeChild.set(e.detail.uid);
  },

  // 全局广播回调：切到新孩子就重载目标列表（自己 set 的广播会因 uid
  // 相同在这里被拦下，不会双重加载）
  async onChildChanged(uid) {
    if (!uid || uid === this.data.curUserId) return;
    const u = (this.data.users || []).filter((x) => x.id === uid)[0];
    this.setData({ curUserId: uid, curUserName: u ? u.name : "", loading: true, roots: [] });
    try {
      await this.load(uid);
    } catch (err) {
      this.setData({ loading: false, error: err.message });
    }
  },

  toggleFold(e) {
    const id = e.currentTarget.dataset.id;
    this._folded[id] = !this._folded[id];
    const patch = {};
    ["roots", "activeRoots", "doneRoots"].forEach((k) => {
      patch[k] = (this.data[k] || []).map((r) =>
        r.id === id ? Object.assign({}, r, { open: !this._folded[r.id] }) : r
      );
    });
    this.setData(patch);
  },

  toggleDone() {
    this.setData({ showDone: !this.data.showDone });
  },

  gotoDetail(e) {
    const id = e.currentTarget.dataset.id;
    wx.navigateTo({ url: `/pages/goal-detail/goal-detail?id=${id}&uid=${this.data.curUserId}` });
  },

  // 建孩子的入口已迁到「我的」；mine 是 tabBar 页，用 switchTab
  gotoMine() {
    wx.switchTab({ url: "/pages/mine/mine" });
  },

  toggleNew() {
    const opening = !this.data.showNew;
    if (opening) {
      // 默认沿用按序轮换当占位，用户可在「图标」一行里点选更换
      const def = ICONS[this.data.roots.length % ICONS.length];
      this.setData({ newIcon: def, newIconOptions: logic.avatarOptions(def) });
    }
    this.setData({ showNew: !this.data.showNew });
  },

  // 中文标题用 blur 提交，不打断输入法组字（bindinput 会在拼音阶段就触发）
  onTitle(e) {
    this.setData({ newTitle: e.detail.value });
  },
  onNewDate(e) {
    this.setData({ newDate: e.detail.value });
  },
  onNewCount(e) {
    const v = Number(e.currentTarget.dataset.v);
    const next = goalCount.pick(this.data.newCount, v);
    this.setData({ newCount: next, countOptions: goalCount.options(next) });
  },

  // ---- 新建目标时选图标（候选 = 任务图标同一套 AVATARS + 自定义）----
  onNewIcon(e) {
    const ic = e.currentTarget.dataset.ic;
    if (!ic) return;
    this.setData({ newIcon: ic, newIconOptions: iconOptionsWith(ic) });
  },
  // 自定义图标：输入只写草稿不 setData（保住 IME 组字），blur / 确定才提交；
  // 码点截断复用 dailyPlanLogic.normalizeCustomIcon
  onNewIconInput(e) {
    this._newIconDraft = e.detail.value;
  },
  commitNewIcon() {
    const ic = logic.normalizeCustomIcon(this._newIconDraft);
    this._newIconDraft = "";
    if (!ic) return;
    this.setData({ newIcon: ic, newIconOptions: iconOptionsWith(ic) });
  },

  // ---- 新建目标时绑勋章 ----
  onPickMedal(e) {
    goMedal.pick(this, e);
  },
  createMedal() {
    goMedal.createCustom(this);
  },

  // 卡片里的操作块要阻止冒泡到「进详情」
  noop() {},

  async saveNew() {
    const title = String(this.data.newTitle || "").trim();
    if (!title) {
      wx.showToast({ title: "先写个目标名称", icon: "none" });
      return;
    }
    if (this._saving) return;
    this._saving = true;
    const medal = goMedal.selected(this);
    try {
      await api.dp.createGoal(this.data.curUserId, {
        title,
        note: "",
        // 绑定的勋章（快照存 data.medal，不动表结构；领取与完成解绑，完成后手动领）
        data: medal ? { medal } : {},
        icon: this.data.newIcon || ICONS[this.data.roots.length % ICONS.length],
        parent_id: null,
        weight: 1,
        status: "active",
        progress_mode: "auto",
        // 计划次数：填了就是固定分母（习惯型目标不会越做百分比越低）
        target_count: Math.max(0, Math.round(Number(this.data.newCount) || 0)),
        start_date: this.data.today,
        due_date: this.data.newDate || "",
        ord: this.data.roots.length,
        created_by: "parent",
      });
      this.setData({
        showNew: false,
        newTitle: "",
        newCount: 0,
        countOptions: goalCount.options(0),
        medalId: "",
      });
      await this.load(this.data.curUserId);
      wx.showToast({ title: "已创建", icon: "success" });
    } catch (e) {
      // goals 由服务端 BEFORE INSERT 触发器扣额度（mp_quota_enforce.sql）：
      // 「额度不足：…」错误弹升级引导，其余照常 toast
      if (quotaApi.isQuotaError(e && e.message)) {
        quotaApi.notifyQuotaError(e.message);
      } else {
        wx.showToast({ title: e.message, icon: "none" });
      }
    } finally {
      this._saving = false;
    }
  },

  async deleteGoal(e) {
    const id = e.currentTarget.dataset.id;
    const g = this.data.roots.filter((r) => r.id === id)[0];
    if (!g) return;
    const kids = g.children.length;
    const ok = await new Promise((resolve) => {
      wx.showModal({
        title: "删除目标",
        content: kids
          ? `「${g.title}」下还有 ${kids} 个子目标，会一起删除。目标下的任务不会被删除。`
          : `删除「${g.title}」？目标下的任务不会被删除。`,
        confirmText: "删除",
        confirmColor: "#d6453d",
        success: (r) => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!ok) return;
    try {
      await api.dp.deleteGoal(id);
      delete this._folded[id];
      await this.load(this.data.curUserId);
      wx.showToast({ title: "已删除", icon: "success" });
    } catch (err) {
      wx.showToast({ title: err.message, icon: "none" });
    }
  },
});
