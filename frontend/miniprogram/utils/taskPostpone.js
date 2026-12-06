// 任务「延后1天」：把一条任务从今天挪到明天。
// 任务已直挂 child_user_id + plan_date，延后 = 数据库单事务 postpone_task：
// 行锁 + 源任务存在性/状态校验 + 一次 UPDATE + 0 行抛错，
// 不可能出现「这边没了、那边没出来」的半截状态。
// 独立成文件：api.js 已接近 500 行守卫。
const { dateMs, DAY_MS } = require("./goalDate");
const timing = require("./taskTiming");
const guard = require("./accessGuard");

// "YYYY-MM-DD" → 明天；非法返回 null。UTC 运算规避本地时区把日子挪一天。
function nextDate(dateStr) {
  const ms = dateMs(dateStr);
  if (ms == null) return null;
  const d = new Date(ms + DAY_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

// 只有「未开始」的任务能延后：进行中/已完成的带着计时与积分流水，
// 挪走会让那天的账本与任务对不上，所以直接挡住。
function canPostpone(task) {
  return !!(task && timing.normalizeStatus(task) === timing.STATUS.PENDING);
}

// 数据访问工厂，挂回 api.dp 命名空间（同 goalApi 的模式）。
function buildPostponeApi({ cloud, fail }) {
  return {
    // 单次 RPC = 单事务，原子完成「校验 + 挪行 + 定序」。
    // 源任务不存在/非 pending/0 行都会抛错，由调用方重拉云端真相。
    // 幂等：目标日已有同 tid 时返回 already=true，弱网重试不会二次挪动。
    async postponeTask(childUserId, fromDate, tid, toDate) {
      if (!childUserId || !fromDate || !tid || !toDate) throw new Error("延后参数不完整");
      guard.assertChildId(childUserId);
      const res = await cloud.database.rpc("postpone_task", {
        p_child_id: childUserId,
        p_from_date: fromDate,
        p_tid: tid,
        p_to_date: toDate,
      });
      if (res && res.error) throw fail(res.error);
      return res && res.data !== undefined ? res.data : null;
    },
  };
}

module.exports = { nextDate, canPostpone, buildPostponeApi };
