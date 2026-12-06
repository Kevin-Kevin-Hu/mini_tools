// ============================================================
// 目标树进度计算（纯逻辑，无 DOM / 无 wx / 无 IO，可直接单测）
//
// 模型：goals 是一棵自引用树（parent_id），任务通过 task.goal_id 挂到目标上。
// 完成度**永不落库**，全部现算 —— 打卡 / 改权重 / 删任务都会立刻反映到整棵树。
//
// 三条进度规则（2026-11-16 用户拍板）：
//   1) 有子目标：Σ(子进度 × 子权重) ÷ Σ子权重，忽略自己身上的任务
//   2) 无子目标、有任务：已完成任务数 ÷ 固定分母
//      分母 = target_count（>0）否则「当前关联任务数」
//      —— 固定分母是为了让习惯型目标（每天新增任务）的进度不漂移，
//         同时也堵住「删掉没做的任务 → 分母变小 → 进度虚涨」的漏洞
//   3) 都没任务：manual_pct（家长手动拖）。manual 模式残留在已拆任务的目标上时，
//      一律以任务为准 —— 否则早期拖过滑块的目标会把真实进度永久压成 0%（2026-12-02 修复）
//
// 权重是**相对整数**（UI 限定 1~10），不要求凑 100；显示时归一化成占比。
//
// 层级 / 移动 / 徽章 / 名字映射在 goalRelate.js，日期小工具在 goalDate.js；
// 这里统一 re-export，页面与单测仍然只用 goalTree 一个入口。
// ============================================================

const { dateMs, num, clamp, todayStr, daysBetween } = require("./goalDate");
const relate = require("./goalRelate");

const MAX_DEPTH = relate.MAX_DEPTH;

// 完成判定：三态 status 优先，兼容只有 done 影子字段的老数据
function isDone(t) {
  return !!t && (t.status === "done" || !!t.done);
}

// 只有真正的「任务」计入目标进度；休息/用餐即使误挂了 goal_id 也不算
function countsForGoal(t) {
  return !!t && (t.kind || "task") === "task";
}

// 关联任务统计。total 是**现存**任务数，仅在 target_count 未设定时充当分母。
function taskStats(tasks) {
  const list = (tasks || []).filter(countsForGoal);
  let done = 0;
  list.forEach((t) => {
    if (isDone(t)) done += 1;
  });
  return { total: list.length, done };
}

// 权重兜底到 1~99：0/负数/NaN 一律按 1，避免整层权重和为零导致除零
function weightOf(g) {
  return clamp(Math.round(num(g && g.weight, 1)), 1, 99);
}

// 叶子目标进度（0~100 整数）
function leafPct(goal, stats) {
  if (!goal) return 0;
  if (goal.status === "done") return 100;
  const manual = clamp(Math.round(num(goal.manual_pct, 0)), 0, 100);
  const total = num(stats && stats.total, 0);
  const done = num(stats && stats.done, 0);
  // 手动进度只在「还没拆任务」时才有意义。一旦挂了任务，真实完成数优先，
  // 否则旧数据里残留的 progress_mode=manual 会把任务进度永久压成 manual_pct（常见是 0%）。
  if (goal.progress_mode === "manual" && total <= 0) return manual;
  const target = Math.max(0, Math.round(num(goal.target_count, 0)));
  const denom = target > 0 ? target : total;
  if (denom <= 0) return manual;
  // done 可能超过 target（任务拆多了）：按 100% 封顶，不显示 120%
  return clamp(Math.round((done / denom) * 100), 0, 100);
}

// 父目标进度：子目标按权重加权；archived 的子目标不参与
function weightedPct(children) {
  const alive = (children || []).filter((c) => c && c.status !== "archived");
  if (!alive.length) return null;
  let sum = 0;
  let wsum = 0;
  alive.forEach((c) => {
    const w = weightOf(c);
    sum += num(c.pct, 0) * w;
    wsum += w;
  });
  if (wsum <= 0) return 0;
  return clamp(Math.round(sum / wsum), 0, 100);
}

// 归一化占比（显示用）：「权重 5 → 占 50%」
function weightShares(children) {
  const alive = (children || []).filter((c) => c && c.status !== "archived");
  let wsum = 0;
  alive.forEach((c) => {
    wsum += weightOf(c);
  });
  return alive.map((c) => ({
    id: c.id,
    weight: weightOf(c),
    share: wsum > 0 ? Math.round((weightOf(c) / wsum) * 100) : 0,
  }));
}

// 节奏：时间过了多少 vs 进度走了多少。差 ±15% 以上才算超前/落后。
// 这是「这个目标现在危不危险」的唯一判断依据，纯派生、不落库。
function pace(goal, today) {
  if (!goal) return { timePct: null, diff: null, state: "none", label: "" };
  const start = goal.start_date;
  const due = goal.due_date;
  const s = dateMs(start);
  const e = dateMs(due);
  const t = dateMs(today || todayStr());
  if (s == null || e == null || t == null || e <= s) {
    return { timePct: null, diff: null, state: "none", label: "" };
  }
  const timePct = clamp(Math.round(((t - s) / (e - s)) * 100), 0, 100);
  const diff = Math.round(num(goal.pct, 0) - timePct);
  let state = "on";
  if (diff >= 15) state = "ahead";
  else if (diff <= -15) state = "behind";
  return { timePct, diff, state, label: paceLabel(state, diff) };
}

function paceLabel(state, diff) {
  if (state === "ahead") return `超前 ${Math.abs(diff)}%`;
  if (state === "behind") return `落后 ${Math.abs(diff)}%`;
  if (state === "on") return "按节奏";
  return "";
}

// 截止倒计时文案（仅未完成目标显示）
function dueLabel(goal, today) {
  if (!goal || goal.status === "done") return "";
  const d = daysBetween(today || todayStr(), goal.due_date);
  if (d == null) return "";
  if (d > 0) return `还剩 ${d} 天`;
  if (d === 0) return "今天截止";
  return `逾期 ${-d} 天`;
}

// 最近一条任务的排期日（无则空串）
function latestPlanDate(tasks) {
  let latest = "";
  (tasks || []).forEach((x) => {
    const d = String((x && x.plan_date) || "");
    if (dateMs(d) != null && d > latest) latest = d;
  });
  return latest;
}

// 陈旧度：这棵树多久没动静了。
// tasks 传「该目标作用域」的任务（父目标要传整棵子树的，否则会误报很久没动）。
function staleDays(goal, tasks, today) {
  if (!goal) return null;
  const t = today || todayStr();
  let base = latestPlanDate(tasks);
  if (!base) {
    const created = String(goal.created_at || "").slice(0, 10);
    base = dateMs(created) != null ? created : "";
  }
  if (!base) return null;
  const d = daysBetween(base, t);
  return d == null ? null : Math.max(0, d);
}

// 习惯型目标显示「8/30 次」而不是「27%」—— 次数不会让人误以为受挫
function progressText(goal, stats) {
  if (!goal) return "0%";
  const target = Math.max(0, Math.round(num(goal.target_count, 0)));
  const total = num(stats && stats.total, 0);
  // 与 leafPct 同一条规则：有任务就用次数显示，残留的 manual 模式不挡路
  if (target > 0 && (goal.progress_mode !== "manual" || total > 0)) {
    return `${Math.min(num(stats && stats.done, 0), target)}/${target} 次`;
  }
  return `${Math.round(num(goal.pct, 0))}%`;
}

// 下一步：最早的未完成任务。目标页顶部固定显示这一条，
// 避免用户面对一堆百分比不知道动手做什么。
function nextAction(tasks) {
  const pending = (tasks || []).filter((t) => countsForGoal(t) && !isDone(t));
  if (!pending.length) return null;
  pending.sort((a, b) => {
    const da = String(a.plan_date || "9999-99-99");
    const db = String(b.plan_date || "9999-99-99");
    if (da !== db) return da < db ? -1 : 1;
    return num(a.ord, 0) - num(b.ord, 0);
  });
  return pending[0];
}

// 扁平任务按目标 id 分组
function groupTasksByGoal(tasks) {
  const map = {};
  (tasks || []).forEach((t) => {
    if (!t || !t.goal_id) return;
    (map[t.goal_id] = map[t.goal_id] || []).push(t);
  });
  return map;
}

// 按排期日分组（详情页的任务区）。日期升序，无日期的排最后。
function groupTasksByDate(tasks) {
  const map = {};
  const keys = [];
  (tasks || []).forEach((t) => {
    const d = String(t && t.plan_date ? t.plan_date : "");
    if (!map[d]) {
      map[d] = [];
      keys.push(d);
    }
    map[d].push(t);
  });
  keys.sort((a, b) => {
    if (!a) return 1;
    if (!b) return -1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return keys.map((d) => {
    const list = map[d].slice().sort((x, y) => num(x.ord, 0) - num(y.ord, 0));
    const stats = taskStats(list);
    return { date: d, tasks: list, done: stats.done, total: stats.total };
  });
}

// 建树 + 进度上卷。返回一级目标数组（孤儿节点也算根，脏数据不会消失）。
// 每个节点补齐页面直接可用的展示字段，WXML 里不再做计算。
function buildTree(goals, tasks, today) {
  const day = today || todayStr();
  const byGoal = groupTasksByGoal(tasks);
  const nodes = (goals || []).map((g) => {
    const t = byGoal[g.id] || [];
    return Object.assign({}, g, {
      children: [],
      tasks: t,
      stats: taskStats(t),
      pct: 0,
      depth: 0,
      isParent: false,
      nextTask: nextAction(t),
    });
  });

  const index = {};
  nodes.forEach((g) => {
    if (g.id) index[g.id] = g;
  });

  const roots = [];
  nodes.forEach((g) => {
    const p = g.parent_id && index[g.parent_id];
    if (p && p !== g) p.children.push(g);
    else roots.push(g);
  });

  // 注意别写成 `a-b || x<y ? -1 : 1`：`||` 优先级高于三元，会把所有非零差值都判成 -1
  const byOrd = (a, b) => {
    const d = num(a.ord, 0) - num(b.ord, 0);
    if (d) return d;
    return String(a.id) < String(b.id) ? -1 : 1;
  };
  roots.sort(byOrd);
  nodes.forEach((g) => g.children.sort(byOrd));

  // 后序：先算子树，再算自己。guard 兜底，脏数据成环时不至于栈溢出
  // （成环的节点进不了 roots，走不到这里；这里只防超长链）。
  // scopeByGoal 记录每个节点「整棵子树」的任务，父目标的陈旧度要靠它判断，
  // 否则会出现「子目标天天在打卡、父目标显示 30 天没动」。
  const scopeByGoal = {};
  const visit = (g, depth, guard) => {
    if (guard > 64) return 0;
    g.depth = depth;
    let scope = g.tasks;
    if (g.children.length) {
      let acc = g.tasks.slice();
      g.children.forEach((c) => {
        visit(c, depth + 1, guard + 1);
        acc = acc.concat(scopeByGoal[c.id] || []);
      });
      scope = acc;
      const w = weightedPct(g.children);
      g.pct = g.status === "done" ? 100 : w == null ? leafPct(g, g.stats) : w;
      g.isParent = true;
    } else {
      g.pct = leafPct(g, g.stats);
      g.isParent = false;
    }
    scopeByGoal[g.id] = scope;
    g.pctText = progressText(g, g.stats);
    g.pace = pace(g, day);
    g.dueText = dueLabel(g, day);
    g.stale = staleDays(g, scope, day);
    g.staleLabel = g.stale != null && g.stale >= 7 && g.status === "active" ? `${g.stale} 天没动了` : "";
    g.weightText = `权重 ${weightOf(g)}`;
    g.childCount = g.children.length;
    g.taskCount = g.stats.total;
    g.doneCount = g.stats.done;
    g.icon = g.icon || "🎯";
    g.hasChildren = g.children.length > 0;
    return g.pct;
  };
  roots.forEach((r) => visit(r, 1, 0));

  // 子目标的归一化占比（父节点上带一份，详情页直接渲染）
  nodes.forEach((g) => {
    if (!g.hasChildren) return;
    const shares = weightShares(g.children);
    const map = {};
    shares.forEach((s) => {
      map[s.id] = s.share;
    });
    g.children.forEach((c) => {
      c.shareText = `占 ${map[c.id] || 0}%`;
    });
  });

  return roots;
}

// 整棵森林的总体进度：一级目标按权重加权（默认权重都是 1 → 等同平均）
function overallPct(roots) {
  return weightedPct(roots) || 0;
}

module.exports = {
  MAX_DEPTH,
  dateMs,
  todayStr,
  daysBetween,
  isDone,
  countsForGoal,
  taskStats,
  weightOf,
  leafPct,
  weightedPct,
  weightShares,
  pace,
  dueLabel,
  staleDays,
  progressText,
  nextAction,
  groupTasksByGoal,
  groupTasksByDate,
  buildTree,
  overallPct,
  // 树形关系 / 徽章 / 名字映射（实现在 goalRelate.js，这里统一出口）
  partitionDone: relate.partitionDone,
  depthOf: relate.depthOf,
  subtreeHeight: relate.subtreeHeight,
  canReparent: relate.canReparent,
  reparentOptions: relate.reparentOptions,
  badgeOf: relate.badgeOf,
  addBadge: relate.addBadge,
  hasBadge: relate.hasBadge,
  titleMap: relate.titleMap,
  labelOf: relate.labelOf,
};
