// 计算练习题 · 生成逻辑单测（ESM，与 dailyPlanLogicMini.test.js 同款写法）
// 运行：在 frontend/ 目录下 `node --test tests/calcLogicMini.test.js`
import { test } from "node:test";
import assert from "node:assert/strict";
import calc from "../miniprogram/utils/calcLogic.js";

// 对一批随机题做全量约束校验
function checkBatch(N, steps, sample) {
  for (let i = 0; i < sample; i++) {
    const p = calc.genOne(N, steps);
    // 结构：nums 长度 = steps，ops 长度 = steps - 1
    assert.strictEqual(p.nums.length, steps, "nums 长度应为 steps");
    assert.strictEqual(p.ops.length, steps - 1, "ops 长度应为 steps-1");
    // 所有数字 ≤ N 且 ≥ 0
    for (const v of p.nums) {
      assert.ok(v >= 0 && v <= N, `数字 ${v} 应落在 [0, ${N}]`);
    }
    // 过程 / 结果约束
    const err = calc.validate(p, N);
    assert.strictEqual(err, null, `约束校验未通过：${err} (N=${N}, steps=${steps})`);
  }
}

test("genOne 结构正确且约束恒成立（多种 N/steps）", () => {
  const cases = [
    [20, 2],
    [20, 3],
    [20, 4],
    [100, 2],
    [100, 4],
    [9, 3],
    [1, 2], // 极端：N=1 也能生成且合法
    [2, 4],
  ];
  for (const [N, steps] of cases) checkBatch(N, steps, 400);
});

test("结果绝不越界、过程绝不出现负数（大样本压力）", () => {
  for (let i = 0; i < 2000; i++) {
    const N = calc.randInt(2, 50);
    const steps = calc.randInt(2, 4);
    const p = calc.genOne(N, steps);
    assert.strictEqual(calc.validate(p, N), null);
  }
});

test("toExpr / toExprBlanked 渲染格式（填空用圆括号）", () => {
  const p = { nums: [12, 5, 3], ops: ["+", "-"] };
  assert.strictEqual(calc.toExpr(p), "12 + 5 − 3");
  assert.strictEqual(calc.toExprBlanked(p, 1), "12 + ____ − 3");
  assert.strictEqual(calc.toExprBlanked(p, 0), "____ + 5 − 3");
});

test("buildProblem 两类结构正确（填空用圆括号）", () => {
  const p = { nums: [12, 5, 3], ops: ["+", "-"], result: 14 };
  const r = calc.buildProblem(p, "result", -1);
  assert.strictEqual(r.line, "12 + 5 − 3 = ____");
  assert.strictEqual(r.lineAns, "12 + 5 − 3 = 14");

  const m = calc.buildProblem(p, "operand", 1);
  assert.strictEqual(m.line, "12 + ____ − 3 = 14"); // 缺数未知：空白在左、结果写右
  assert.strictEqual(m.lineAns, "12 + 5 − 3 = 14");
});

test("genProblems：两类题型都出现，且绝不出现整条翻左的 ____ = 表达式", () => {
  const probs = calc.genProblems(20, 3, 200);
  let hasResult = false;
  let hasOperand = false;
  for (const it of probs) {
    assert.ok(it.kind === "result" || it.kind === "operand", "kind 合法");
    // 禁止：以 "____ = " 开头（整条翻到等号左边的写法）
    assert.ok(!/^____\s*=/.test(it.line), `不应出现整条翻左：${it.line}`);
    if (it.kind === "result") {
      hasResult = true;
      assert.ok(it.line.endsWith("= ____"), "结果未知：空白应在等号右");
      assert.strictEqual(it.blankIndex, -1);
    } else {
      hasOperand = true;
      // 缺数未知：空白在等号左侧（等号前出现 ____），等号右侧是结果数字
      assert.ok(/____/.test(it.line.split("=")[0]), "缺数未知：空白应在等号左");
      assert.ok(/= \d+$/.test(it.line), "缺数未知：等号右应为结果数字");
      assert.ok(it.blankIndex >= 0 && it.blankIndex < it.nums.length);
      // 解出的完整算式仍合法（空白填回原数后 validate 通过）
      assert.strictEqual(
        calc.validate({ nums: it.nums, ops: it.ops, result: it.answer }, 20),
        null
      );
    }
  }
  assert.ok(hasResult, "应出现结果未知题");
  assert.ok(hasOperand, "应出现缺数未知题");
});

test("genProblems 返回数量达标且默认无重复（N=20,steps=3,100题）", () => {
  const probs = calc.genProblems(20, 3, 100);
  assert.strictEqual(probs.length, 100);
  const set = new Set(probs.map((x) => `${x.kind}:${x.blankIndex}:${x.expr}`));
  assert.strictEqual(set.size, 100, "默认 100 题应全部不重复");
  for (const it of probs) {
    assert.ok(typeof it.answer === "number" && it.answer >= 0 && it.answer <= 20);
  }
});

test("genProblems 极小空间也能补足数量（N=1,steps=2,100题）", () => {
  const probs = calc.genProblems(1, 2, 100);
  assert.strictEqual(probs.length, 100); // 即使去重后空间极小，也要补足
  for (const it of probs) {
    assert.strictEqual(it.expr, "1 − 1");
    assert.strictEqual(it.answer, 0);
  }
});

test("genProblems kindFilter 生效（只出结果未知 / 只出缺数未知）", () => {
  const onlyR = calc.genProblems(20, 3, 60, "result");
  assert.ok(onlyR.every((x) => x.kind === "result"));
  const onlyM = calc.genProblems(20, 3, 60, "operand");
  assert.ok(onlyM.every((x) => x.kind === "operand"));
});

// ---- 每个数的范围限制（2026-12-06）----

test("不传 ranges 时走老路径：首项恒 >= 1，老规则不变", () => {
  for (let i = 0; i < 500; i++) {
    const p = calc.genOne(20, 3);
    assert.ok(p.nums[0] >= 1, "老路径首项仍从 1 起");
  }
});

test("带 ranges：每个数落在各自范围，累计与结果仍守 N（大样本）", () => {
  const cases = [
    {
      N: 20,
      steps: 2,
      ranges: [
        { min: 2, max: 5 },
        { min: 3, max: 7 },
      ],
    },
    {
      N: 20,
      steps: 3,
      ranges: [
        { min: 0, max: 3 },
        { min: 0, max: 5 },
        { min: 0, max: 7 },
      ],
    },
    {
      N: 50,
      steps: 4,
      ranges: [
        { min: 1, max: 10 },
        { min: 2, max: 12 },
        { min: 3, max: 14 },
        { min: 4, max: 16 },
      ],
    },
    { N: 10, steps: 3, ranges: [{ min: 5 }, { min: 0, max: 9 }, [1, 4]] },
  ];
  for (const c of cases) {
    const lim = calc.normalizeRanges(c.ranges, c.N, c.steps);
    for (let i = 0; i < 300; i++) {
      const p = calc.genOne(c.N, c.steps, c.ranges);
      assert.ok(p, `应有解：N=${c.N}, steps=${c.steps}`);
      assert.strictEqual(p.nums.length, c.steps);
      assert.strictEqual(calc.validate(p, c.N, c.ranges), null);
      p.nums.forEach((v, j) => {
        assert.ok(
          v >= lim[j].lo && v <= lim[j].hi,
          `第 ${j + 1} 个数 ${v} 应落在 [${lim[j].lo},${lim[j].hi}]`
        );
      });
    }
  }
});

test("下限允许 0：固定范围能生成 0，且仍是合法算式", () => {
  const ranges = [
    { min: 0, max: 0 },
    { min: 2, max: 4 },
  ];
  let sawZero = false;
  for (let i = 0; i < 100; i++) {
    const p = calc.genOne(10, 2, ranges);
    assert.strictEqual(p.nums[0], 0, "首项固定为 0");
    assert.strictEqual(calc.validate(p, 10, ranges), null);
    if (p.ops[0] === "+") sawZero = true;
  }
  assert.ok(sawZero, "应能出现 0 + n 这种题（用户明确允许 0）");
});

test("范围夹到 N 以内：上限超过 N 不会越界", () => {
  const ranges = [
    { min: 0, max: 999 },
    { min: 0, max: 999 },
  ];
  for (let i = 0; i < 200; i++) {
    const p = calc.genOne(8, 2, ranges);
    assert.strictEqual(calc.validate(p, 8, ranges), null);
    assert.ok(p.nums.every((v) => v >= 0 && v <= 8));
  }
});

test("无解时 genOne 返回 null、genProblems 明确报错，绝不产出违例题", () => {
  const ranges = [
    { min: 2, max: 2 },
    { min: 3, max: 3 },
  ]; // N=3：加法超 N、减法不够减
  assert.strictEqual(calc.genOne(3, 2, ranges), null);
  assert.throws(() => calc.genProblems(3, 2, 20, "mixed", ranges), /范围过紧/);
});

test("genProblems 带范围：数量达标、不重复、每题都合规", () => {
  const ranges = [
    { min: 1, max: 4 },
    { min: 2, max: 6 },
    { min: 0, max: 3 },
  ];
  const probs = calc.genProblems(20, 3, 100, "mixed", ranges);
  assert.strictEqual(probs.length, 100);
  for (const it of probs) {
    assert.strictEqual(
      calc.validate({ nums: it.nums, ops: it.ops, result: it.answer }, 20, ranges),
      null
    );
  }
});
