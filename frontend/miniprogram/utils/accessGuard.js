// 访问切面（客户端侧）：所有跨页面传进来的 id 先做格式与归属校验。
// 真正的权限边界仍在数据库：assert_child_access(text, boolean) 用 RLS 校验可见性，
// 这里只挡「明显不是 uuid / 当前页面不该操作的孩子」，避免把脏 id 打到云端。
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

function assertUuid(value, label) {
  if (!isUuid(value)) {
    throw new Error((label || "ID") + "格式不正确");
  }
  return value;
}

function assertChildId(childUserId) {
  return assertUuid(childUserId, "孩子");
}

// 操作自己的资料：actorId 与 targetId 必须一致。
function assertSameUser(actorId, targetId) {
  if (!actorId || !targetId || actorId !== targetId) {
    throw new Error("只能操作自己的资料");
  }
  return targetId;
}

// 家长操作孩子：目标孩子必须在当前可见的孩子列表里（列表来自 RLS 已过滤的 api.dp.users()）。
// children 为空数组表示确实没有孩子，此时任何 uid 都不合法；传 null 表示尚未加载，跳过校验。
function assertChildManaged(childUserId, children) {
  const uid = assertChildId(childUserId);
  if (children === null || children === undefined) return uid;
  if (!(children || []).some((c) => c && c.id === uid)) {
    throw new Error("不能操作其他孩子的数据");
  }
  return uid;
}

module.exports = {
  isUuid,
  assertUuid,
  assertChildId,
  assertSameUser,
  assertChildManaged,
};
