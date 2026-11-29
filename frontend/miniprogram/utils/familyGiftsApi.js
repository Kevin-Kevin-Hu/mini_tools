// 家庭礼物清单的数据访问层：只读 family_gifts 一张表。
// 独立成文件并挂到 api.dp.familyGifts，避免 api.js 撞 500 行守卫。
// owner_id 不传给客户端：由数据库 DEFAULT auth.uid() 填，RLS 的 WITH CHECK 兜底。
const { nameKey } = require("./gifts");

module.exports = function buildFamilyGiftsApi(deps) {
  const { cloud, fail } = deps || {};
  const toError =
    fail ||
    ((e) => new Error((e && e.message) || (e && e.code ? String(e.code) : "请求失败")));

  function rowToGift(r) {
    const d = (r && r.data) || {};
    return {
      id: r.gift_id,
      name: r.name || "",
      cost: Number(r.cost) || 0,
      icon: r.icon || "🎁",
      ord: Number(r.ord) || 0,
      ...d,
    };
  }

  function assertFamily(familyCode) {
    if (!familyCode) throw new Error("尚未确定家庭，无法确定礼物清单");
  }

  function assertItem(item) {
    if (!item || !item.id || !String(item.name || "").trim()) {
      throw new Error("礼物需要 id 和名称");
    }
  }

  async function list(familyCode) {
    assertFamily(familyCode);
    const { data, error } = await cloud.database
      .from("family_gifts")
      .select("gift_id,name,cost,icon,ord,data")
      .eq("family_code", familyCode)
      .order("ord", { ascending: true });
    if (error) throw toError(error);
    return (data || []).map(rowToGift);
  }

  // 一次性种子：已有 id 或同名礼物都跳过，重复调用不会建出双份。
  // 是否要种子由调用方用 meta.familyGiftsSeeded 判断——空列表 ≠ 从没初始化。
  async function seed(familyCode, items) {
    assertFamily(familyCode);
    const existing = await list(familyCode);
    const ids = new Set(existing.map((g) => g.id));
    const names = new Set(existing.map((g) => nameKey(g.name)));
    const rows = (items || [])
      .filter((g) => g && g.id && String(g.name || "").trim())
      .filter((g) => !ids.has(g.id) && !names.has(nameKey(g.name)))
      .map((g, i) => ({
        family_code: familyCode,
        gift_id: g.id,
        name: String(g.name).trim(),
        name_key: nameKey(g.name),
        cost: Number(g.cost) || 0,
        icon: g.icon || "🎁",
        ord: existing.length + i,
      }));
    for (const row of rows) {
      const { error } = await cloud.database.from("family_gifts").insert(row);
      // 并发下另一个成员刚建了同名礼物：唯一约束冲突就跳过，不算失败
      if (error && error.code !== "23505") throw toError(error);
    }
    return list(familyCode);
  }

  async function add(familyCode, item) {
    assertFamily(familyCode);
    assertItem(item);
    const row = {
      family_code: familyCode,
      gift_id: item.id,
      name: String(item.name).trim(),
      name_key: nameKey(item.name),
      cost: Number(item.cost) || 0,
      icon: item.icon || "🎁",
      ord: Number(item.ord) || 0,
    };
    const { error } = await cloud.database.from("family_gifts").insert(row);
    if (error) throw toError(error);
    return rowToGift(row);
  }

  // 只改白名单字段；gift_id 永远不变（心愿/兑换历史按它引用）
  async function update(familyCode, giftId, patch) {
    assertFamily(familyCode);
    if (!giftId) throw new Error("缺少礼物 id");
    const p = {};
    if (patch && patch.name !== undefined) {
      p.name = String(patch.name || "").trim();
      p.name_key = nameKey(p.name);
    }
    if (patch && patch.cost !== undefined) p.cost = Math.max(0, Number(patch.cost) || 0);
    if (patch && patch.icon !== undefined) p.icon = patch.icon || "🎁";
    if (patch && patch.ord !== undefined) p.ord = Number(patch.ord) || 0;
    if (!Object.keys(p).length) return null;
    const { error } = await cloud.database
      .from("family_gifts")
      .update(p)
      .eq("family_code", familyCode)
      .eq("gift_id", giftId);
    if (error) throw toError(error);
    return { id: giftId, ...p };
  }

  async function remove(familyCode, giftId) {
    assertFamily(familyCode);
    if (!giftId) throw new Error("缺少礼物 id");
    const { error } = await cloud.database
      .from("family_gifts")
      .delete()
      .eq("family_code", familyCode)
      .eq("gift_id", giftId);
    if (error) throw toError(error);
    return true;
  }

  return { list, seed, add, update, remove };
};
