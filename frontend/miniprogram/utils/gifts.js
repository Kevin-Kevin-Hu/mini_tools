// 礼物清单是**家庭维度**的一份数据（family_gifts），不再存在 child_users.meta.gifts。
// 这里只放纯函数：默认种子 + 列表增删改 + 心愿 wanted 标记。
// 心愿 wishes / 兑换 redeemed 仍归孩子，存在 meta 里，本文件绝不碰 stars。
// 历史 giftId 引用靠 id 保持不变；同名合并后的旧 id 记在云端 data.former_ids。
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

// 去重键与 SQL 的 lower(btrim(name)) 对齐：前后端必须一致，否则会建出重名礼物
function nameKey(name) {
  return String(name || "").trim().toLowerCase();
}

function hasGiftList(list) {
  return Array.isArray(list);
}

// 家庭第一次打开礼物页时的种子（返回新对象，不暴露可变常量）
function initialGifts() {
  return DEFAULT_GIFTS.map((g) => Object.assign({}, g));
}

// 组装商店列表：只读数据，给每张卡算好 wanted 标记
function buildGiftList(list, wishes) {
  const names = arr(wishes).map((w) => String((w && w.name) || "").trim());
  return arr(list)
    .filter((g) => g && g.id)
    .map((g) =>
      Object.assign({}, g, {
        wanted: names.indexOf(String(g.name || "").trim()) >= 0,
      })
    );
}

// 以下三个函数都是「列表 → 新列表」，不改原数组/原对象，落库由 familyGiftsApi 负责
function deleteGift(list, id) {
  const copy = arr(list).map((g) => Object.assign({}, g));
  if (!id) return copy;
  return copy.filter((g) => !g || g.id !== id);
}

function addGift(list, item) {
  const copy = arr(list).map((g) => Object.assign({}, g));
  if (!item || !item.id) return copy;
  return copy.concat([Object.assign({}, item)]);
}

function updateGift(list, id, patch) {
  const copy = arr(list).map((g) => Object.assign({}, g));
  if (!id || !patch) return copy;
  return copy.map((g) =>
    g && g.id === id ? Object.assign({}, g, patch, { id: g.id }) : g
  );
}

module.exports = {
  DEFAULT_GIFTS,
  nameKey,
  hasGiftList,
  initialGifts,
  buildGiftList,
  deleteGift,
  addGift,
  updateGift,
};
