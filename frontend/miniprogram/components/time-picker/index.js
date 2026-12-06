// 时间选择器：picker-view 两列（时 00–23 / 分 00–59），天然不循环。
// withDate=true 时多一行日期（微信原生 date picker）+ 昨天/计划当天/明天快捷，
// 确定后把拼好的时间戳回传，页面不用再自己按计划日期拼本地时间。
const dt = require("../../utils/datetime");

Component({
  properties: {
    visible: { type: Boolean, value: false },
    value: { type: String, value: "07:00" }, // "HH:MM" 或 "YYYY-MM-DD HH:MM"
    withDate: { type: Boolean, value: false },
    baseDate: { type: String, value: "" }, // 快捷日期的基准（一般是任务所属日期）
    title: { type: String, value: "选择时间" },
  },
  data: {
    hours: [],
    minutes: [],
    idx: [7, 0],
    date: "",
  },
  lifetimes: {
    attached() {
      const hours = [];
      const minutes = [];
      for (let i = 0; i < 24; i++) hours.push(dt.pad2(i));
      for (let i = 0; i < 60; i++) minutes.push(dt.pad2(i));
      this.setData({ hours, minutes });
      this._load(this.data.value);
    },
  },
  observers: {
    "visible, value, baseDate"(visible, value) {
      if (visible) this._load(value);
    },
  },
  methods: {
    _load(value) {
      const parsed = dt.parseValue(
        value,
        this.data.withDate ? this.data.baseDate || dt.todayStr() : ""
      );
      const c = dt.parseClock(parsed.time) || { h: 7, mi: 0 };
      this.setData({
        idx: [c.h, c.mi],
        date: parsed.date || this.data.baseDate || dt.todayStr(),
      });
    },
    onPick(e) {
      this.setData({ idx: e.detail.value });
    },
    onDateChange(e) {
      this.setData({ date: e.detail.value });
    },
    onQuick(e) {
      const delta = Number(e.currentTarget.dataset.delta) || 0;
      const base = this.data.baseDate || dt.todayStr();
      const date = dt.shiftDate(base, delta);
      if (date) this.setData({ date });
    },
    onConfirm() {
      const [h, m] = this.data.idx;
      const time = `${dt.pad2(h)}:${dt.pad2(m)}`;
      const detail = { value: time, time };
      if (this.data.withDate) {
        const stamp = dt.toStamp(this.data.date, time);
        if (!stamp) {
          wx.showToast({ title: "日期无效，请重选", icon: "none" });
          return;
        }
        detail.value = `${this.data.date} ${time}`;
        detail.date = this.data.date;
        detail.stamp = stamp;
      }
      this.triggerEvent("change", detail);
    },
    onCancel() {
      this.triggerEvent("cancel");
    },
    noop() {},
  },
});
