// 任务排序契约（2026-12-20）：
//   排序逻辑全在服务端 reorder_task；前端零感知，写成功后重拉拿服务端 ord 顺序。
//   本文件锁三条护栏：SQL 脚本存在且触发条件正确；前端不写排序比较器；成功重拉在队列内。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const MP = path.join(ROOT, "miniprogram");
const sql = fs.readFileSync(path.join(ROOT, "..", "scripts", "mp_task_reorder.sql"), "utf8");
const src = (p) => fs.readFileSync(path.join(MP, p), "utf8");

test("服务端有统一 reorder_task 函数，接收变更类型与变更对象", () => {
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.reorder_task\(/, "要有统一挪位函数");
  assert.match(
    sql,
    /p_child_id\s+text[\s\S]*?p_plan_date\s+text[\s\S]*?p_tid\s+text[\s\S]*?p_event_type\s+text/,
    "函数要接收孩子/日期/任务 id/事件类型"
  );
  for (const ev of ["start", "finish", "undo_start", "undo_finish", "create"]) {
    assert.ok(sql.includes(`'${ev}'`), `事件类型 ${ev} 要在白名单内`);
  }
});

test("挪位只改 ord、重编号 0..n-1，其余任务相对顺序不动", () => {
  assert.match(sql, /FOR UPDATE/, "并发挪位要行锁串行");
  assert.match(sql, /v_rest_tids := array_append/, "摘出被挪任务后其余保持原序");
  assert.match(sql, /ord = v_i - 1/, "整体重编号 ord 从 0 开始");
  // 只 UPDATE ord，不写 status / started_at（状态由调用方负责）
  assert.match(sql, /UPDATE public\.task_items SET ord = v_i - 1/, "挪位只写 ord");
});

test("三段归位：start 置顶，finish/undo/create 插到第一个 done 之前", () => {
  assert.match(sql, /p_event_type = 'start'[\s\S]*?v_ins := 1/, "进行中置顶");
  assert.match(sql, /v_rest_st\[v_i\] = 'done'[\s\S]*?v_ins := v_i/, "其余插到第一个已完成之前");
});

test("改奖励/补录时间状态不变，绝不触发挪位", () => {
  assert.match(sql, /v_old_st IS DISTINCT FROM v_new_st/, "只在状态真变化时判事件");
  assert.match(sql, /v_old_st = 'pending' AND v_new_st = 'running'\s+THEN v_move_type := 'start'/);
  assert.match(sql, /v_old_st = 'running' AND v_new_st = 'done'\s+THEN v_move_type := 'finish'/);
  assert.match(
    sql,
    /v_old_st = 'done'\s+AND v_new_st = 'pending'\s+THEN v_move_type := 'undo_finish'/
  );
  assert.match(
    sql,
    /v_old_st = 'running'\s+AND v_new_st = 'pending'\s+THEN v_move_type := 'undo_start'/
  );
  // 幂等：重复事件直接返回，不重复挪位
  assert.match(sql, /WHERE id = p_event_id[\s\S]*?'applied', false/, "幂等事件不重复处理");
});

test("save_task_items 保留额度门禁，且只对新增行触发 create 挪位", () => {
  assert.match(sql, /public\.quota_consume\(v_family, 'task'/, "额度门禁不能丢");
  assert.match(
    sql,
    /IF NOT EXISTS \([\s\S]*?AND ti\.tid = r\.tid[\s\S]*?\) THEN[\s\S]*?array_append\(v_new_tids/,
    "只收集真正新增的 tid"
  );
  assert.match(
    sql,
    /FOREACH v_tid IN ARRAY v_new_tids LOOP[\s\S]*?'create'/,
    "新增行才 create 挪位"
  );
});

test("apply_star_event 更新状态后自动调用 reorder_task", () => {
  assert.match(
    sql,
    /PERFORM public\.reorder_task\(p_child_id, p_plan_date, p_tid, v_move_type\)/,
    "事件函数内自动挪位，前端不参与"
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

test("写成功后在队列内重拉，前端拿到服务端排序", () => {
  const w = src("pages/dp-editor/dpWrite.js");
  assert.match(
    w,
    /const result = await job\(\)[\s\S]*?await reload\(page, target\)/,
    "成功路径也要重拉，且重拉在队列内被 await"
  );
});
