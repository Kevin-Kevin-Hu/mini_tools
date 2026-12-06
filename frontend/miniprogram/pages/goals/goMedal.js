// 目标列表页 · 新建目标时的勋章选择逻辑：
// 预设勋章首次进页面种子写一次 meta.medals，之后全部按数据渲染；
// 「自己造一枚」走 wx.showModal 输入名称 + emoji 图标，落在 meta.medals。
const api = require("../../utils/api");
const medals = require("../../utils/medals");

// 页面进入时准备勋章目录：种子只写一次；失败不阻塞建目标
async function prepare(page) {
  try {
    let meta = await api.dp.getChildMeta(page.data.curUserId);
    if (!medals.hasMedalList(meta)) {
      // 原子种子：服务端只在数组为空时才写入（家长删光了不会被补回来）
      const seeded = medals.seedMedals(meta);
      const list = await api.dp.mutateMetaArray(
        page.data.curUserId,
        "medals",
        "seed",
        seeded.medals
      );
      meta = Object.assign({}, meta, { medals: list || seeded.medals });
    }
    page._badgeMeta = meta;
    page.setData({ medalList: medals.buildMedalList(meta), medalId: "" });
  } catch (_e) {
    // 勋章目录拿不到：建目标仍可用，只是没有可选勋章
    page._badgeMeta = null;
    page.setData({ medalList: medals.PRESET_MEDALS.slice(), medalId: "" });
  }
}

// 点选勋章 chip：再点一次取消
function pick(page, e) {
  const id = String(e.currentTarget.dataset.id || "");
  page.setData({ medalId: page.data.medalId === id ? "" : id });
}

// 当前选中的勋章快照（存 goals.data.medal）
function selected(page) {
  const id = page.data.medalId;
  if (!id) return null;
  const hit = (page.data.medalList || []).filter((m) => m && m.id === id)[0];
  return medals.bindMedal(hit);
}

// 自己造一枚：名称必填，图标留空给默认 🏅；写进目录并选中
async function createCustom(page) {
  const name = await new Promise((resolve) => {
    wx.showModal({
      title: "自己造一枚勋章",
      editable: true,
      placeholderText: "勋章名字，如 古诗小达人",
      success: (r) => resolve(r.confirm ? String(r.content || "").trim() : ""),
      fail: () => resolve(""),
    });
  });
  if (!name) return;
  const icon = await new Promise((resolve) => {
    wx.showModal({
      title: "选个图标",
      editable: true,
      placeholderText: "一个 emoji，如 🏅（直接确定用默认）",
      success: (r) => resolve(r.confirm ? String(r.content || "").trim() : ""),
      fail: () => resolve(""),
    });
  });
  const item = {
    id: "m-" + Date.now(),
    name: name.slice(0, 12),
    icon: icon ? Array.from(icon)[0] : "🏅",
  };
  const meta = page._badgeMeta || {};
  try {
    // 原子追加：服务端按 id 幂等（同一枚不会重复进目录）。
    // 以前是整份数组 patch，双端同时造勋章会互相覆盖。
    const list = await api.dp.mutateMetaArray(
      page.data.curUserId,
      "medals",
      "add",
      item,
      { id: item.id }
    );
    const next = Object.assign({}, meta, { medals: list || [] });
    page._badgeMeta = next;
    page.setData({ medalList: medals.buildMedalList(next), medalId: item.id });
    wx.showToast({ title: "勋章已造好", icon: "success" });
  } catch (e) {
    wx.showToast({ title: e.message, icon: "none" });
  }
}

module.exports = { prepare, pick, selected, createCustom };
