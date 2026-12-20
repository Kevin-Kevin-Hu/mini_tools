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
const writer = require("./dpWrite");
const goalPanel = require("./dpGoals");
const ledger = require("../../utils/starLedger");
const activeChild = require("../../utils/activeChild");
const { CATEGORIES, DEFAULT_REWARD, blankTask } = logic;

Page({
  data: {
    loading: true,
    switching: false, // 切天专用：只开一个不占布局的提示，不动控制整页骨架的 loading
    error: "",
    planId: null,
    plan: null,
    userName: "",
    tasks: [],
    view: [],
    common: [],
    saveState: "saved",
    now: 0,
    // 常用任务管理（模板的新增/编辑复用任务浮层）
    showCommon: false,
    // 拖动排序
    dragging: -1,
    // 科目标签 / 分类 / 奖励
    // 科目 chips 随浮层草稿走（sheet.subjectChips）；下面这组是任务列表上方的筛选按钮。
    // 单选开关：空数组 = 不过滤，点按钮选中（自动取消上一个）/再点取消。
    subjectFilters: [],
    subjectFilterChips: [],
    filterEmpty: false,
    subjectStatsList: [],
    actualTotal: 0,
    categories: CATEGORIES,
    rewardDefault: DEFAULT_REWARD,
    stars: 0,
    // 任务可以挂到某个目标上（浮层里的「所属目标」选择器）
    sheetGoals: [],
    sheetGoalOptions: [{ id: "", text: "不关联目标" }],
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
    sheetMode: "task", // task=当天任务 / common=常用任务模板
    sheetIsNew: false,
    sheetIndex: -1,
    sheet: {},
    sheetTiming: {},
    avaGridOpen: false,
    avatarOptions: [],
    // 时间编辑组件（日期 + 时分，支持跨天调整）
    timePickerVisible: false,
    timePickerIndex: -1,
    timePickerField: "",
    timePickerTitle: "选择时间",
    timePickerBaseDate: "",
    timePickerValue: "",
    // 打印设置面板
    showPrint: false,
    printOrient: "landscape",
    previewW: 0,
    previewH: 0,
  },

  onLoad(query) {
    this.setData({
      planId: query.planId, // planId 即日期串 YYYY-MM-DD
      userId: query.uid || "",
      userName: decodeURIComponent(query.user || ""),
    });
    // 全局当前孩子：任何页面切孩子都广播到这里，统一走 onActiveChildChange
    // （先排空写队列再整页重建，绝不把旧孩子的任务写到新孩子名下）
    this._offChild = activeChild.subscribe((uid) =>
      header.onActiveChildChange(this, uid)
    );
    this.load();
  },

  async load() {
    // 云端任务还没读到之前，data.tasks 是空数组。此时任何整批保存都必须禁止，
    // 否则会把「空」当成用户的意思写回去（历史事故：任务全被清掉）。
    this._tasksLoaded = false;
    // 代号：期间若切了天 / 换了孩子，这份响应作废（否则串页）
    const gen = writer.beginLoad(this);
    try {
      const d = await api.dp.plan(this.data.userId, this.data.planId);
      if (writer.isStale(this, gen)) {
        // 已切走：任务不贴回页面，但与日期无关的数据还得补上
        this.loadSide(d.plan.user_id);
        return;
      }
      this.setData({
        loading: false,
        plan: d.plan,
        // 老数据在这里完成迁移：补 tid / 三态 status / 事件数组
        tasks: store.hydrate(d.plan.id, d.tasks),
        userId: d.plan.user_id,
        dateText: header.dateTextOf(d.plan.plan_date),
      });
      this._tasksLoaded = true;
      this.refresh();
      this.loadSide(d.plan.user_id);
      header.loadHeader(this);
      tm.startTimers(this);
    } catch (e) {
      if (writer.isStale(this, gen)) {
        this.loadSide(this.data.userId);
        return;
      }
      this.setData({ loading: false, error: e.message });
    }
  },

  // 与日期无关的数据：常用任务 / 星星 / 目标目录。切天不重拉它们。
  loadSide(uid) {
    this.loadCommon();
    this.loadStars();
    this.loadGoals(uid);
  },

  // 就地切到另一天的计划：只重拉计划 + 任务，不重建页面。
  // 头像 / 星星 / 常用任务 / 目标名都与「哪一天」无关，沿用已有数据；
  // 日期条与月历是纯本地计算（renderWeek/renderCalendar），用缓存的 _plansByDate 即可。
  async switchPlan(planId, date) {
    if (!planId || planId === this.data.planId) return;
    // 不能用 loading：它在 WXML 里控制整页骨架，置 true 会卸载整页内容，
    // 视觉上等于「整页刷新」。这里只开一个不占布局的轻量提示。
    this.setData({ switching: true, error: "", showCalendar: false, showCopy: false });
    sheet.closePanel(this); // 切走时未保存的草稿按「取消」丢弃
    // 等上一页在飞的写排空再换 planId：队列里的 job 执行时读 this.data.planId，
    // 若此刻已换成新 id，旧任务会被写到新计划上（串页）。
    if (this._writeChain) await this._writeChain.catch(() => {});
    this._tasksLoaded = false; // 切页期间任何保存请求都被 persist/persistOrder 拦下
    // 代号：让在飞的 load() 响应作废（它回来会把页面盖回原来那天 → 串页）
    const gen = writer.beginLoad(this);
    try {
      const d = await api.dp.plan(this.data.userId, planId);
      if (writer.isStale(this, gen)) {
        // 期间又切了别的天、或写失败触发的重拉接管了这页：这份响应作废。
        // 但要收掉「切换中」的提示并恢复保存闸门，否则本页之后所有保存静默早退。
        this._tasksLoaded = true;
        this.setData({ switching: false });
        return;
      }
      this.setData({
        switching: false,
        planId,
        plan: d.plan,
        tasks: store.hydrate(d.plan.id, d.tasks),
        userId: d.plan.user_id,
        dateText: header.dateTextOf(d.plan.plan_date),
      });
      // 新建的那天头部缓存里还没有，补一条，日期条才会亮起来
      if (date && this._plansByDate && !this._plansByDate[date]) {
        this._plansByDate[date] = { id: planId, plan_date: date, tasks: [] };
      }
      this._tasksLoaded = true;
      this.refresh();
      header.renderWeek(this);
      header.renderCalendar(this);
      header.ensureFlags(this); // 新日期可能超出旧缓存，异步补齐标记并重绘
      tm.startTimers(this);
    } catch (e) {
      // 切天失败只提示：error 也是 WXML 的整页分支，设了会把整页换成错误页
      // 必须恢复 _tasksLoaded：它前面被置 false 挡写，不恢复会让本页之后所有
      // 保存静默早退（persist / persistOrder 第一句就检查它），且界面毫无异常。
      const stale = writer.isStale(this, gen);
      this._tasksLoaded = true;
      this.setData({ switching: false });
      if (stale) return; // 期间已经切到别的天了，这次失败不用再打扰用户
      wx.showToast({ title: (e && e.message) || "切换失败", icon: "none" });
    }
  },

  // 目标名映射：任务卡上显示「🎯 应用题突破」，删任务时提示会影响哪个目标。
  // 目标只是附加信息，取不到（比如还没建表）不能影响每日计划本身。
  // 实现在 dpGoals.js（给本页腾出 500 行余量）。
  loadGoals(uid) {
    return goalPanel.load(this, uid);
  },

  // 任务卡上的目标标签：点它直接进目标详情
  openGoal(e) {
    goalPanel.openDetail(this, e);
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
  // 状态转换/补录/改奖励：一次 RPC = 一个事务。reloadOnSuccess 只认状态真变化：
  // 服务端仅此时挪位才需重拉；补录(manual)/改奖励(adjust) 状态不变不重拉。
  applyStarEvent(payload, reloadOnSuccess) {
    return this.enqueueWrite(async () => {
      const res = await api.dp.applyStarEvent(payload);
      stars.showBalance(this, ledger.resultOf(res).balance);
      this.setData({ saveState: "saved" });
    }, true, reloadOnSuccess);
  },
  // 所有落库串行排队：状态 RPC 与整批保存不会互相拿旧快照覆盖。
  // job 必须「执行时」才读 this.data.tasks，不能提前快照。
  // 失败要不要重拉由调用点决定；成功重拉只在服务端会挪位时开启（省网络往返）。
  enqueueWrite(job, reloadOnFail, reloadOnSuccess) {
    return writer.enqueue(this, job, reloadOnFail, reloadOnSuccess);
  },

  // ---------- 头部 ----------
  // child-chip 的切换事件：只写全局，换页由广播回调统一处理
  onChildSwitch(e) {
    if (e && e.detail && e.detail.uid) activeChild.set(e.detail.uid);
  },
  switchDay(e) {
    header.switchDay(this, e.currentTarget.dataset.date);
  },
  onAvaTap() {
    header.toggleAvaPick(this);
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
  // 列表上方的科目按钮是单选开关：点一个自动取消上一个，点当前已选的才取消。
  // 只切显示，不改数据、不落库；下标仍与 tasks 一致。
  onSubjectFilter(e) {
    const s = e.currentTarget.dataset.s;
    const next = logic.toggleSubjectFilter(this.data.subjectFilters, s);
    this.setData({ subjectFilters: next });
    this.refresh();
  },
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
  onGoalPick(e) {
    sheet.onGoalPick(this, e);
  },
  toggleAvaGrid() {
    sheet.toggleAvaGrid(this);
  },
  pickAva(e) {
    sheet.pickAva(this, e);
  },
  onCustomIconInput(e) {
    sheet.onCustomIconInput(this, e);
  },
  commitCustomIcon() {
    sheet.commitCustomIcon(this);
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
  onTimePicked(e) {
    tm.onTimePicked(this, e);
  },
  onTimeCancel() {
    tm.onTimeCancel(this);
  },
  sheetPostpone(e) {
    return sheet.postpone(this, e);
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
  addCommonTask() {
    return commonPanel.add(this);
  },
  editCommonTask(e) {
    return commonPanel.edit(this, e);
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

  // ---------- 保存：每次操作即时落库，没有防抖、没有离开兜底 ----------
  // 单条编辑：立即 upsert，ord 取当前下标。reorder=true 仅新建（服务端挪位需重拉）。
  persist(index, reorder) {
    if (!this._tasksLoaded) return;
    const t = this.data.tasks[index];
    if (!t || !t.tid) return;
    // 按 tid 认人，不按下标：队列等待期间数组可能已经移位（插入/删除/重排），
    // 照着下标写会写到别的任务上。
    const tid = t.tid;
    // 目标日期在入队时就锁定：job 执行时页面可能已经切了天，
    // 那时再读 this.data.planId 就会把旧任务写到新计划上（串页）。
    const planId = this.data.planId;
    const userId = this.data.userId;
    return this.enqueueWrite(async () => {
      // 执行时重读，避免队列里排了旧快照
      const list = this.data.tasks || [];
      const i = list.findIndex((x) => x && x.tid === tid);
      if (i < 0) return; // 已被删掉，别把它写回来
      await api.dp.saveTask(userId, planId, { ...list[i], ord: i });
      this.setData({ saveState: "saved" });
    }, true, reorder);
  },
  // 增删/复制/拖动：整批 upsert 重写 ord。reorder=true 仅新增行（复制/常用任务）；
  // 拖动/↑↓/删除重排不传，否则重拉会盖掉人工顺序。
  persistOrder(reorder) {
    if (!this._tasksLoaded) return;
    const planId = this.data.planId;
    const userId = this.data.userId;
    return this.enqueueWrite(async () => {
      const tasks = (this.data.tasks || []).map((t, i) => ({ ...t, ord: i }));
      await api.dp.saveTasks(userId, planId, tasks);
      this.setData({ saveState: "saved" });
    }, true, reorder);
  },

  onUnload() {
    stars.stopTimers(this);
    tm.stopTimers(this);
    if (this._offChild) {
      this._offChild();
      this._offChild = null;
    }
    // 每条编辑在操作时已经即时落库，卸载时不再兜底写。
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
