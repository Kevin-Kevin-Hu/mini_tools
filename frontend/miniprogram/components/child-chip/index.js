// 统一的「当前孩子」头像 + 名字组件：各页面直接引用，避免样式分叉。
// 数据自包含：attach 时拉 api.dp.users()，用 utils/activeChild 解析当前孩子，
// 并订阅全局广播就地更新（别处切了孩子，这里自动跟着换）。
// 交互约定（都走 triggerEvent，父页面拿不到组件内的 data-*）：
//   - 主体点击：组件内部直接 navigateTo 进孩子主页（child-home 读全局，无需带参）
//   - 名字旁 ▾（仅多孩子时显示）：<picker> 弹选择，选中后 triggerEvent("switch")
//     —— 由页面调 activeChild.set(uid) 触发全局广播，页面各自决定刷新方式
//   - 长按头像（avatarEditable={{true}} 时）：triggerEvent("avalongpress")，
//     dp-editor 用它展开换头像面板；头像保存成功后页面可调组件 sync() 刷新
// 项目硬约束：切孩子用 <picker>，不用 wx.showActionSheet（itemList 最多 6 项）。
const api = require("../../utils/api");
const childHome = require("../../utils/childHome");
const activeChild = require("../../utils/activeChild");

Component({
  properties: {
    // bar=顶栏紧凑 chip（默认）；card=孩子主页身份卡
    variant: { type: String, value: "bar" },
    // card 变体的副标题文案（如「🔥 连续打卡 N 天」），页面自绘传入
    subText: { type: String, value: "" },
    // 长按头像是否发 avalongpress 事件（换头像入口）
    avatarEditable: { type: Boolean, value: false },
  },
  data: {
    uid: "",
    name: "",
    avatar: "孩",
    users: [],
    multi: false,
  },
  lifetimes: {
    attached() {
      this._off = activeChild.subscribe(() => this.sync());
      this.sync();
    },
    detached() {
      if (this._off) this._off();
    },
  },
  methods: {
    // 重新解析当前孩子并重绘。头像保存成功后页面也可 selectComponent 调它。
    async sync() {
      try {
        const users = (await api.dp.users()) || [];
        if (!users.length) return;
        this._users = users;
        const uid = activeChild.pick(users);
        const u = users.filter((x) => x.id === uid)[0] || users[0];
        this.setData({
          uid: u.id,
          name: u.name || "",
          avatar: childHome.avatarOf(u.meta, u.name),
          users,
          multi: users.length > 1,
        });
      } catch (_e) {
        /* 拉取失败保持现状；页面级错误有自己的提示 */
      }
    },
    onTap() {
      wx.navigateTo({ url: "/pages/child-home/child-home" });
    },
    onPick(e) {
      const u = (this._users || [])[Number(e.detail.value)];
      if (u) this.triggerEvent("switch", { uid: u.id, name: u.name || "" });
    },
    onAvaLongpress() {
      if (this.properties.avatarEditable) {
        this.triggerEvent("avalongpress", { uid: this.data.uid });
      }
    },
    // picker 点击不冒泡到外层（否则点 ▾ 会同时进孩子主页）
    noop() {},
  },
});
