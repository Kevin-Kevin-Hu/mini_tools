// 目标「计划做多少次」的预置选项：点选而非手输数字。
// 0 = 不限（按实际关联任务数算分母），其余为固定分母（习惯型目标不越做百分比越低）。
const COUNT_PRESETS = [10, 20, 30, 50, 100];

function norm(v) {
  const n = Math.round(Number(v) || 0);
  return n > 0 ? n : 0;
}

// 渲染用选项：首项是「不限」，后面是预置数字，on 标记当前选中
function options(current) {
  const n = norm(current);
  return [{ value: 0, label: "不限", on: n === 0 }].concat(
    COUNT_PRESETS.map((v) => ({ value: v, label: String(v), on: n === v }))
  );
}

// 点某个值：再点当前已选中的就取消回「不限」（0）
function pick(current, value) {
  const n = norm(current);
  const v = norm(value);
  return n === v ? 0 : v;
}

module.exports = { COUNT_PRESETS, norm, options, pick };
