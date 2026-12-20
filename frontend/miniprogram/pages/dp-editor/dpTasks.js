// 每日计划 · 任务的增/删/复制/上下移动。
// 每次操作立即落库（没有防抖、没有离开兜底）：单条走 persist(index)，
// 涉及多条 ord 的顺序变化走 persistOrder()（整批 upsert，不删行）。
// 复制出来的任务是一轮全新的计时：新 tid、清空状态与事件。
const logic = require("../../utils/dailyPlanLogic");
const timing = require("../../utils/taskTiming");
const api = require("../../utils/api");
const { blankTask, fromCommon } = logic;

// 兜底：任何路径都不允许把「没有名称」的任务塞进列表并落库。
// 新建任务的正规入口是 dpSheet.addAndOpen 的草稿态（保存时校验标题）。
function insert(page, task) {
  if (!String((task && task.title) || "").trim()) return;
  page.setData({ tasks: [...page.data.tasks, task] });
  page.refresh();
  page.persist(page.data.tasks.length - 1, true); // 新建：服务端会挪位，成功后重拉拿新顺序
}

function addCustom(page) {
  insert(page, blankTask());
}

function addCommon(page, e) {
  insert(page, fromCommon(page.data.common[Number(e.currentTarget.dataset.i)]));
}

// 复制任务：内容和预计时长保留，但计时不继承（它是一项新任务）
function freshCopy(src, patch = {}) {
  return {
    ...src,
    ...patch,
    tid: timing.newTid(),
    ...timing.freshFields(),
    done: 0,
  };
}

function dup(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  if (!(i >= 0 && i < page.data.tasks.length)) return;
  const arr = [...page.data.tasks];
  arr.splice(i + 1, 0, freshCopy(arr[i]));
  page.setData({ tasks: arr });
  page.refresh();
  page.persistOrder(true); // 复制=新 tid，服务端会挪位，重拉拿新顺序
}

// 越界保护。注意不能写成 i < 0 || i >= len：Number("abc") 得到 NaN，
// 而 NaN < 0 与 NaN >= len **都是 false**，守卫会失效、splice(NaN) 还会插到最前面。
function remove(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  if (!(i >= 0 && i < page.data.tasks.length)) return;
  page.setData({ tasks: page.data.tasks.filter((_, x) => x !== i) });
  page.refresh();
  page.persistOrder(); // 删后重排剩余 ord（行本身已由 removeWithConfirm 显式删除）
}

// 所有「删除任务」的 UI 入口都必须走这里：先二次确认，取消就什么都不做。
// 直接调 remove() 仅限内部（测试/程序化调用），避免弹窗反复出现。
// 任务挂了目标时，确认文案要讲清后果：删任务会让那个目标的进度回落
// （删任务不撤星是既有行为，但目标进度的分母/完成数会变）。
function goalNameOf(page, goalId) {
  if (!goalId) return "";
  const map = (page && page._goalTitles) || {};
  return map[goalId] || "";
}

async function removeWithConfirm(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  if (!(i >= 0 && i < page.data.tasks.length)) return false;
  const t = page.data.tasks[i];
  const goal = goalNameOf(page, t.goal_id);
  const extra = goal ? ` 它属于目标「${goal}」，删除后该目标的进度会回落。` : "";
  const ok = await new Promise((r) =>
    wx.showModal({
      title: "删除任务",
      content: `删除「${t.title || "未命名任务"}」？删除后不可恢复。${extra}`,
      success: (x) => r(!!x.confirm),
    })
  );
  if (!ok) return false;
  // 整批保存已改成纯 upsert（不再替我们删行），删除必须显式点对 tid 调 RPC。
  // 库里没删成就不动内存，避免界面和云端不一致。
  const uid = page.data.userId;
  const date = page.data.planId;
  if (uid && date && t && t.tid) {
    let deleted = false;
    await page.enqueueWrite(async () => {
      await api.dp.deleteTask(uid, date, t.tid);
      deleted = true;
    }, true);
    if (!deleted) return false;
  }
  remove(page, e);
  return true;
}

// ↑↓ 上下移动一位（与长按拖动互补：拖动见 dpDrag.js）
function move(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  const dir = Number(e.currentTarget.dataset.dir);
  const arr = page.data.tasks;
  const j = i + dir;
  if (!(j >= 0 && j < arr.length)) return;
  const tmp = arr[i];
  arr[i] = arr[j];
  arr[j] = tmp;
  page.setData({ tasks: arr });
  page.refresh();
  page.persistOrder();
}

module.exports = {
  insert,
  addCustom,
  addCommon,
  freshCopy,
  dup,
  remove,
  removeWithConfirm,
  goalNameOf,
  move,
};
