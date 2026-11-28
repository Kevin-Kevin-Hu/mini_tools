// 任务「延后1天」：把一条任务从今天的计划挪到明天的计划。
// 任务本就是 task_items 里独立的一行，延后 = 只改这一行的 plan_id（+ ord 排到末尾），
// 不删不建、不碰计时/事件/积分账本——这是它比「复制+删除」安全的地方。
// 独立成文件：api.js 已接近 500 行守卫。
const { dateMs, DAY_MS } = require("./goalDate");
const timing = require("./taskTiming");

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
function buildPostponeApi({ cloud, fail, dp }) {
  return {
    // 把 fromPlan 里 tid 这条挪到 toDate 那天的计划。
    // 目标计划不存在先建；ord 排在目标计划末尾。
    // 只 UPDATE plan_id / ord 两列：其余字段（status/计时/事件/goal_id/reward）原样留在 data 里。
    async postponeTask(childUserId, fromPlanId, tid, toDate) {
      if (!childUserId || !fromPlanId || !tid || !toDate) throw new Error("延后参数不完整");
      let to = await dp.planIdByDate(childUserId, toDate);
      if (!to) {
        const created = await dp.createPlan(childUserId, toDate, "07:00");
        to = created;
      }
      const toPlanId = to.id;
      const current = await dp.taskItems(toPlanId);
      const ord = current.reduce((m, t) => Math.max(m, Number(t.ord) || 0), -1) + 1;
      const { error } = await cloud.database
        .from("task_items")
        .update({ plan_id: toPlanId, ord })
        .eq("plan_id", fromPlanId)
        .eq("tid", tid);
      if (error) throw fail(error);
      return { planId: toPlanId, date: toDate, ord };
    },
  };
}

module.exports = { nextDate, canPostpone, buildPostponeApi };
