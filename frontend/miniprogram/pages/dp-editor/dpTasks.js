// 每日计划 · 任务的增/删/复制/上下移动。
// 统一从页面 this 上取 tasks，改完立刻 refresh（重算视图）并防抖落库。
// 复制出来的任务是一轮全新的计时：新 tid、清空状态与事件。
const logic = require("../../utils/dailyPlanLogic");
const timing = require("../../utils/taskTiming");
const { blankTask, fromCommon } = logic;

// 兜底：任何路径都不允许把「没有名称」的任务塞进列表并落库。
// 新建任务的正规入口是 dpSheet.addAndOpen 的草稿态（保存时校验标题）。
function insert(page, task) {
  if (!String((task && task.title) || "").trim()) return;
  page.setData({ tasks: [...page.data.tasks, task] });
  page.refresh();
  page.scheduleSave();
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
  page.scheduleSave();
}

// 越界保护。注意不能写成 i < 0 || i >= len：Number("abc") 得到 NaN，
// 而 NaN < 0 与 NaN >= len **都是 false**，守卫会失效、splice(NaN) 还会插到最前面。
function remove(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  if (!(i >= 0 && i < page.data.tasks.length)) return;
  page.setData({ tasks: page.data.tasks.filter((_, x) => x !== i) });
  page.refresh();
  page.scheduleSave();
}

// 所有「删除任务」的 UI 入口都必须走这里：先二次确认，取消就什么都不做。
// 直接调 remove() 仅限内部（测试/程序化调用），避免弹窗反复出现。
async function removeWithConfirm(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  if (!(i >= 0 && i < page.data.tasks.length)) return false;
  const t = page.data.tasks[i];
  const ok = await new Promise((r) =>
    wx.showModal({
      title: "删除任务",
      content: `删除「${t.title || "未命名任务"}」？删除后不可恢复。`,
      success: (x) => r(!!x.confirm),
    })
  );
  if (!ok) return false;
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
  page.scheduleSave();
}

module.exports = { insert, addCustom, addCommon, freshCopy, dup, remove, removeWithConfirm, move };
