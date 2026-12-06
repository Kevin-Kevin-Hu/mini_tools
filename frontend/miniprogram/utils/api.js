// 业务接口：全部走云 SDK（auth 自动带会话，RLS 按 owner_id 隔离）。
// 不再需要手动 token；请求打到云固定网关 mp-api.app.workbuddy.host，规避网页域名拦截。
const { cloud } = require("./cloud");
const { checkNickname } = require("./nickname");
const guard = require("./accessGuard");
const timing = require("./taskTiming");
const store = require("./taskEventStore");
const buildGoalApi = require("./goalApi");
const buildFamilyGiftsApi = require("./familyGiftsApi");
const { buildPostponeApi } = require("./taskPostpone");

function fail(error) {
  if (!error) return null;
  return new Error(error.message || (error.code ? String(error.code) : "请求失败"));
}

// 常用任务模板与每日任务共用同一套编辑字段。
// child_user_id 是孩子级别归属：只在有值时写，避免更新老模板时把归属清空。
// goal_id 允许空串（取消关联）；0 是合法星星数，不能用 || 给默认值。
function commonTaskBody(b) {
  const body = b || {};
  return {
    ...(body.child_user_id ? { child_user_id: String(body.child_user_id) } : {}),
    title: String(body.title || "").trim(),
    detail: body.detail || "",
    duration_min: Math.max(0, Number(body.duration_min) || 0),
    rest_after_min: Math.max(0, Number(body.rest_after_min) || 0),
    kind: body.kind || "task",
    subject: body.subject || "",
    icon: body.icon || "🌟",
    reward: Math.max(0, Number(body.reward) || 0),
    category: body.category || "学习",
    goal_id: String(body.goal_id || ""),
  };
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
// profiles.owner_id 上有唯一约束，用 upsert 一次搞定：
// 「先查有没有、没有再插」在并发下会造出重复行（两个请求都查到「没有」）。
async function upsertProfile(patch) {
  const body = patch || {};
  const { error } = await cloud.database
    .from("profiles")
    .upsert(body, { onConflict: "owner_id" });
  if (!error) return;
  // 兜底：万一网关不支持 on_conflict，退回「有则改、无则插」（登录不能因此挂掉）
  const existing = await cloud.database.from("profiles").select("id").maybeSingle();
  if (existing.data) {
    const e2 = await cloud.database.from("profiles").update(body).eq("id", existing.data.id);
    if (e2.error) throw fail(e2.error);
    return;
  }
  const e3 = await cloud.database.from("profiles").insert(body);
  if (e3.error) throw fail(e3.error);
}

function genFamilyCode() {
  // 8 位家庭码，排除易混淆字符 I/O/0/1。
  // 6 位只有 32^6 ≈ 10 亿种组合，撞码/被枚举的风险随用户数线性上升；
  // 8 位是 32^8 ≈ 10^12 量级。已存在的 6 位码继续有效（加入时不校验长度）。
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let s = "";
  for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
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
    // 家庭表已不再全表可读（families_read 全开策略已撤）。先写成员记录，
    // 由 family_members.family_code → families.code 的外键校验家庭码是否存在；
    // 成功后再读家庭信息——新 RLS 允许「已是该家庭成员」读自己家庭那一行。
    await mp.addMember(code, nickname, "member");
    const { data, error } = await cloud.database
      .from("families")
      .select("code,name")
      .eq("code", code)
      .maybeSingle();
    if (error || !data) {
      await mp.removeMember(code).catch(() => {});
      throw error ? fail(error) : new Error("家庭码不存在");
    }
    try {
      await upsertProfile({
        nickname,
        family_code: data.code,
        family_name: data.name,
        role: "member",
      });
    } catch (e) {
      await mp.removeMember(code).catch(() => {});
      throw e;
    }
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
    if (error) {
      // 23503 = 外键校验失败 = 这个家庭码不存在（family_members.family_code → families.code）
      if (error.code === "23503") throw new Error("家庭码不存在");
      throw fail(error);
    }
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
    guard.assertChildId(id);
    const { error } = await cloud.database.from("child_users").update({ name }).eq("id", id);
    if (error) throw fail(error);
  },
  async deleteUser(id) {
    guard.assertChildId(id);
    // 级联删除：任务 / 积分流水 / 目标 / 常用任务 / 孩子本人一次事务清干净。
    // 以前只删 task_items + child_users，会在 goals / star_ledger 留下孤儿行。
    return rpc("delete_child_cascade", { p_child_id: id });
  },
  // 读取孩子用户的 meta（stars 是账本派生缓存；礼物 / 心愿 / 头像仍在这里）。
  async getChildMeta(id) {
    guard.assertChildId(id);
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
    guard.assertChildId(id);
    return rpc("patch_child_meta", { p_child_id: id, p_patch: patch || {} });
  },
  // 兼容旧调用点：整份 meta 进来也只当 patch 用，并强制剔除 stars。
  async updateChildMeta(id, meta) {
    const patch = { ...(meta || {}) };
    delete patch.stars;
    return dp.patchChildMeta(id, patch);
  },
  // 每日计划：task_items 直挂 child_user_id + plan_date，已无 plans 中间层。
  // 页面里的 planId 就是日期串（YYYY-MM-DD），plan 对象在前端现造，不为它单独建表。
  // ⚠️ 刻意不提供「拉这个孩子所有天的任务」的全量接口：云端单次上限约 1000 行，
  //    一次性全量拉会「静默少拉一截」。要查某一天用 taskItems / planIdByDate。
  // 首页入口：日期就是计划 id，不需要查库建计划；有任务才有「计划」概念。
  // 保留同名方法兼容调用点，返回统一形状（缺任务时返回 null 由调用方决定是否进编辑器）。
  async planIdByDate(childUserId, date) {
    guard.assertChildId(childUserId);
    const { data, error } = await cloud.database
      .from("task_items")
      .select("plan_date")
      .eq("child_user_id", childUserId)
      .eq("plan_date", date)
      .limit(1);
    if (error) throw fail(error);
    return (data || []).length ? { id: date, plan_date: date } : null;
  },
  async taskItems(childUserId, date) {
    guard.assertChildId(childUserId);
    const { data, error } = await cloud.database
      .from("task_items")
      .select("*")
      .eq("child_user_id", childUserId)
      .eq("plan_date", date)
      .order("ord", { ascending: true });
    if (error) throw fail(error);
    return (data || []).map(rowToTask);
  },
  // planId 即日期串；uid 必传（任务归属）。tasks 一次查出，plan 对象现造。
  async plan(childUserId, date) {
    const tasks = await dp.taskItems(childUserId, date);
    return {
      plan: { id: date, user_id: childUserId, plan_date: date, tasks },
      tasks,
    };
  },

  // 头部日期条 / 月历专用：只需要「哪天有计划、是否全完成」。
  // task_items 直挂日期后，一次查询就够：只取 plan_date / status 两列，不拉任务正文。
  // dates 传当前页面可见的日期；不传则全量。返回结构与 decorateDay/monthCells 对齐。
  async planDayFlags(childUserId, dates) {
    guard.assertChildId(childUserId);
    let query = cloud.database
      .from("task_items")
      .select("plan_date, status")
      .eq("child_user_id", childUserId);
    if (Array.isArray(dates) && dates.length) query = query.in("plan_date", dates);
    const { data, error } = await query;
    if (error) throw fail(error);
    const byDate = {};
    (data || []).forEach((r) => {
      const d = r.plan_date || "";
      (byDate[d] = byDate[d] || []).push({ status: r.status });
    });
    return Object.keys(byDate).map((date) => ({ id: date, plan_date: date, tasks: byDate[date] }));
  },
  // 空「计划」不再需要落库：日期即 id。保留同名方法给调用点，返回统一形状。
  async createPlan(childUserId, planDate) {
    guard.assertChildId(childUserId);
    return { id: planDate, plan_date: planDate };
  },
  // 复制某天的任务到目标日：读源任务 → 换 tid / 清计时 / 清 goal_id → 整批 upsert。
  async copyPlan(childUserId, fromDate, planDate) {
    guard.assertChildId(childUserId);
    const srcTasks = await dp.taskItems(childUserId, fromDate);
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
    await dp.saveTasks(childUserId, planDate, tasks);
  },
  async deletePlan(childUserId, planDate) {
    guard.assertChildId(childUserId);
    return rpc("delete_day_tasks", { p_child_id: childUserId, p_plan_date: planDate });
  },
  // 整批保存（增删 / 拖动 / 普通编辑）：一个事务内按 tid upsert 单行。
  // 批量 upsert：只写传入的任务，绝不删除任何行。传空数组 = 什么都不做。
  async saveTasks(childUserId, date, tasks) {
    guard.assertChildId(childUserId);
    return rpc("save_task_items", {
      p_child_id: childUserId,
      p_plan_date: date,
      p_items: (tasks || []).map(toDbTask),
    });
  },
  // 单条即时保存：每次编辑动作落一条。内部仍是同一 upsert 函数，传单元素数组。
  // 这样没有「攒一堆最后整批写」的窗口，也就不需要 flushAll 兜底。
  async saveTask(childUserId, date, task) {
    if (!task) return 0;
    return this.saveTasks(childUserId, date, [task]);
  },
  // 删除单条任务：唯一会删 task_items 的入口。删任务不撤星（积分账本 append-only）。
  async deleteTask(childUserId, date, tid) {
    guard.assertChildId(childUserId);
    return rpc("delete_task_item", { p_child_id: childUserId, p_plan_date: date, p_tid: tid });
  },
  // 状态转换 / 补录 / 改奖励：任务行 + 积分流水 + 余额，一次请求一个事务。
  async applyStarEvent(a) {
    guard.assertChildId(a && a.childId);
    return rpc("apply_star_event", {
      p_event_id: a.eventId,
      p_child_id: a.childId,
      p_plan_date: a.planId,
      p_tid: a.tid,
      p_task: toDbTask(a.task),
      p_delta: a.delta || 0,
      p_kind: a.kind || "event",
      p_ref: a.ref || {},
    });
  },
  // 兑换核销：函数内重读余额验 >= cost，扣星 + 写兑换记录同一事务。
  // 兑换记录只传「本次这一条」（放进 p_ref.record），由服务端 append 到 meta.redeemed；
  // 整份数组传上来会被后写的一端把先写的记录冲掉（并发覆盖）。
  async redeemGift(a) {
    guard.assertChildId(a && a.childId);
    const ref = Object.assign({}, a.ref || {});
    if (a.record) ref.record = a.record;
    return rpc("redeem_gift", {
      p_event_id: a.eventId,
      p_child_id: a.childId,
      p_cost: a.cost,
      p_redeemed: [],
      p_ref: ref,
    });
  },
  // meta 里的数组（wishes / medals / badges）一律走服务端原子变更：
  // 整份数组 patch 在双端并发时会被后写的一端把先写的记录冲掉。
  // op：add（按 match 幂等追加）/ upsert（按 match 替换）/ prepend（新在前、同 key 旧的剔除）
  //     / remove（按 match 剔除）/ seed（仅当数组为空时写入）
  async mutateMetaArray(childId, key, op, item, match, limit) {
    guard.assertChildId(childId);
    return rpc("mutate_meta_array", {
      p_child_id: childId,
      p_key: key,
      p_op: op,
      p_item: item === undefined || item === null ? {} : item,
      p_match: match === undefined || match === null ? {} : match,
      p_limit: limit || 0,
    });
  },
  // 常用任务
  // 模板是孩子级别的：没有 uid 时返回空，绝不退化成「查全部」串孩子
  async commonTasks(uid) {
    if (!uid) return [];
    guard.assertChildId(uid);
    const { data, error } = await cloud.database
      .from("common_tasks")
      .select("*")
      .eq("child_user_id", uid)
      .order("created_at", { ascending: true });
    if (error) throw fail(error);
    return data || [];
  },
  async createCommon(body) {
    const { data, error } = await cloud.database
      .from("common_tasks")
      .insert(commonTaskBody(body))
      .select();
    if (error) throw fail(error);
    return data[0];
  },
  async updateCommon(id, body) {
    const { error } = await cloud.database
      .from("common_tasks")
      .update(commonTaskBody(body))
      .eq("id", id);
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
// 家庭礼物清单：family_gifts 独立成文件，挂 dp.familyGifts 供礼物页直接调用。
dp.familyGifts = buildFamilyGiftsApi({ cloud, fail });
// 任务延后1天：只改 task_items.plan_id，同 goalApi 挂回 dp 命名空间。
Object.assign(dp, buildPostponeApi({ cloud, fail }));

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
