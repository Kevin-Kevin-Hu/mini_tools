// 我的：微信登录状态 + 家庭（新建/加入/家庭码复制/成员/退出）+ 昵称 + 孩子账户管理
const api = require("../../utils/api");
const auth = require("../../utils/auth");
const activeChild = require("../../utils/activeChild");
const { checkNickname } = require("../../utils/nickname");
const guard = require("../../utils/accessGuard");
const membership = require("../../utils/membership");
const quotaApi = require("../../utils/quotaApi");

Page({
  data: {
    me: null, // {user, family, members}
    busy: false,
    children: [], // 孩子用户（新建/改名/删除统一在这里管理）
    membershipBadge: null, // 会员等级徽章（家庭维度，全家一致）
    isFamilyOwner: false, // 家庭创建者才能手动添加会员（服务端再校验一次 role='owner'）
  },

  onShow() {
    this.bootstrap();
  },

  async bootstrap() {
    try {
      const me = await auth.ensureLogin();
      this.setData({ me });
      // 「添加会员」只给家庭创建者看；服务端 grant_membership 还有 role='owner' 一道门
      const mine = (me.members || []).filter((m) => m.ownerId === me.user.id)[0];
      this.setData({ isFamilyOwner: !!(mine && mine.role === "owner") });
      // 孩子列表按家庭共享（RLS），没加入家庭时查不到也不该查
      if (me && me.family) {
        await this.loadChildren();
        await this.loadMembership();
      }
    } catch (e) {
      wx.showToast({ title: e.message || "登录失败", icon: "none" });
    }
  },

  // 会员等级徽章：家庭维度，跟家庭信息放一起展示。
  // 服务端未就绪/网络失败按免费会员兜底展示，不打扰页面。
  async loadMembership() {
    const fam = this.data.me && this.data.me.family;
    if (!fam || !fam.code) return;
    try {
      const m = await quotaApi.membershipOf(fam.code);
      this.setData({ membershipBadge: membership.badgeOf(m) });
    } catch (_e) {
      this.setData({ membershipBadge: membership.badgeOf(null) });
    }
  },

  // 会员等级徽章 → 会员说明页（当前等级 + 权益对比 + 规则）
  openMembership() {
    wx.navigateTo({ url: "/pages/membership/membership" });
  },

  // 管理员「添加会员」：购买链路未建，先支持家庭 owner 手动开通/续期付费会员。
  // 服务端 grant_membership 校验调用者 role='owner'；续期从当前到期日顺延。
  async addMembership() {
    const fam = this.data.me && this.data.me.family;
    if (!fam || !fam.code) return;
    const levels = [
      { level: "bronze", name: "青铜会员" },
      { level: "diamond", name: "钻石会员" },
    ];
    const lvIdx = await new Promise((r) =>
      wx.showActionSheet({
        itemList: levels.map((x) => x.name),
        success: (x) => r(x.tapIndex),
        fail: () => r(-1),
      })
    );
    if (lvIdx < 0) return;
    const picked = levels[lvIdx];
    const days = await new Promise((r) =>
      wx.showActionSheet({
        itemList: ["试用 7 天", "1 个月（30 天）", "3 个月（90 天）", "1 年（365 天）"],
        success: (x) => r([7, 30, 90, 365][x.tapIndex] || null),
        fail: () => r(null),
      })
    );
    if (!days) return;
    const ok = await new Promise((r) =>
      wx.showModal({
        title: "添加会员",
        content: `为本家庭开通${picked.name} ${days} 天？全家共享权益，时长从当前到期日顺延。`,
        success: (x) => r(!!x.confirm),
      })
    );
    if (!ok) return;
    // ref 幂等键：同一次操作弱网重放不会重复顺延
    const ref = `admin:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await this.run(async () => {
      await quotaApi.grantMembership(fam.code, picked.level, days, "admin", ref);
      wx.showToast({ title: `已开通${picked.name}`, icon: "success" });
    });
  },

  async loadChildren() {
    try {
      const children = await api.dp.users();
      this.setData({ children });
    } catch (e) {
      wx.showToast({ title: e.message || "加载孩子失败", icon: "none" });
    }
  },

  async refresh() {
    const me = await auth.refreshMe();
    this.setData({ me });
    await this.loadMembership();
  },

  copyCode() {
    const code = this.data.me && this.data.me.family && this.data.me.family.code;
    if (!code) return;
    wx.setClipboardData({
      data: code,
      success: () => wx.showToast({ title: "家庭码已复制", icon: "success" }),
    });
  },

  async createFamily() {
    const name = await this.ask("新建家庭", "输入家庭名称，如：琪琪家");
    if (!name) return;
    const nickname = await this.askNickname();
    if (!nickname) return; // 昵称不合法已提示，中止创建
    this.run(() => api.mp.createFamily(name, nickname));
  },

  async joinFamily() {
    // 新家庭码是 8 位，老家庭仍是 6 位 —— 文案不说死长度，两种都能输
    const code = await this.ask("加入家庭", "输入家庭码");
    if (!code) return;
    const nickname = await this.askNickname();
    if (!nickname) return; // 昵称不合法已提示，中止加入
    this.run(() => api.mp.joinFamily(code.toUpperCase(), nickname));
  },

  async renameFamily() {
    const cur = this.data.me.family ? this.data.me.family.name : "";
    const name = await this.ask("修改家庭名称", "输入新名称", cur);
    if (!name) return;
    this.run(() => api.mp.renameFamily(name));
  },

  async leaveFamily() {
    const ok = await new Promise((r) =>
      wx.showModal({
        title: "退出家庭",
        content: "退出后你自己的数据仍然保留，只是不再属于这个家庭。确定退出？",
        success: (x) => r(!!x.confirm),
      })
    );
    if (!ok) return;
    this.run(() => api.mp.leaveFamily());
  },

  async renameMe() {
    const cur = this.data.me.user.nickname;
    const nick = await this.ask("修改我的昵称", "输入昵称", cur);
    if (!nick) return;
    this.run(() => api.mp.updateMe(nick));
  },

  // ---- 孩子账户管理（从每日计划页迁来，2026-11-21） ----
  async addChild() {
    const name = await this.ask("新建孩子", "输入孩子的名字");
    if (!name) return;
    await this.runChild(() => api.dp.createUser(name));
  },

  goChildHome(e) {
    const id = e.currentTarget.dataset.id;
    // 家长只能操作自己（含家庭）可见的孩子，别把 URL 里随手改的 id 带进全局
    guard.assertChildManaged(id, (this.data.children || []).length ? this.data.children : null);
    // 点某个孩子进主页 = 切换全局当前孩子，后续页面都默认是 TA
    if (id) activeChild.set(id);
    wx.navigateTo({
      url: `/pages/child-home/child-home${id ? `?uid=${encodeURIComponent(id)}` : ""}`,
    });
  },

  async renameChild(e) {
    const id = e.currentTarget.dataset.id;
    guard.assertChildManaged(id, (this.data.children || []).length ? this.data.children : null);
    const cur = e.currentTarget.dataset.name;
    const name = await this.ask("改名", "输入新名字", cur);
    if (!name) return;
    await this.runChild(() => api.dp.renameUser(id, name));
  },

  async deleteChild(e) {
    const id = e.currentTarget.dataset.id;
    guard.assertChildManaged(id, (this.data.children || []).length ? this.data.children : null);
    const name = e.currentTarget.dataset.name;
    const ok = await new Promise((r) =>
      wx.showModal({
        title: "删除孩子",
        content: `删除「${name}」及其全部计划、目标和积分记录？此操作不可撤销。`,
        confirmText: "删除",
        confirmColor: "#d6453d",
        success: (x) => r(!!x.confirm),
      })
    );
    if (!ok) return;
    // 删掉的若是「当前孩子」，清掉全局状态，下次 pick 自动落到剩下的第一个
    if (activeChild.get() === id) activeChild.remove();
    await this.runChild(() => api.dp.deleteUser(id));
  },

  // 孩子操作统一执行 + 刷新列表 + 错误提示（与家庭的 run 分开，避免误刷家庭信息）
  async runChild(fn) {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      await fn();
      await this.loadChildren();
      wx.showToast({ title: "已保存", icon: "success" });
    } catch (e) {
      wx.showToast({ title: e.message || "操作失败", icon: "none" });
    } finally {
      this.setData({ busy: false });
    }
  },

  // 创建/加入家庭前的昵称输入。返回规范化后的昵称；不合法时 toast 原因并返回 null。
  async askNickname() {
    const nick = await this.ask("设置昵称", "家人怎么称呼你？如：爸爸、妈妈");
    if (!nick) return null;
    try {
      return checkNickname(nick);
    } catch (e) {
      wx.showToast({ title: e.message, icon: "none" });
      return null;
    }
  },

  // 统一执行 + 刷新 + 错误提示
  async run(fn) {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      await fn();
      await this.refresh();
    } catch (e) {
      wx.showToast({ title: e.message || "操作失败", icon: "none" });
    } finally {
      this.setData({ busy: false });
    }
  },

  ask(title, placeholder, content) {
    return new Promise((resolve) => {
      wx.showModal({
        title,
        editable: true,
        placeholderText: placeholder,
        content: content || "",
        success: (r) => {
          if (r.confirm) {
            const v = (r.content || "").trim();
            resolve(v || null);
          } else resolve(null);
        },
      });
    });
  },
});
