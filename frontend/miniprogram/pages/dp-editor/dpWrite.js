// 每日计划页的并发三件套：写入队列 / 失败重拉 / 过期响应丢弃。
// 独立成文件的原因：dp-editor.js 已贴近 500 行硬上限，且这三件事必须共用同一套语义。
//
// ① 过期响应（串页）
//    切天 / 换孩子都在改「当前是哪一天、哪个孩子」。先发的请求后回来时，
//    它的响应会把页面覆盖回旧的那天（串页）。
//    解法：每次开始拉数据领一个自增代号（generation）；await 回来后若代号已被
//    覆盖，说明期间又切过，这份响应直接丢弃，绝不 setData。
//
// ② 写后重拉要入队，且按需触发
//    成功重拉只为「服务端会挪位」的变更（状态转换/新建）准备：拿服务端排好的顺序，
//    前端零感知排序。改标题/奖励/补录/拖动/删除都不动顺序，不重拉，省一次网络往返。
//    失败重拉（reloadOnFail）仍按调用点需要：失败时回到云端真相，避免界面与库不一致。
//    重拉不能「发射后不管」：若与后续写并发，可能读到写之前的旧数据把界面盖回错误状态。
//    所以重拉塞回写队列尾部并 await，后续写自动排在它后面。
//
// ③ 重拉认准「当时的那一天」
//    写失败时页面可能已经切了天。重拉用失败那一刻的 planId / uid 快照，
//    且只在页面还停在那一天时才贴回页面，绝不覆盖别的天。
const api = require("../../utils/api");
const quotaApi = require("../../utils/quotaApi");
const store = require("../../utils/taskEventStore");
const header = require("./dpHeader");

// 领一个新代号
function beginLoad(page) {
  page._loadGen = (page._loadGen || 0) + 1;
  return page._loadGen;
}

// 这次响应是不是已经过期（期间切了天 / 换了孩子）
function isStale(page, gen) {
  return gen !== page._loadGen;
}

// 定点重拉：只把「当时那一天」的任务重新读一遍贴回页面。
// 不重拉头像 / 星星 / 常用任务（与任务无关，重拉只会闪一下）。
async function reload(page, target) {
  const planId = target && target.planId;
  const userId = target && target.userId;
  if (!planId || !userId) return;
  // 页面已经切走：这份重拉对当前屏幕无意义，别去覆盖别的天
  if (page.data.planId !== planId || page.data.userId !== userId) return;
  const gen = beginLoad(page);
  try {
    const d = await api.dp.plan(userId, planId);
    if (isStale(page, gen)) return; // 期间又切了，这份响应作废
    page.setData({
      plan: d.plan,
      tasks: store.hydrate(d.plan.id, d.tasks),
      userId: d.plan.user_id,
      dateText: header.dateTextOf(d.plan.plan_date),
    });
    page.refresh();
  } catch (_e) {
    // 重拉也失败：保留本地状态，等下一次操作或用户重新进页面
  }
}

// 写队列：job 串行执行；重拉按需（成功仅状态变更类、失败按调用点要求），都在队列内 await
function enqueue(page, job, reloadOnFail, reloadOnSuccess) {
  // 记住「这次写属于哪一天、哪个孩子」：重拉要按它来，
  // 不能按重拉那一刻的页面状态（那时可能已经切了天）。
  const target = { planId: page.data.planId, userId: page.data.userId };
  page._writing = (page._writing || 0) + 1;
  const chain = (page._writeChain || Promise.resolve())
    .then(async () => {
      const result = await job();
      // 只有服务端会挪位的变更才成功重拉拿新顺序。改标题/奖励/拖动/删除不重拉，
      // 省一次网络往返。重拉在队列内被 await，后续写自动排在它后面。
      if (reloadOnSuccess) await reload(page, target);
      return result;
    })
    .catch((err) => {
      page.setData({ saveState: "error" });
      // 额度不足（服务端写接口 RAISE「额度不足：…」）走升级引导弹窗，
      // 不弹「保存失败请重试」——重试解决不了额度问题。
      if (quotaApi.isQuotaError(err && err.message)) {
        quotaApi.notifyQuotaError(err.message);
      } else {
        wx.showToast({ title: "保存失败，请重试", icon: "none" });
      }
      if (!reloadOnFail) return null;
      // 放回队列尾部并被 await：后续写自动排在重拉之后，不会读到旧数据
      return reload(page, target);
    })
    .then(() => {
      page._writing = Math.max(0, (page._writing || 1) - 1);
    });
  page._writeChain = chain;
  return chain;
}

module.exports = { beginLoad, isStale, enqueue, reload };
