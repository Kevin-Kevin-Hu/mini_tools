// 礼物全部是数据（child_users.meta.gifts），代码里不再有「内置目录」。
// 每个孩子第一次进礼物页时，用 DEFAULT_GIFTS 作为初始种子写一次 meta.gifts，
// 之后增删改都直接落在数据上，任何一条礼物都能真删；老 meta.customGifts 会一并并入。
// 点「想要」写 meta.wishes、兑换写 meta.redeemed，两者在「我的心愿单」页合并展示。
// 删除礼物不动 wishes / redeemed / stars：心愿和兑换记录是历史，不跟着商品下架消失。
const DEFAULT_GIFTS = [
  { id: "icecream", name: "冰淇淋", cost: 10, icon: "🍦" },
  { id: "game", name: "游戏时间1小时", cost: 15, icon: "🎮" },
  { id: "mcd", name: "麦当劳", cost: 24, icon: "🍔" },
  { id: "haidilao", name: "海底捞", cost: 30, icon: "🍲" },
  { id: "park", name: "游乐园", cost: 35, icon: "🎡" },
  { id: "book", name: "绘本一套", cost: 45, icon: "📚" },
  { id: "toy", name: "乐高积木", cost: 60, icon: "🧱" },
  { id: "watch", name: "智能手表", cost: 110, icon: "⌚" },
];

function arr(v) {
  return Array.isArray(v) ? v : [];
}

// 空数组也算「已初始化」：家长把礼物全删光了，不能下次进来又自动补回来
function hasGiftList(meta) {
  return !!(meta && Array.isArray(meta.gifts));
}

// 一次性种子：默认礼物 + 旧版本自定义礼物，写进 meta.gifts（不改原对象）
function seedGifts(meta) {
  const m = meta || {};
  const own = arr(m.customGifts)
    .filter((g) => g && g.id)
    .map((g) => Object.assign({}, g));
  return Object.assign({}, m, {
    gifts: DEFAULT_GIFTS.map((g) => Object.assign({}, g)).concat(own),
  });
}

// 组装商店列表：直接读 meta.gifts，并给每张卡算好 wanted 标记
function buildGiftList(meta) {
  const m = meta || {};
  const names = arr(m.wishes).map((w) => String((w && w.name) || "").trim());
  return arr(m.gifts)
    .filter((g) => g && g.id)
    .map((g) => Object.assign({}, g, { wanted: names.indexOf(String(g.name || "").trim()) >= 0 }));
}

// 真删一件礼物：返回新的 meta（不改原对象），其它字段原样保留
function deleteGift(meta, id) {
  const m = meta || {};
  if (!id) return Object.assign({}, m);
  return Object.assign({}, m, {
    gifts: arr(m.gifts).filter((g) => !g || g.id !== id),
  });
}

// 新增一件礼物：同样返回新的 meta
function addGift(meta, item) {
  const m = meta || {};
  if (!item || !item.id) return Object.assign({}, m);
  return Object.assign({}, m, { gifts: arr(m.gifts).concat([item]) });
}

// 编辑一件礼物：只覆盖指定 id 的字段，id 保持不变（心愿/兑换记录按 giftId 引用历史）。
// 其它礼物和 wishes/redeemed/stars 都不动，返回新的 meta。
function updateGift(meta, id, patch) {
  const m = meta || {};
  if (!id || !patch) return Object.assign({}, m);
  return Object.assign({}, m, {
    gifts: arr(m.gifts).map((g) =>
      g && g.id === id ? Object.assign({}, g, patch, { id: g.id }) : g
    ),
  });
}

module.exports = {
  DEFAULT_GIFTS,
  hasGiftList,
  seedGifts,
  buildGiftList,
  deleteGift,
  addGift,
  updateGift,
};
