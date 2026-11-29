// 每日计划 · 长按拖动排序（直接在任务列表页用，不需要先进编辑模式）。
// 位置判定用长按开始时量一次的卡片矩形缓存（卡片顺序变了要重量）。
// 拖完松手会顺带触发卡片的 tap，用时间戳抑制，避免误打开编辑浮层。
const SUPPRESS_MS = 350;

function start(page, e) {
  const i = Number(e.currentTarget.dataset.i);
  page._dragIdx = i;
  page._startY = e.touches[0].clientY;
  page.setData({ dragging: i });
  captureRects(page);
  wx.vibrateShort({ type: "light" });
}

function captureRects(page) {
  wx.createSelectorQuery()
    .in(page)
    .selectAll(".task")
    .boundingClientRect((rects) => {
      // 科目筛选用 hidden 隐藏卡片，被隐藏的节点高度为 0。
      // 保留原始下标 index：拖动只能在可见卡片间交换，隐藏卡片不能被拖走。
      page._rects = (rects || [])
        .map((r, i) => ({ top: r.top, bottom: r.bottom, height: r.height || 0, index: i }))
        .filter((r) => r.height > 0);
    })
    .exec();
}

function move(page, e) {
  if (page.data.dragging < 0 || !page._rects) return;
  const y = e.touches[0].clientY;
  let target = -1;
  for (let j = 0; j < page._rects.length; j++) {
    const r = page._rects[j];
    if (y >= r.top && y <= r.bottom) {
      target = r.index;
      break;
    }
  }
  if (target >= 0 && target !== page._dragIdx) {
    const arr = page.data.tasks;
    const tmp = arr[page._dragIdx];
    arr[page._dragIdx] = arr[target];
    arr[target] = tmp;
    page._dragIdx = target;
    page._startY = y;
    page.setData({ tasks: arr, dragging: target });
    page.refresh();
    captureRects(page); // 位置变了，重新量
  }
}

function end(page) {
  if (page.data.dragging < 0) return;
  page.setData({ dragging: -1 });
  page._rects = null;
  page._dragEndedAt = Date.now();
  page.persistOrder(); // 松手即定序落库（一次拖动 = 一次整批 upsert，不删行）
}

function justEnded(page) {
  return !!page._dragEndedAt && Date.now() - page._dragEndedAt < SUPPRESS_MS;
}

module.exports = { start, captureRects, move, end, justEnded, SUPPRESS_MS };
