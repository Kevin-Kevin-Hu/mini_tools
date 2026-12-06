// 目标详情页：进度 / 子目标（权重）/ 任务（按日期）/ 下一步。
// 进度全部由 goalTree 现算，这里只负责取数、编排和把改动写回去。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");
const tree = require("../../utils/goalTree");
const medals = require("../../utils/medals");
const childOps = require("./gdChildren");
const goalCount = require("../../utils/goalCount");
const batch = require("../../utils/goalBatch");
const taskOps = require("./gdTasks");
const life = require("./gdLifecycle");
const medalOps = require("./gdMedal");

// 最多 3 层，拍平后按 id 找当前节点（找不到就是已删除 / 被移动）
function flatten(list, out) {
  const acc = out || [];
  (list || []).forEach((n) => {
    acc.push(n);
    flatten(n.children, acc);
  });
  return acc;
}

// 自己 + 所有后代目标的 id：「下一步」要看整棵子树，
// 否则父目标下的任务明明在做，这里却一片空白。
function idsOf(node, out) {
  const acc = out || [];
  if (!node) return acc;
  acc.push(node.id);
  (node.children || []).forEach((c) => idsOf(c, acc));
  return acc;
}

Page({
  data: {
    uid: "",
    goalId: "",
    today: "",
    loading: true,
    error: "",
    goal: null,
    children: [],
    groups: [],
    nextTask: null,
    claimed: false,
    manual: 0,
    durations: taskOps.DURATIONS,
    // 科目 chips（4 科，再点一次取消）随 subj 走，见 subjChips
    // 生命周期：完成 / 归档 / 移动到另一个父目标
    isDone: false,
    isArchived: false,
    // 绑定的勋章 + 领取状态（完成与领取解绑：done 不等于已领）
    badge: null,
    badgeClaimed: false,
    // 绑定/更换勋章：目录来自 meta.medals，未初始化时用预设兜底（不改数据）
    medalList: [],
    showMedalPicker: false,
    // 图标选择：候选与任务图标同一套（dailyPlanLogic.AVATARS），点头像即展开
    showIconPicker: false,
    iconOptions: [],
    parentName: "",
    parentOptions: [],
    hasParent: false,
    openCount: 0,
    // 已经到第 3 层就不能再往下拆（加子目标与移动目标都受这个限制）
    canAddChild: true,
    showAddChild: false,
    childForm: { title: "", weight: 1, count: 0 },
    childCountOptions: goalCount.options(0),
    countLabels: goalCount.options(0).map((o) => o.label),
    countValues: goalCount.options(0).map((o) => o.value),
    showAddTask: false,
    taskDate: "",
    drafts: [taskOps.blankRow()],
    // 科目是选填项：默认不选，统计时归「未分类」
    subj: "",
    subjChips: logic.subjectChips(""),
    // 批量排期：任务名默认用目标名，星期多选（value 对齐 getDay，0=周日）
    batchTitle: "",
    batchWeeks: [],
    weekOptions: batch.weekOptions([]),
    batchPreview: "",
  },

  onLoad(q) {
    const today = logic.todayStr();
    this.setData({
      uid: (q && q.uid) || "",
      goalId: (q && q.id) || "",
      today,
      taskDate: today,
    });
  },

  // 从下一层目标返回、或在计划页改了任务后回来，都要重新算一遍
  onShow() {
    this.load();
  },

  async load() {
    const d = this.data;
    if (!d.uid || !d.goalId) {
      this.setData({ loading: false, error: "缺少目标参数" });
      return;
    }
    try {
      const [goals, tasks, meta] = await Promise.all([
        api.dp.goals(d.uid),
        api.dp.goalTasks(d.uid),
        api.dp.getChildMeta(d.uid),
      ]);
      const all = flatten(tree.buildTree(goals, tasks, d.today));
      const node = all.filter((n) => n.id === d.goalId)[0];
      if (!node) {
        this.setData({ loading: false, error: "目标不存在或已删除" });
        return;
      }
      const mine = tasks.filter((t) => t && t.goal_id === d.goalId);
      const ids = idsOf(node);
      const scoped = tasks.filter((t) => t && ids.indexOf(t.goal_id) >= 0);
      // 页面内的「移动到父目标」要用原始 goals 做防环校验，这里留一份
      this._goals = goals;
      this._scoped = scoped;
      const parent = node.parent_id
        ? (goals || []).filter((g) => g && g.id === node.parent_id)[0]
        : null;
      this.setData({
        loading: false,
        error: "",
        goal: node,
        children: node.children,
        groups: tree.groupTasksByDate(mine),
        nextTask: tree.nextAction(scoped),
        claimed: node.created_by === "child",
        manual: Number(node.manual_pct) || 0,
        isDone: node.status === "done",
        isArchived: node.status === "archived",
        badge: (node.data && node.data.medal) || null,
        badgeClaimed: medals.hasBadge(meta && meta.badges, d.goalId),
        medalList: medals.hasMedalList(meta)
          ? medals.buildMedalList(meta)
          : medals.PRESET_MEDALS.slice(),
        parentName: parent ? String(parent.title || "") : "",
        hasParent: !!(parent && parent.id),
        parentOptions: life.parentOptions(goals, node.id),
        openCount: scoped.filter((t) => tree.countsForGoal(t) && !tree.isDone(t)).length,
        canAddChild: Number(node.depth) < tree.MAX_DEPTH,
      });
    } catch (e) {
      this.setData({ loading: false, error: e.message });
    }
  },

  async saveField(patch) {
    try {
      await api.dp.updateGoal(this.data.goalId, patch);
      await this.load();
      return true;
    } catch (e) {
      wx.showToast({ title: e.message, icon: "none" });
      return false;
    }
  },

  editTitle() {
    const g = this.data.goal;
    if (!g) return;
    wx.showModal({
      title: "目标名称",
      editable: true,
      placeholderText: "输入目标名称",
      content: g.title,
      success: (r) => {
        if (!r.confirm) return;
        const title = String(r.content || "").trim();
        if (title) this.saveField({ title });
      },
    });
  },

  onDue(e) {
    this.saveField({ due_date: e.detail.value });
  },

  // 计划次数：>0 作为进度的固定分母，习惯型目标不会「越做百分比越低」。
  // 预置数字点选（picker），选完立即落库。
  onTargetPick(e) {
    const v = Number(this.data.countValues[Number(e.detail.value)]);
    if (!Number.isFinite(v)) return;
    this.saveField({ target_count: v });
  },

  // 手动进度：只用于「没有子目标也没有任务」的目标（家长自己判断做到哪了）
  onManual(e) {
    const v = Math.max(0, Math.min(100, Math.round(Number(e.detail.value) || 0)));
    this.setData({ manual: v });
    this.saveField({ progress_mode: "manual", manual_pct: v });
  },

  // 和孩子确认过没有：不改变进度，只是把「家长单方面定的」标成「一起定的」
  toggleClaim() {
    this.saveField({ created_by: this.data.claimed ? "parent" : "child" });
  },

  // ---- 生命周期 ----
  markDone() {
    life.markDone(this);
  },
  reopen() {
    life.reopen(this);
  },
  archive() {
    life.archive(this);
  },
  onMoveParent(e) {
    life.changeParent(this, e);
  },
  claimMedal() {
    life.claimMedal(this);
  },
  toggleMedalPicker() {
    medalOps.togglePicker(this);
  },
  closeMedalPicker() {
    medalOps.closePicker(this);
  },
  pickMedal(e) {
    medalOps.pick(this, e);
  },
  clearMedal() {
    medalOps.clear(this);
  },

  // ---- 图标 ----
  toggleIconPicker() {
    const show = !this.data.showIconPicker;
    const g = this.data.goal;
    this.setData({
      showIconPicker: show,
      iconOptions: show && g ? logic.avatarOptions(g.icon) : [],
    });
  },
  closeIconPicker() {
    this.setData({ showIconPicker: false });
  },
  pickIcon(e) {
    const ic = e.currentTarget.dataset.ic;
    if (!ic) return;
    this.setData({ showIconPicker: false });
    this.saveField({ icon: ic });
  },
  // 自定义图标：与任务编辑浮层同款交互——输入只写草稿（保住 IME），blur / 确定才提交
  onCustomIconInput(e) {
    this._customIconDraft = e.detail.value;
  },
  commitCustomIcon() {
    const ic = logic.normalizeCustomIcon(this._customIconDraft);
    this._customIconDraft = "";
    if (!ic) return;
    this.setData({ showIconPicker: false });
    this.saveField({ icon: ic });
  },

  gotoTask(e) {
    const planId = e.currentTarget.dataset.plan; // planId 即日期串
    if (!planId) return;
    wx.navigateTo({
      url: `/pages/dp-editor/dp-editor?planId=${planId}&uid=${this.data.uid || ""}`,
    });
  },

  // ---- 子目标 ----
  toggleAddChild() {
    childOps.toggleAdd(this);
  },
  bumpWeight(e) {
    childOps.bumpWeight(this, e);
  },
  bumpNew(e) {
    childOps.bumpNew(this, e);
  },
  onChildTitle(e) {
    childOps.onTitle(this, e);
  },
  onChildCount(e) {
    childOps.onCount(this, e);
  },
  addChild() {
    childOps.addChild(this);
  },
  removeChild(e) {
    childOps.removeChild(this, e);
  },
  openChild(e) {
    childOps.openChild(this, e);
  },

  // ---- 任务 ----
  toggleAddTask() {
    // 第一次打开面板时，批量任务名默认带目标标题；用户改过就不覆盖
    if (!this.data.showAddTask && !this.data.batchTitle && this.data.goal) {
      this.setData({ batchTitle: this.data.goal.title });
    }
    taskOps.openPanel(this);
  },
  onTaskDate(e) {
    taskOps.onDate(this, e);
  },
  onDraftTitle(e) {
    taskOps.onTitle(this, e);
  },
  onDraftDur(e) {
    taskOps.onDur(this, e);
  },
  addRow() {
    taskOps.addRow(this);
  },
  removeRow(e) {
    taskOps.removeRow(this, e);
  },
  pickSubj(e) {
    taskOps.pickSubj(this, e);
  },
  submitTasks() {
    taskOps.submit(this);
  },
  onBatchTitle(e) {
    taskOps.onBatchTitle(this, e);
  },
  onBatchWeek(e) {
    taskOps.onBatchWeek(this, e);
  },
  submitBatch() {
    taskOps.submitBatch(this);
  },

  noop() {},

  async deleteGoal() {
    const g = this.data.goal;
    if (!g) return;
    const kids = (g.children || []).length;
    const ok = await new Promise((resolve) => {
      wx.showModal({
        title: "删除目标",
        content: kids
          ? `「${g.title}」下还有 ${kids} 个子目标，会一起删除。已经做过的任务不会被删除。`
          : `删除「${g.title}」？已经做过的任务不会被删除。`,
        confirmText: "删除",
        confirmColor: "#d6453d",
        success: (r) => resolve(!!r.confirm),
        fail: () => resolve(false),
      });
    });
    if (!ok) return;
    try {
      await api.dp.deleteGoal(this.data.goalId);
      wx.navigateBack();
    } catch (e) {
      wx.showToast({ title: e.message, icon: "none" });
    }
  },
});
