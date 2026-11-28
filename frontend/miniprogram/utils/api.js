// 业务接口：全部走云 SDK（auth 自动带会话，RLS 按 owner_id 隔离）。
// 不再需要手动 token；请求打到云固定网关 mp-api.app.workbuddy.host，规避网页域名拦截。
const { cloud } = require("./cloud");
const { checkNickname } = require("./nickname");
const timing = require("./taskTiming");
const store = require("./taskEventStore");
const buildGoalApi = require("./goalApi");
const { buildPostponeApi } = require("./taskPostpone");

function fail(error) {
  if (!error) return null;
  return new Error(error.message || (error.code ? String(error.code) : "请求失败"));
}

// RPC 统一解包：数据库函数返回 jsonb / integer，SDK 返回 { data, error }。
// 所有「状态事件 + 积分」写入都必须走这里（单次请求 = 单个数据库事务）。
function unwrap(res) {
  if (res && res.error) throw fail(res.error);
  return res && res.data !== undefined ? res.data : null;
}
async function rpc(name, args) {
  return unwrap(await cloud.database.rpc(name, args));
}

// task_items 行 → 前端内存 task。关键列覆盖 data 里的同名字段，
// data 里保留完整原始对象（含 events / icon / category 等扩展字段）。
function rowToTask(r) {
  const d = (r && r.data) || {};
  return {
    ...d,
    tid: r.tid,
    status: r.status || "pending",
    started_at: r.started_at == null ? null : Number(r.started_at),
    finished_at: r.finished_at == null ? null : Number(r.finished_at),
    reward: Number(r.reward) || 0,
    title: r.title || "",
    subject: r.subject || "",
    ord: Number(r.ord) || 0,
  };
}

// 落库用：完整任务对象（store.serialize 会同步 done 影子字段）。
function toDbTask(t) {
  return store.serialize(t);
}

// 读取/写入当前用户的 profile（家庭 + 昵称）
async function upsertProfile(patch) {
  const existing = await cloud.database.from("profiles").select("*").maybeSingle();
  if (existing.data) {
    const { error } = await cloud.database
      .from("profiles")
      .update(patch)
      .eq("id", existing.data.id);
    if (error) throw fail(error);
  } else {
    const { error } = await cloud.database.from("profiles").insert(patch);
    if (error) throw fail(error);
  }
}

function genFamilyCode() {
  // 6 位家庭码，排除易混淆字符 I/O/0/1
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

// ---------- 小程序用户域：家庭 + 昵称 ----------
const mp = {
  // 新建家庭：生成并写入 families（唯一家庭码），再把自身 profile 关联到该家庭。
  // nickname 必填：家庭内要靠昵称区分家人（见 utils/nickname.js）。
  async createFamily(name, nickname) {
    checkNickname(nickname);
    for (let attempt = 0; attempt < 6; attempt++) {
      const code = genFamilyCode();
      const { data, error } = await cloud.database.from("families").insert({ code, name }).select();
      if (!error) {
        // 昵称一并写进 profile，保证 profiles 与 family_members 两处一致
        await upsertProfile({
          nickname,
          family_code: data[0].code,
          family_name: name,
          role: "owner",
        });
        await mp.addMember(data[0].code, nickname, "owner");
        return { code: data[0].code, name };
      }
      if (error && error.code === "23505") continue; // 家庭码唯一冲突，换一个重试
      throw fail(error);
    }
    throw new Error("生成家庭码失败，请重试");
  },
  async joinFamily(rawCode, nickname) {
    checkNickname(nickname); // 加入家庭同样必须设置昵称
    const code = (rawCode || "").toUpperCase();
    const { data, error } = await cloud.database
      .from("families")
      .select("*")
      .eq("code", code)
      .maybeSingle();
    if (error) throw fail(error);
    if (!data) throw new Error("家庭码不存在");
    await upsertProfile({
      nickname,
      family_code: data.code,
      family_name: data.name,
      role: "member",
    });
    await mp.addMember(data.code, nickname, "member");
    return { code: data.code, name: data.name };
  },
  async renameFamily(name) {
    const p = await cloud.database.from("profiles").select("*").maybeSingle();
    if (!p.data || !p.data.family_code) throw new Error("尚未加入家庭");
    const { error } = await cloud.database
      .from("families")
      .update({ name })
      .eq("code", p.data.family_code);
    if (error) throw fail(error);
    await upsertProfile({ family_name: name });
  },
  async leaveFamily() {
    const p = await cloud.database.from("profiles").select("*").maybeSingle();
    if (p.data && p.data.family_code) {
      await mp.removeMember(p.data.family_code);
    }
    await upsertProfile({ family_code: null, family_name: null, role: null });
  },
  async updateMe(nickname) {
    checkNickname(nickname); // 昵称不允许改成空或「我」
    await upsertProfile({ nickname });
    // 同步家庭成员列表里的昵称（家庭成员展示的是 family_members 表）
    const p = await cloud.database.from("profiles").select("*").maybeSingle();
    if (p.data && p.data.family_code) {
      const { error } = await cloud.database
        .from("family_members")
        .update({ nickname })
        .eq("owner_id", p.data.owner_id)
        .eq("family_code", p.data.family_code);
      if (error) throw fail(error);
    }
  },
  // 家庭成员列表（按家庭码查询；RLS 保证只能读到同家庭的成员）
  async members(familyCode) {
    const { data, error } = await cloud.database
      .from("family_members")
      .select("id, owner_id, nickname, role, created_at")
      .eq("family_code", familyCode)
      .order("created_at", { ascending: true });
    if (error) throw fail(error);
    return (data || []).map((row) => ({
      id: row.id,
      ownerId: row.owner_id,
      nickname: row.nickname || "家庭成员",
      role: row.role || "member",
    }));
  },
  // 加入/创建家庭时登记一条成员记录
  async addMember(familyCode, nickname, role) {
    const p = await cloud.database.from("profiles").select("*").maybeSingle();
    if (!p.data) return;
    const { error } = await cloud.database.from("family_members").insert({
      owner_id: p.data.owner_id,
      family_code: familyCode,
      nickname: nickname || p.data.nickname || "家庭成员",
      role: role || "member",
    });
    if (error) throw fail(error);
  },
  // 退出家庭：移除自己的成员记录
  async removeMember(familyCode) {
    const p = await cloud.database.from("profiles").select("*").maybeSingle();
    if (!p.data) return;
    const { error } = await cloud.database
      .from("family_members")
      .delete()
      .eq("owner_id", p.data.owner_id)
      .eq("family_code", familyCode);
    if (error) throw fail(error);
  },
};

// ---------- daily_plan ----------
const dp = {
  // 孩子用户（归属当前微信用户）
  async users() {
    const { data, error } = await cloud.database
      .from("child_users")
      .select("*")
      .order("created_at", { ascending: true });
    if (error) throw fail(error);
    return data || [];
  },
  async createUser(name) {
    const { data, error } = await cloud.database.from("child_users").insert({ name }).select();
    if (error) throw fail(error);
    return data[0];
  },
  async renameUser(id, name) {
    const { error } = await cloud.database.from("child_users").update({ name }).eq("id", id);
    if (error) throw fail(error);
  },
  async deleteUser(id) {
    // 连带删除该孩子用户下的计划
    await cloud.database.from("plans").delete().eq("child_user_id", id);
    const { error } = await cloud.database.from("child_users").delete().eq("id", id);
    if (error) throw fail(error);
  },
  // 读取孩子用户的 meta（stars 是账本派生缓存；礼物 / 心愿 / 头像仍在这里）。
  async getChildMeta(id) {
    const { data, error } = await cloud.database
      .from("child_users")
      .select("meta")
      .eq("id", id)
      .single();
    if (error) throw fail(error);
    return data && data.meta ? data.meta : {};
  },
  // 只 patch 指定顶层字段：数据库侧 `meta || (patch - 'stars')`，
  // 既不会被旧快照整体覆盖，也禁止前端改 stars（余额只由账本函数写）。
  async patchChildMeta(id, patch) {
    return rpc("patch_child_meta", { p_child_id: id, p_patch: patch || {} });
  },
  // 兼容旧调用点：整份 meta 进来也只当 patch 用，并强制剔除 stars。
  async updateChildMeta(id, meta) {
    const patch = { ...(meta || {}) };
    delete patch.stars;
    return dp.patchChildMeta(id, patch);
  },
  // 计划（归属某个孩子用户）
  async plans(childUserId) {
    const { data, error } = await cloud.database
      .from("plans")
      .select("*")
      .eq("child_user_id", childUserId)
      .order("plan_date", { ascending: false });
    if (error) throw fail(error);
    const rows = data || [];
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const { data: items, error: e2 } = await cloud.database
      .from("task_items")
      .select("*")
      .in("plan_id", ids)
      .order("ord", { ascending: true });
    if (e2) throw fail(e2);
    const byPlan = {};
    (items || []).forEach((r) => {
      (byPlan[r.plan_id] = byPlan[r.plan_id] || []).push(rowToTask(r));
    });
    return rows.map((r) => ({ ...r, tasks: byPlan[r.id] || [] }));
  },
  // 首页进每日计划专用：只查指定日期有没有计划、拿到 id。
  // 只取 id/plan_date 两列，不拉 task_items 正文——plans() 为找「今天那条」
  // 会把所有计划的任务整包拉回来，是进页面慢的一大块。
  async planIdByDate(childUserId, date) {
    const { data, error } = await cloud.database
      .from("plans")
      .select("id, plan_date")
      .eq("child_user_id", childUserId)
      .eq("plan_date", date);
    if (error) throw fail(error);
    return (data || [])[0] || null;
  },
  async taskItems(planId) {
    const { data, error } = await cloud.database
      .from("task_items")
      .select("*")
      .eq("plan_id", planId)
      .order("ord", { ascending: true });
    if (error) throw fail(error);
    return (data || []).map(rowToTask);
  },
  async plan(id) {
    // 两个查询都只依赖传入的 id，并行发出：切天加载的关键路径少一次串行往返。
    const [res, tasks] = await Promise.all([
      cloud.database.from("plans").select("*").eq("id", id).single(),
      dp.taskItems(id),
    ]);
    const { data, error } = res;
    if (error) throw fail(error);
    const row = data;
    return { plan: { ...row, user_id: row.child_user_id, tasks }, tasks };
  },

  // 头部日期条 / 月历专用：只需要「哪天有计划、是否全完成」。
  // dates 传当前页面真正可见的日期（日期条 + 月历格子），只查这些天；
  // 不传则兼容旧行为（全量）。只取 plan_date 与 status 两列，不拉任务正文。
  // 返回结构与 plans() 对齐（每项带 tasks:[{status}]），decorateDay/monthCells 可直接用。
  async planDayFlags(childUserId, dates) {
    let query = cloud.database
      .from("plans")
      .select("id, plan_date")
      .eq("child_user_id", childUserId);
    if (Array.isArray(dates) && dates.length) query = query.in("plan_date", dates);
    const { data, error } = await query;
    if (error) throw fail(error);
    const rows = data || [];
    if (!rows.length) return [];
    const { data: items, error: e2 } = await cloud.database
      .from("task_items")
      .select("plan_id, status")
      .in(
        "plan_id",
        rows.map((r) => r.id)
      );
    if (e2) throw fail(e2);
    const byPlan = {};
    (items || []).forEach((r) => {
      (byPlan[r.plan_id] = byPlan[r.plan_id] || []).push({ status: r.status });
    });
    return rows.map((r) => ({ ...r, tasks: byPlan[r.id] || [] }));
  },
  async createPlan(childUserId, planDate, firstStart) {
    const { data, error } = await cloud.database
      .from("plans")
      .insert({
        child_user_id: childUserId,
        plan_date: planDate,
        first_start: firstStart || "07:00",
        day_label: "",
        tasks: [],
      })
      .select();
    if (error) throw fail(error);
    return { id: data[0].id };
  },
  async copyPlan(id, planDate) {
    const { data, error } = await cloud.database.from("plans").select("*").eq("id", id).single();
    if (error) throw fail(error);
    const src = data;
    const srcTasks = await dp.taskItems(id);
    // 复制的是「任务定义」，不是计时记录：新的一天全部回到待开始，
    // 清空起止时间/事件、重新生成 tid（否则新旧两天的计时挂同一条事件链）。
    // goal_id 必须清空：目标进度按「完成数 ÷ 分母」算，把同一目标的任务
    // 复制一份会让任务实例翻倍、进度凭空掉一半（删掉反而虚涨）。
    const tasks = srcTasks.map((t) => ({
      ...t,
      tid: timing.newTid(),
      goal_id: null,
      ...timing.freshFields(),
      done: 0,
    }));
    const { data: inserted, error: e2 } = await cloud.database
      .from("plans")
      .insert({
        child_user_id: src.child_user_id,
        plan_date: planDate,
        first_start: src.first_start,
        day_label: src.day_label || "",
        tasks: [],
      })
      .select();
    if (e2) throw fail(e2);
    await dp.saveTasks(inserted[0].id, tasks);
  },
  async deletePlan(id) {
    // task_items 有 ON DELETE CASCADE，任务行随之删除
    const { error } = await cloud.database.from("plans").delete().eq("id", id);
    if (error) throw fail(error);
  },
  async updatePlan(id, patch) {
    const { error } = await cloud.database.from("plans").update(patch).eq("id", id);
    if (error) throw fail(error);
  },
  // 整批保存（增删 / 拖动 / 普通编辑）：一个事务内按 tid upsert 单行，
  // 不再整体覆盖 plans.tasks jsonb 数组。
  // 批量 upsert：只写传入的任务，绝不删除任何行。传空数组 = 什么都不做。
  async saveTasks(id, tasks) {
    return rpc("save_task_items", {
      p_plan_id: id,
      p_items: (tasks || []).map(toDbTask),
    });
  },
  // 单条即时保存：每次编辑动作落一条。内部仍是同一 upsert 函数，传单元素数组。
  // 这样没有「攒一堆最后整批写」的窗口，也就不需要 flushAll 兜底。
  async saveTask(id, task) {
    if (!task) return 0;
    return this.saveTasks(id, [task]);
  },
  // 删除单条任务：唯一会删 task_items 的入口。删任务不撤星（积分账本 append-only）。
  async deleteTask(planId, tid) {
    return rpc("delete_task_item", { p_plan_id: planId, p_tid: tid });
  },
  // 状态转换 / 补录 / 改奖励：任务行 + 积分流水 + 余额，一次请求一个事务。
  async applyStarEvent(a) {
    return rpc("apply_star_event", {
      p_event_id: a.eventId,
      p_child_id: a.childId,
      p_plan_id: a.planId,
      p_tid: a.tid,
      p_task: toDbTask(a.task),
      p_delta: a.delta || 0,
      p_kind: a.kind || "event",
      p_ref: a.ref || {},
    });
  },
  // 兑换核销：函数内重读余额验 >= cost，扣星 + 写兑换记录同一事务。
  async redeemGift(a) {
    return rpc("redeem_gift", {
      p_event_id: a.eventId,
      p_child_id: a.childId,
      p_cost: a.cost,
      p_redeemed: a.redeemed || [],
      p_ref: a.ref || {},
    });
  },
  // 常用任务
  async commonTasks() {
    const { data, error } = await cloud.database
      .from("common_tasks")
      .select("*")
      .order("created_at", { ascending: true });
    if (error) throw fail(error);
    return data || [];
  },
  async createCommon(body) {
    const { data, error } = await cloud.database
      .from("common_tasks")
      .insert({
        title: body.title,
        detail: body.detail || "",
        duration_min: body.duration_min || 30,
        rest_after_min: body.rest_after_min || 0,
        kind: body.kind || "task",
      })
      .select();
    if (error) throw fail(error);
    return data[0];
  },
  async updateCommon(id, body) {
    const { error } = await cloud.database.from("common_tasks").update(body).eq("id", id);
    if (error) throw fail(error);
  },
  async deleteCommon(id) {
    const { error } = await cloud.database.from("common_tasks").delete().eq("id", id);
    if (error) throw fail(error);
  },
};

// 目标树的数据访问单独成文件（goalApi.js）：api.js 已接近 500 行上限。
// 挂回同一个 dp 命名空间，页面仍然只用 api.dp.xxx 一个入口。
Object.assign(dp, buildGoalApi({ cloud, fail, rowToTask, dp }));
// 任务延后1天：只改 task_items.plan_id，同 goalApi 挂回 dp 命名空间。
Object.assign(dp, buildPostponeApi({ cloud, fail, dp }));

// ---------- experiments（等量代换记录） ----------
async function addExperiment(toolId, params, result, correct) {
  const { error } = await cloud.database.from("experiments").insert({
    tool_id: toolId,
    params: typeof params === "string" ? params : JSON.stringify(params),
    result: result || "",
    correct: correct ? 1 : 0,
  });
  if (error) throw fail(error);
}

module.exports = { dp, mp, addExperiment };
