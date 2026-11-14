// 每日计划 · 任务页（单页模式）：任务列表直接拖动排序 / 点卡片弹编辑浮层 /
// 三态计时（开始·完成·已完成）+ 打印清单 + 常用任务。
// 整页不再有「查看/编辑」双态，也没有自动排程；各块逻辑拆到 dp*.js 以守住 ≤500 行。
const api = require("../../utils/api");
const logic = require("../../utils/dailyPlanLogic");
const store = require("../../utils/taskEventStore");
const header = require("./dpHeader");
const stars = require("./dpStars");
const drag = require("./dpDrag");
const taskOps = require("./dpTasks");
const printPanel = require("./dpPrint");
const commonPanel = require("./dpCommon");
const copy = require("./dpCopy");
const tm = require("./dpTiming");
const sheet = require("./dpSheet");
const ledger = require("../../utils/starLedger");
const { SUBJECTS, CATEGORIES, DEFAULT_REWARD, blankTask } = logic;

Page({
  data: {
    loading: true,
    error: "",
    planId: null,
    plan: null,
    userName: "",
    tasks: [],
    view: [],
    common: [],
    saveState: "saved",
    now: 0,
    // 常用任务管理
    showCommon: false,
    commonTitle: "",
    commonDur: 30,
    // 拖动排序
    dragging: -1,
    // 科目标签 / 分类 / 奖励
    subjects: SUBJECTS,
    subjectStatsList: [],
    actualTotal: 0,
    categories: CATEGORIES,
    rewardDefault: DEFAULT_REWARD,
    stars: 0,
    // 头部：孩子头像 / 名字 / 日期条 / 月历 / 复制
    users: [],
    childName: "",
    childAvatar: "🧒",
    showAvaPick: false,
    childAvatars: logic.CHILD_AVATARS,
    week: [],
    dateText: "",
    weekScrollLeft: 0,
    showCalendar: false,
    calTitle: "",
    calCells: [],
    showCopy: false,
    copyDate: "",
    // 编辑浮层：sheetIsNew=true 时只是未确认的新建草稿，tasks 里还没有它
    sheetOpen: false,
    sheetIsNew: false,
    sheetIndex: -1,
    sheet: {},
    sheetTiming: {},
    avaGridOpen: false,
    avatarOptions: [],
    // 打印设置面板
    showPrint: false,
    printOrient: "landscape",
    previewW: 0,
    previewH: 0,
  },

  onLoad(query) {
    this.setData({ planId: query.planId, userName: decodeURIComponent(query.user || "") });
    this._saveTimer = null;
    this.load();
  },

  async load() {
    try {
      const d = await api.dp.plan(this.data.planId);
      this.setData({
        loading: false,
        plan: d.plan,
        // 老数据在这里完成迁移：补 tid / 三态 status / 事件数组
        tasks: store.hydrate(d.plan.id, d.tasks),
        userId: d.plan.user_id,
        dateText: header.dateTextOf(d.plan.plan_date),
      });
      this.refresh();
      this.loadCommon();
      this.loadStars();
      header.loadHeader(this);
      tm.startTimers(this);
    } catch (e) {
      this.setData({ loading: false, error: e.message });
    }
  },

  // ---------- 星星余额 ----------
  loadStars() {
    return stars.load(this);
  },
  applyStarDelta(delta) {
    stars.applyDelta(this, delta); // 仅本地乐观显示，不落库
  },
  saveStars() {
    return stars.save(this);
  },
  // 状态转换 / 补录 / 改奖励：一次 RPC = 一个数据库事务
  applyStarEvent(payload) {
    return this.enqueueWrite(async () => {
      const res = await api.dp.applyStarEvent(payload);
      stars.showBalance(this, ledger.resultOf(res).balance);
      this.setData({ saveState: "saved" });
    }, true);
  },
  // 所有落库串行排队：状态 RPC 与整批保存不会互相拿旧快照覆盖。
  // job 必须「执行时」才读 this.data.tasks，不能提前快照。
  enqueueWrite(job, reloadOnFail) {
    this._writing = (this._writing || 0) + 1;
    this._writeChain = (this._writeChain || Promise.resolve())
      .then(job)
      .catch(() => {
        this.setData({ saveState: "error" });
        wx.showToast({ title: "保存失败，请重试", icon: "none" });
        if (reloadOnFail) this.load(); // 数据库是唯一真相，失败重拉恢复一致
      })
      .then(() => {
        this._writing = Math.max(0, (this._writing || 1) - 1);
      });
    return this._writeChain;
  },

  // ---------- 头部 ----------
  onPickUser(e) {
    header.switchUser(this, e.detail.value);
  },
  switchDay(e) {
    header.switchDay(this, e.currentTarget.dataset.date);
  },
  onAvaTap() {
    header.avaTap(this);
  },
  onStarTap() {
    header.openGifts(this);
  },
  onCalBtn(e) {
    header.calAction(this, e.currentTarget.dataset.a, e.currentTarget.dataset.date);
  },
  onCopyBtn(e) {
    copy.action(this, e.currentTarget.dataset.a, e.detail && e.detail.value);
  },
  onAvaLongpress() {
    header.toggleAvaPick(this);
  },
  onChildAvatar(e) {
    header.setChildAvatar(this, e.currentTarget.dataset.a);
  },

  // ---------- 常用任务 ----------
  loadCommon() {
    return commonPanel.load(this);
  },
  toggleManage() {
    commonPanel.toggle(this);
  },

  // 重算视图：不再跑 computeSchedule（自动排程停用），只把三态翻成展示字段。
  // 保留同名方法，dpTasks / dpDrag / dpSheet 都调它。
  refresh() {
    tm.refresh(this);
  },
  resched() {
    tm.refresh(this);
  }, // 兼容尚未迁移完的调用点

  // ---------- 任务列表交互 ----------
  onCardBtn(e) {
    tm.onCardBtn(this, e);
  },
  openSheet(e) {
    if (drag.justEnded(this)) return; // 刚拖完排序，别误开浮层
    const i = typeof e === "number" ? e : Number(e.currentTarget.dataset.i);
    sheet.openPanel(this, i);
  },
  closeSheet() {
    sheet.closePanel(this);
  },
  syncSheet() {
    sheet.sync(this);
  },
  saveSheet() {
    sheet.save(this);
  },
  onSheetTitle(e) {
    sheet.input(this, "title", e);
  },
  onSheetTitleBlur(e) {
    sheet.patch(this, "title", e.detail.value);
  },
  onSheetDetail(e) {
    sheet.input(this, "detail", e);
  },
  onSheetDetailBlur(e) {
    sheet.patch(this, "detail", e.detail.value);
  },
  onSheetDuration(e) {
    sheet.onDuration(this, e);
  },
  onSheetReward(e) {
    sheet.onReward(this, e);
  },
  onSheetSubject(e) {
    sheet.onSubject(this, e);
  },
  onSheetCategory(e) {
    sheet.onCategory(this, e);
  },
  toggleAvaGrid() {
    sheet.toggleAvaGrid(this);
  },
  pickAva(e) {
    sheet.pickAva(this, e);
  },
  sheetDup(e) {
    sheet.dup(this, e);
  },
  sheetRemove(e) {
    sheet.remove(this, e);
  },
  sheetInsert(e) {
    sheet.insertBelow(this, e);
  },
  sheetMove(e) {
    sheet.move(this, e);
  },
  undoStart() {
    sheet.undoStart(this);
  },
  undoFinish() {
    sheet.undoFinish(this);
  },
  finishDirect() {
    sheet.finishDirect(this);
  },
  manualStart() {
    sheet.manualStart(this);
  },
  manualFinish() {
    sheet.manualFinish(this);
  },

  // ---------- 添加任务 ----------
  addCustom() {
    sheet.addAndOpen(this, blankTask());
  },
  addCommon(e) {
    sheet.addAndOpen(this, logic.fromCommon(this.data.common[Number(e.currentTarget.dataset.i)]));
  },

  // ---------- 任务增删改（列表 / 浮层共用） ----------
  dupTask(e) {
    taskOps.dup(this, e);
  },
  delTask(e) {
    // 卡片标题旁的小删除按钮：统一走二次确认
    return taskOps.removeWithConfirm(this, e);
  },
  moveTask(e) {
    taskOps.move(this, e);
  },

  // ---------- 长按拖动 ----------
  dragStart(e) {
    drag.start(this, e);
  },
  dragMove(e) {
    drag.move(this, e);
  },
  dragEnd() {
    drag.end(this);
  },

  // ---------- 常用任务管理 ----------
  onCommonTitle(e) {
    commonPanel.onTitleInput(this, e);
  },
  onCommonTitleBlur(e) {
    commonPanel.onTitleBlur(this, e);
  },
  onCommonDur(e) {
    commonPanel.onDur(this, e);
  },
  addCommonTask() {
    return commonPanel.add(this);
  },
  delCommonTask(e) {
    return commonPanel.remove(this, e);
  },

  // ---------- 打印清单 ----------
  openPrint() {
    printPanel.openPanel(this);
  },
  closePrint() {
    printPanel.closePanel(this);
  },
  setOrient(e) {
    printPanel.setOrient(this, e);
  },
  onPrintSave() {
    printPanel.saveImage(this);
  },
  onPrintPdf() {
    printPanel.exportPdf(this);
  },

  // ---------- 保存 ----------
  scheduleSave() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.doSave(), 400);
  },
  doSave() {
    return this.enqueueWrite(async () => {
      await api.dp.saveTasks(this.data.planId, this.stripTasks());
      this.setData({ saveState: "saved" });
    });
  },
  stripTasks() {
    return (this.data.tasks || []).map(store.serialize);
  },
  async flushAll() {
    // 顺序要紧：先把浮层草稿并进 tasks（sheet.save 内部会 scheduleSave 挂定时器），
    // 再清掉定时器，最后由串行队列统一落库一次，避免重复写或丢字。
    // 新建态例外：没点「保存」就离开 = 按「取消」处理，绝不把草稿写进计划。
    if (this.data.sheetOpen && !this._sheetIsNew) sheet.save(this);
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = null;
    // stars 不再由前端写（账本函数负责），这里只落任务
    await this.enqueueWrite(() => api.dp.saveTasks(this.data.planId, this.stripTasks()));
  },

  onUnload() {
    stars.stopTimers(this);
    tm.stopTimers(this);
    this.flushAll();
  },
  onHide() {
    tm.stopTimers(this);
  },
  onShow() {
    if (this.data.userId) {
      // 有未完成的原子写时别用云端旧值盖掉本地刚结算的余额
      if (!this._writing) this.loadStars();
      tm.startTimers(this);
    }
  },

  noop() {},
});
