// 目标树的数据访问层。
// 从 utils/api.js 里拆出来，避免那个文件继续变长（500 行守卫）。
// 依赖由 utils/api.js 注入（cloud / fail / rowToTask / dp），不重复实现既有查询。
const guard = require("./accessGuard");

module.exports = function buildGoalApi(deps) {
  const { cloud, fail, rowToTask, dp } = deps;

  // 可写字段白名单：child_user_id 由调用方给、owner_id 由 RLS/auth.uid() 决定，
  // 都不接受前端随意传（否则可能把行「送」给家庭外的人）。
  const FIELDS = [
    "parent_id",
    "title",
    "note",
    "icon",
    "weight",
    "status",
    "progress_mode",
    "manual_pct",
    "target_count",
    "created_by",
    "start_date",
    "due_date",
    "ord",
    "data",
  ];

  function pickGoal(body) {
    const out = {};
    FIELDS.forEach((k) => {
      if (body && body[k] !== undefined) out[k] = body[k];
    });
    return out;
  }

  const api = {
    async goals(childUserId) {
      guard.assertChildId(childUserId);
      const { data, error } = await cloud.database
        .from("goals")
        .select("*")
        .eq("child_user_id", childUserId)
        .order("ord", { ascending: true });
      if (error) throw fail(error);
      return data || [];
    },

    async createGoal(childUserId, body) {
      guard.assertChildId(childUserId);
      const row = pickGoal(body);
      row.child_user_id = childUserId;
      row.created_by = row.created_by || "parent";
      const { data, error } = await cloud.database.from("goals").insert(row).select();
      if (error) throw fail(error);
      return data[0];
    },

    async updateGoal(id, body) {
      guard.assertUuid(id, "目标");
      const patch = pickGoal(body);
      patch.updated_at = new Date().toISOString();
      const { error } = await cloud.database.from("goals").update(patch).eq("id", id);
      if (error) throw fail(error);
    },

    // parent_id 是 ON DELETE CASCADE：子目标随之删除。
    // 已经发生过的任务不删（它们挂着积分流水），只是不再计入任何目标。
    async deleteGoal(id) {
      guard.assertUuid(id, "目标");
      const { error } = await cloud.database.from("goals").delete().eq("id", id);
      if (error) throw fail(error);
    },

    async planByDate(childUserId, planDate) {
      guard.assertChildId(childUserId);
      // 日期即计划 id：有任务才算「这天有计划」
      const { data, error } = await cloud.database
        .from("task_items")
        .select("plan_date")
        .eq("child_user_id", childUserId)
        .eq("plan_date", planDate)
        .limit(1);
      if (error) throw fail(error);
      return data && data.length ? { id: planDate, plan_date: planDate } : null;
    },

    // 该孩子所有任务，扁平返回并带上 plan_date。
    // 目标页一次拉齐、本地建树，避免按目标逐个递归查库。
    // ⚠️ 云端单次返回上限约 1000 行：一个孩子一天 ~10 条，约 3 个月就会碰到，
    //    那样会「静默少拉一截」，进度算出来偏低。这里分页累加，超限也不会丢。
    //    排序加 tid 兜底，保证分页边界稳定（plan_date + ord 未必唯一）。
    async goalTasks(childUserId) {
      guard.assertChildId(childUserId);
      const out = [];
      const PAGE = 500;
      // 50 页 × 500 = 25000 行，远超任何真实需求；只是防「服务端忽略 range」时死循环
      for (let i = 0; i < 50; i++) {
        const from = i * PAGE;
        const { data, error } = await cloud.database
          .from("task_items")
          .select("*")
          .eq("child_user_id", childUserId)
          .order("plan_date", { ascending: true })
          .order("ord", { ascending: true })
          .order("tid", { ascending: true })
          .range(from, from + PAGE - 1);
        if (error) throw fail(error);
        const rows = data || [];
        out.push(...rows);
        if (rows.length < PAGE) break; // 最后一页
      }
      return out.map((r) =>
        Object.assign(rowToTask(r), { plan_id: r.plan_date, plan_date: r.plan_date || "" })
      );
    },

    // 往某天追加任务：task_items 直挂日期，当天没有任务就无需「建计划」。
    // 返回日期串，方便调用方跳过去看。
    async appendTasks(childUserId, planDate, tasks) {
      guard.assertChildId(childUserId);
      const list = (tasks || []).filter((t) => t && String(t.title || "").trim());
      if (!list.length) return null;
      const current = await dp.taskItems(childUserId, planDate);
      await dp.saveTasks(childUserId, planDate, current.concat(list));
      return planDate;
    },
  };

  return api;
};
