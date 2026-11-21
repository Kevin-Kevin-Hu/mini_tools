// 目标列表页：一级目标 + 展开一层子目标。
// 进度全部由 utils/goalTree.js 现算（不落库），页面只负责取数与渲染。
const api = require("../../utils/api");
const auth = require("../../utils/auth");
const logic = require("../../utils/dailyPlanLogic");
const tree = require("../../utils/goalTree");

// 新目标默认图标：按序轮换，避免全是同一个 🎯
const ICONS = ["🎯", "📚", "🔢", "🏃", "🎹", "🎨", "🌱", "🏆"];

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
    newCount: "",
    hasUser: true,
  },

  onLoad() {
    this._folded = {};
    this._saving = false;
    this.setData({ today: logic.todayStr(), newDate: logic.todayStr() });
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
      const last = wx.getStorageSync("dp_last_child");
      const hit = users.filter((u) => u.id === last)[0];
      const uid = hit ? hit.id : users[0].id;
      const u = users.filter((x) => x.id === uid)[0];
      this.setData({ users, curUserId: uid, curUserName: u ? u.name : "", hasUser: true });
      await this.load(uid);
    } catch (e) {
      this.setData({ loading: false, error: e.message });
    }
  },

  async load(uid) {
    const [goals, tasks] = await Promise.all([api.dp.goals(uid), api.dp.goalTasks(uid)]);
    const roots = tree.buildTree(goals, tasks, this.data.today);
    roots.forEach((r) => {
      r.open = !this._folded[r.id];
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

  // 切换孩子：与每日计划共用 dp_last_child，两个模块保持同一个「当前孩子」
  async onPickUser(e) {
    const u = this.data.users[Number(e.detail.value)];
    if (!u) return;
    wx.setStorageSync("dp_last_child", u.id);
    this.setData({ curUserId: u.id, curUserName: u.name, loading: true, roots: [] });
    try {
      await this.load(u.id);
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

  gotoDailyPlan() {
    wx.navigateTo({ url: "/pages/dp-select/dp-select" });
  },

  toggleNew() {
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
    this.setData({ newCount: e.detail.value });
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
    try {
      await api.dp.createGoal(this.data.curUserId, {
        title,
        note: "",
        icon: ICONS[this.data.roots.length % ICONS.length],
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
      this.setData({ showNew: false, newTitle: "", newCount: "" });
      await this.load(this.data.curUserId);
      wx.showToast({ title: "已创建", icon: "success" });
    } catch (e) {
      wx.showToast({ title: e.message, icon: "none" });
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
