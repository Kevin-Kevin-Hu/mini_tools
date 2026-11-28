// 勋章（低年级场景）：预设目录只做一次性种子，之后增删改都落在 child_users.meta.medals。
// 目标通过 goals.data.medal 绑定一枚勋章的快照（id/name/icon）；
// 达成后孩子「手动领取」，领取记录写 meta.badges，按目标 id 幂等。
// 领取与完成解绑：标记完成不自动发勋章，孩子点「领取」才算数。
// 纯函数，不碰网络、不依赖小程序宿主，方便单测。
const PRESET_MEDALS = [
  { id: "read", name: "阅读之星", icon: "📖" },
  { id: "persist", name: "坚持达人", icon: "💪" },
  { id: "math", name: "数学小能手", icon: "🔢" },
  { id: "polite", name: "礼貌小天使", icon: "😊" },
  { id: "sport", name: "运动小健将", icon: "🏃" },
  { id: "poem", name: "古诗小达人", icon: "📜" },
  { id: "early", name: "早睡小标兵", icon: "🌙" },
  { id: "tidy", name: "整理小能手", icon: "🧹" },
];

function arr(v) {
  return Array.isArray(v) ? v : [];
}

// 空数组也算已初始化：家长把勋章全删光了，不能下次进来又自动补回来
function hasMedalList(meta) {
  return !!(meta && Array.isArray(meta.medals));
}

// 一次性种子：预设 + 旧版本自定义勋章，写进 meta.medals（不改原对象）
function seedMedals(meta) {
  const m = meta || {};
  const own = arr(m.customMedals)
    .filter((g) => g && g.id)
    .map((g) => Object.assign({}, g));
  return Object.assign({}, m, {
    medals: PRESET_MEDALS.map((g) => Object.assign({}, g)).concat(own),
  });
}

// 目录只读：直接读 meta.medals，预设不再参与渲染（跟礼物同一口径）
function buildMedalList(meta) {
  return arr(meta && meta.medals)
    .filter((g) => g && g.id)
    .map((g) => Object.assign({}, g));
}

function addMedal(meta, item) {
  const m = meta || {};
  if (!item || !item.id) return Object.assign({}, m);
  return Object.assign({}, m, { medals: arr(m.medals).concat([Object.assign({}, item)]) });
}

// 编辑勋章：只覆盖指定 id 的字段，id 保持不变（目标绑定与领取记录按 id 引用）
function updateMedal(meta, id, patch) {
  const m = meta || {};
  if (!id || !patch) return Object.assign({}, m);
  return Object.assign({}, m, {
    medals: arr(m.medals).map((g) =>
      g && g.id === id ? Object.assign({}, g, patch, { id: g.id }) : g
    ),
  });
}

// 真删勋章：不动目标的绑定快照和已领记录（历史不跟着下架消失）
function deleteMedal(meta, id) {
  const m = meta || {};
  if (!id) return Object.assign({}, m);
  return Object.assign({}, m, { medals: arr(m.medals).filter((g) => !g || g.id !== id) });
}

// 目标绑定用的快照：只存 id/name/icon，不存整条目录项
function bindMedal(medal) {
  if (!medal || !medal.id) return null;
  return {
    id: String(medal.id),
    name: String(medal.name || "勋章"),
    icon: String(medal.icon || "🏅"),
  };
}

// 领取记录：按目标 id 幂等（同一个目标重复点只留最新一条），新的在前，最多 50 条。
// badge 里存勋章快照 + 达成/领取日期，个人主页勋章墙直接用。
function claimBadge(list, goal, medal, date) {
  const arr0 = Array.isArray(list) ? list.slice() : [];
  if (!goal || !goal.id) return arr0;
  const snap = bindMedal(medal) || {
    id: String(goal.id),
    name: String(goal.title || "目标达成"),
    icon: "🏅",
  };
  const badge = Object.assign({}, snap, {
    goalId: String(goal.id),
    goalTitle: String(goal.title || ""),
    at: String(date || ""),
  });
  const rest = arr0.filter((b) => b && b.goalId !== badge.goalId && b.id !== badge.goalId);
  return [badge].concat(rest).slice(0, 50);
}

function hasBadge(list, goalId) {
  if (!goalId) return false;
  const id = String(goalId);
  return (Array.isArray(list) ? list : []).some((b) => b && (b.goalId === id || b.id === id));
}

// 勋章墙：已领的按 badges 排（新在前），未领的按目标绑定补占位。
// goals 传列表页那种带 data.medal 的目标；done 但没领 = 待领取占位。
function buildWall(meta, goals) {
  const badges = arr(meta && meta.badges).map((b) => Object.assign({}, b, { claimed: true }));
  const claimedIds = {};
  badges.forEach((b) => {
    if (b.goalId) claimedIds[String(b.goalId)] = true;
    if (b.id) claimedIds[String(b.id)] = true;
  });
  const pending = arr(goals)
    .filter((g) => g && g.data && g.data.medal && !claimedIds[String(g.id)])
    .map((g) =>
      Object.assign({}, bindMedal(g.data.medal), {
        goalId: String(g.id),
        goalTitle: String(g.title || ""),
        at: "",
        claimed: false,
      })
    );
  return badges.concat(pending);
}

module.exports = {
  PRESET_MEDALS,
  hasMedalList,
  seedMedals,
  buildMedalList,
  addMedal,
  updateMedal,
  deleteMedal,
  bindMedal,
  claimBadge,
  hasBadge,
  buildWall,
};
