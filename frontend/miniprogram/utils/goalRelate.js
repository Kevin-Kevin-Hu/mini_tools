// 目标之间的「关系」：层级深度、移动（防环 / 限深）、卡片分组、达成徽章、名字映射。
// 与进度计算（goalTree）分开：这一层只关心树形结构与展示标签，不碰百分比。
//
// 层级上限 MAX_DEPTH = 3：再深一层，权重就被稀释成「23% 的 40% 的 60%」，
// 没人看得懂，也没人维护。
const { num, todayStr } = require("./goalDate");

const MAX_DEPTH = 3;

// 目标深度（一级 = 1）。找不到返回 0。
function depthOf(goals, id) {
  const index = {};
  (goals || []).forEach((g) => {
    index[g.id] = g;
  });
  let cur = index[id];
  let d = 0;
  let guard = 0;
  while (cur && guard < 64) {
    d += 1;
    cur = cur.parent_id ? index[cur.parent_id] : null;
    guard += 1;
  }
  return d;
}

// 子树高度（自身算 1）。用于移动目标时判断会不会超过 MAX_DEPTH。
function subtreeHeight(goals, id) {
  const kids = {};
  (goals || []).forEach((g) => {
    if (g.parent_id) (kids[g.parent_id] = kids[g.parent_id] || []).push(g);
  });
  const walk = (gid, guard) => {
    if (guard > 64) return 0;
    const list = kids[gid] || [];
    if (!list.length) return 1;
    let max = 0;
    list.forEach((c) => {
      const h = walk(c.id, guard + 1);
      if (h > max) max = h;
    });
    return max + 1;
  };
  return walk(id, 0);
}

// 能否把 id 挂到 newParentId 底下（newParentId 为空 = 提升为一级目标）。
// 两道校验：不能挂到自己的子孙下（成环）、移动后总深度不能超过 MAX_DEPTH。
function canReparent(goals, id, newParentId) {
  if (!newParentId) return { ok: true, reason: "" };
  if (id === newParentId) return { ok: false, reason: "不能挂到自己下面" };
  const index = {};
  (goals || []).forEach((g) => {
    index[g.id] = g;
  });
  if (!index[newParentId]) return { ok: false, reason: "父目标不存在" };
  // 从目标父往上走，遇到自己说明新父在自己的子树里 → 会成环
  let cur = index[newParentId];
  let guard = 0;
  while (cur && guard < 64) {
    if (cur.parent_id === id) return { ok: false, reason: "不能挂到自己的子目标下面" };
    cur = cur.parent_id ? index[cur.parent_id] : null;
    guard += 1;
  }
  const newDepth = depthOf(goals, newParentId) + subtreeHeight(goals, id);
  if (newDepth > MAX_DEPTH) return { ok: false, reason: `最多 ${MAX_DEPTH} 层目标` };
  return { ok: true, reason: "" };
}

// 移动目标时可选的新父目标。返回全量候选（含不可选原因），
// UI 只渲染 ok 的那些：小程序 showActionSheet 没有 disabled 选项。
function reparentOptions(goals, id) {
  const list = goals || [];
  const goal = list.filter((g) => g && g.id === id)[0];
  if (!goal) return [];
  const out = [];
  list
    .slice()
    .sort((a, b) => depthOf(list, a.id) - depthOf(list, b.id) || num(a.ord, 0) - num(b.ord, 0))
    .forEach((g) => {
      if (!g || !g.id || g.id === id) return;
      const r = canReparent(list, id, g.id);
      const d = depthOf(list, g.id);
      out.push({
        id: g.id,
        title: String(g.title || "未命名目标"),
        depth: d,
        current: goal.parent_id === g.id,
        ok: r.ok,
        reason: r.ok ? "" : r.reason,
        // actionSheet 只有一行文字：层级用缩进表示（深度 1 不缩进）
        text: `${"　".repeat(Math.max(0, d - 1))}${g.title || "未命名目标"}`,
      });
    });
  return out;
}

// 已完成的目标单独收在列表底部，不跟进行中的混在一起
// （done 与 archived 都视为「不再需要盯」）。
function partitionDone(roots) {
  const active = [];
  const done = [];
  (roots || []).forEach((r) => {
    if (r && (r.status === "done" || r.status === "archived")) done.push(r);
    else active.push(r);
  });
  return { active, done };
}

// 目标达成徽章：只做仪式感，不发星星。
// 目标奖励会与「每条任务发星」叠加，既造成积分通胀，也让孩子开始挑容易的任务凑数。
// 存 child_users.meta.badges，不新建表。
function badgeOf(goal, date) {
  if (!goal || !goal.id) return null;
  return {
    id: goal.id,
    title: String(goal.title || "目标达成"),
    icon: goal.icon || "🏅",
    at: String(date || todayStr()),
  };
}

// 追加徽章：按目标 id 幂等（重复点「标记完成」不会刷出一串重复徽章），
// 新的在前，最多留 50 枚（meta 是单行 jsonb，不能无限长）。
function addBadge(list, badge) {
  const arr = Array.isArray(list) ? list.slice() : [];
  if (!badge || !badge.id) return arr;
  const rest = arr.filter((b) => b && b.id !== badge.id);
  return [badge].concat(rest).slice(0, 50);
}

function hasBadge(list, id) {
  return (Array.isArray(list) ? list : []).some((b) => b && b.id === id);
}

// goal_id → 目标名。任务卡上显示「🎯 应用题突破」，删任务时提示影响哪个目标。
function titleMap(goals) {
  const map = {};
  (goals || []).forEach((g) => {
    if (g && g.id) map[g.id] = String(g.title || "").trim();
  });
  return map;
}

function labelOf(map, goalId) {
  if (!goalId || !map) return "";
  return map[goalId] || "";
}

module.exports = {
  MAX_DEPTH,
  depthOf,
  subtreeHeight,
  canReparent,
  reparentOptions,
  partitionDone,
  badgeOf,
  addBadge,
  hasBadge,
  titleMap,
  labelOf,
};
