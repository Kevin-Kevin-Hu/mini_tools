// 任务排序契约（2026-12-20，最终抽象版）：
//   排序逻辑全在服务端 reorder_task；前端零感知，写成功后重拉拿服务端 ord 顺序。
//   核心规则：除人工拖动外，任何状态变更都把变更对象插到「变更后状态组的第一位」，
//   只看状态是否变化（IS DISTINCT FROM），不枚举转换；插入点由 GROUP_ORDER 数组算秩得出。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const MP = path.join(ROOT, "miniprogram");
const sql = fs.readFileSync(path.join(ROOT, "..", "scripts", "mp_task_reorder.sql"), "utf8");
const src = (p) => fs.readFileSync(path.join(MP, p), "utf8");

test("服务端有统一 reorder_task 函数，接收变更后状态与变更对象", () => {
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.reorder_task\(/, "要有统一挪位函数");
  assert.match(
    sql,
    /p_child_id\s+text[\s\S]*?p_plan_date\s+text[\s\S]*?p_tid\s+text[\s\S]*?p_target_status\s+text/,
    "函数要接收孩子/日期/任务 id/变更后状态"
  );
  // 组顺序只在一处定义，完全抽象
  assert.match(
    sql,
    /GROUP_ORDER text\[\] := ARRAY\['running', 'pending', 'done'\]/,
    "组顺序数组是唯一枚举点"
  );
});

test("挪位只改 ord、重编号 0..n-1，其余任务相对顺序不动", () => {
  assert.match(sql, /FOR UPDATE/, "并发挪位要行锁串行");
  assert.match(sql, /v_rest_tids := array_append/, "摘出被挪任务后其余保持原序");
  assert.match(sql, /ord = v_i - 1/, "整体重编号 ord 从 0 开始");
  assert.match(sql, /UPDATE public\.task_items SET ord = v_i - 1/, "挪位只写 ord");
});

test("抽象插入点：第一个秩 ≥ 目标秩的任务之前，没有就末尾", () => {
  assert.match(sql, /array_position\(GROUP_ORDER, p_target_status\)/, "目标秩由数组求出");
  assert.match(
    sql,
    /COALESCE\(array_position\(GROUP_ORDER, v_rest_st\[v_i\]\), 0\) >= v_target_rank/,
    "插入点用秩比较，不枚举状态"
  );
  assert.match(sql, /v_ins := v_m \+ 1/, "没有更靠后任务就插末尾");
  // 不得再出现旧的事件类型枚举
  assert.ok(!/v_move_type := 'start'/.test(sql), "不再枚举 start 事件");
  assert.ok(!/p_event_type =/.test(sql), "不再有 p_event_type 参数");
});

test("改奖励/补录时间状态不变，绝不触发挪位", () => {
  assert.match(sql, /v_old_st IS DISTINCT FROM v_new_st/, "只在状态真变化时归位");
  // 幂等：重复事件直接返回，不重复挪位
  assert.match(sql, /WHERE id = p_event_id[\s\S]*?'applied', false/, "幂等事件不重复处理");
});

test("save_task_items 保留额度门禁，且只对新增行按其状态归位", () => {
  assert.match(sql, /public\.quota_consume\(v_family, 'task'/, "额度门禁不能丢");
  assert.match(
    sql,
    /IF NOT EXISTS \([\s\S]*?AND ti\.tid = r\.tid[\s\S]*?\) THEN[\s\S]*?array_append\(v_new_tids/,
    "只收集真正新增的 tid"
  );
  assert.match(
    sql,
    /FOR v_i IN 1\.\.COALESCE\(array_length\(v_new_tids, 1\), 0\) LOOP[\s\S]*?reorder_task\(p_child_id, p_plan_date, v_new_tids\[v_i\], v_new_sts\[v_i\]\)/,
    "新增行按自身状态归位"
  );
});

test("apply_star_event 状态变化后按新状态自动调用 reorder_task", () => {
  assert.match(
    sql,
    /PERFORM public\.reorder_task\(p_child_id, p_plan_date, p_tid, v_new_st\)/,
    "事件函数内按变更后状态自动归位，前端不参与"
  );
});

test("重建 apply_star_event 不丢线上真实版的安全逻辑", () => {
  // 这两行在 pg_get_functiondef 回读的线上版里存在，但 mp_flat_plan.sql 里没有：
  // 漏掉 assert_child_access = 越权漏洞；漏掉 ledger_write = 加分全被触发器拒绝。
  assert.match(sql, /PERFORM public\.assert_child_access\(p_child_id, true\)/, "越权防护不能丢");
  assert.match(sql, /PERFORM set_config\('app\.ledger_write', '1', true\)/, "账本写入守卫不能丢");
});

test("前端不写任何排序比较器，顺序来自服务端 ord", () => {
  const timing = src("pages/dp-editor/dpTiming.js");
  const tasks = src("pages/dp-editor/dpTasks.js");
  // 渲染只 decorate，不 sort
  assert.ok(!/\.sort\(/.test(timing), "dpTiming 不得用 .sort 重排任务");
  assert.ok(!/\.sort\(/.test(tasks), "dpTasks 不得用 .sort 重排任务");
  // 加载仍按 ord 升序（读服务端顺序）
  const api = src("utils/api.js");
  assert.match(api, /\.order\("ord", \{ ascending: true \}\)/, "加载按 ord 升序");
});

test("成功重拉按需：只在 reloadOnSuccess 标记时拉，且排在队列内被 await", () => {
  const w = src("pages/dp-editor/dpWrite.js");
  assert.match(
    w,
    /if \(reloadOnSuccess\) await reload\(page, target\)/,
    "只有服务端会挪位的变更才成功重拉，省网络往返"
  );
  // 编辑已有任务 / 补录 / 改奖励 / 拖动 / 删除都不传 reloadOnSuccess
  const timing = src("pages/dp-editor/dpTiming.js");
  assert.match(
    timing,
    /const needReload = t\.status !== r\.task\.status/,
    "仅状态真变化才标记重拉"
  );
});

test("新建与复制标记成功重拉，人工拖动/删除重排不标记", () => {
  const tasks = src("pages/dp-editor/dpTasks.js");
  assert.match(
    tasks,
    /page\.persist\(page\.data\.tasks\.length - 1, true\)/,
    "新建单条落库标记重拉"
  );
  assert.match(tasks, /page\.persistOrder\(true\)/, "复制走新增行，标记重拉");
  // 拖动 / ↑↓ / 删除重排：persistOrder 不传参，尊重人工顺序
  const drag = src("pages/dp-editor/dpDrag.js");
  assert.match(drag, /page\.persistOrder\(\)/, "拖动不触发重拉");
  assert.ok(!/page\.persistOrder\(true\)/.test(drag), "拖动不能被服务端重排盖掉");
});

test("状态变更前端零感知：本地不写任务、不 refresh，靠重拉一次成型（防闪两条）", () => {
  const timing = src("pages/dp-editor/dpTiming.js");
  // needReload 为真时不能写本地 tasks：本地写入必须只在 !needReload 分支里
  const localWrite = /if \(!needReload\) \{\s*page\.setData\(\{\s*tasks:/;
  assert.match(timing, localWrite, "本地任务写入只能在补录(状态不变)分支");
  // needReload 之前（状态变更路径）不得写本地任务 / refresh：
  // refresh(page) 必须落在 if(!needReload) 块内，块外只能有 applyStarDelta(星星乐观)。
  const applyBody = timing.slice(
    timing.indexOf("function apply("),
    timing.indexOf("function onCardBtn(")
  );
  const beforeGuard = applyBody.slice(0, applyBody.indexOf("if (!needReload)"));
  assert.ok(!/refresh\(page\)/.test(beforeGuard), "状态变更走 RPC 前不得 refresh 本地视图");
  assert.ok(!/setData\(/.test(beforeGuard), "状态变更走 RPC 前不得写本地 tasks");

  // 浮层的三个状态变更操作改为关闭浮层，不再 sync 读旧 tasks
  const sheet = src("pages/dp-editor/dpSheet.js");
  for (const fn of ["finishDirect", "undoStart", "undoFinish"]) {
    const body = sheet.slice(
      sheet.indexOf(`function ${fn}(`),
      sheet.indexOf(`function ${fn}(`) + 260
    );
    assert.match(body, /closePanel\(page\)/, `${fn} 状态变更后关闭浮层`);
    assert.ok(!/sync\(page\)/.test(body), `${fn} 不得从旧 tasks sync 浮层`);
  }
});
