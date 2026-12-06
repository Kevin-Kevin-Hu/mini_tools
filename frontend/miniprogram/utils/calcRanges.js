// 计算练习题 · 「每个数的范围」设置区纯逻辑（无 wx / DOM 依赖，可单测）
// 范围行用字符串存输入框内容（空串可编辑），生成题目时再统一归一化。
const { clamp } = require("./calcLogic");

const DEFAULT_MIN = 1;

function clampInt(text, lo, hi, fallback) {
  if (text === "" || text === null || text === undefined) return fallback;
  const v = Math.floor(Number(text));
  if (!Number.isFinite(v)) return fallback;
  return clamp(v, lo, hi);
}

function newRow(n) {
  return { min: String(DEFAULT_MIN), max: String(n), maxTouched: false };
}

function normN(N) {
  return Math.max(1, Math.floor(N) || 20);
}

function normSteps(steps) {
  return clamp(Math.floor(steps) || 3, 2, 8);
}

// 默认：每个数 [1, N]，与老规则等价（开关默认开也不会改变原有题面）
function defaultRows(N, steps) {
  const n = normN(N);
  const k = normSteps(steps);
  const out = [];
  for (let i = 0; i < k; i++) out.push(newRow(n));
  return out;
}

// 步骤切换：行数跟着变，已有行保留；新增行给默认值
function resizeRows(rows, steps, N) {
  const src = Array.isArray(rows) ? rows : [];
  const k = normSteps(steps);
  const out = [];
  for (let i = 0; i < k; i++) out.push(src[i] ? { ...src[i] } : newRow(normN(N)));
  return out;
}

// N 变化：未手改上限的行跟随 N；手改过的保留并夹到 [下限, N]
function syncRowsToN(rows, N) {
  const n = normN(N);
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const lo = clampInt(r.min, 0, n, 0);
    const hi = r.maxTouched ? clampInt(r.max, lo, n, n) : n;
    return { ...r, min: String(lo), max: String(hi) };
  });
}

// 编辑某一行某个字段；上限一经手改就不再跟随 N
function setRowField(rows, index, field, value) {
  const out = (Array.isArray(rows) ? rows : []).map((r) => ({ ...r }));
  if (!out[index] || (field !== "min" && field !== "max")) return out;
  out[index][field] = String(value);
  if (field === "max") out[index].maxTouched = true;
  return out;
}

// 转成生成层接受的 ranges。空串下限 → 0（用户明确允许 0）；空串上限 → N。
function rowsToRanges(rows, N) {
  const n = normN(N);
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const lo = clampInt(r.min, 0, n, 0);
    const hi = clampInt(r.max, 0, n, n);
    return { min: lo, max: Math.max(hi, lo) };
  });
}

module.exports = {
  clampInt,
  defaultRows,
  resizeRows,
  syncRowsToN,
  setRowField,
  rowsToRanges,
};
