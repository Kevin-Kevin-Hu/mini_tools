// 全局「当前孩子」单例：一处切换、处处生效。
// - 唯一真相：这里持有的 uid；底层持久化沿用 dp_last_child（与「我的」页
//   删除孩子清缓存的既有逻辑兼容，不换 key）。
// - set()/remove() 同步广播给所有订阅者；页面 onLoad 里 subscribe、
//   onUnload 里调用返回的退订函数。广播是同步的，订阅回调里务必自行
//   判断 uid 是否等于页面当前 uid，防止自己 set 又被通知造成循环刷新。
// - pick(users) 负责失效回退：缓存里的孩子被删 / 换家庭后自动落到
//   现存第一个；列表为空返回 ""（页面据此显示「还没有孩子」）。
const KEY = "dp_last_child";
let _listeners = [];

function get() {
  try {
    return wx.getStorageSync(KEY) || "";
  } catch (_e) {
    return "";
  }
}

function set(uid) {
  if (!uid) return remove();
  try {
    wx.setStorageSync(KEY, uid);
  } catch (_e) {
    /* 存储失败仍广播：本次会话内存态先保持一致 */
  }
  _emit(uid);
}

// 清空（删除孩子等场景）；下次 pick 自动回退到现存第一个。
function remove() {
  try {
    wx.removeStorageSync(KEY);
  } catch (_e) {
    /* 忽略 */
  }
  _emit("");
}

function _emit(uid) {
  _listeners.slice().forEach((fn) => {
    try {
      fn(uid);
    } catch (_e) {
      /* 单个订阅者出错不影响其他页面 */
    }
  });
}

// 从有效孩子列表解析当前孩子 id。缓存值不在列表里就回退第一个。
function pick(users) {
  const list = users || [];
  if (!list.length) return "";
  const cur = get();
  const hit = cur && list.filter((u) => u && u.id === cur)[0];
  return (hit && hit.id) || list[0].id;
}

// 订阅广播，返回退订函数。页面模式：
//   onLoad: this._offChild = activeChild.subscribe((uid) => this.onChildChanged(uid));
//   onUnload: 若 this._offChild 则调用。
function subscribe(fn) {
  if (typeof fn !== "function") return () => {};
  _listeners.push(fn);
  return () => {
    _listeners = _listeners.filter((f) => f !== fn);
  };
}

module.exports = { get, set, remove, pick, subscribe };
