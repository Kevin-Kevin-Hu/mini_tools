// 每日计划 · 打印清单面板（打开/预览/方向/导出图片与 PDF）。
// 具体绘制在 utils/printStrip.js，这里只处理面板状态与页面交互。
const printStrip = require("../../utils/printStrip");

function openPanel(page) {
  page.setData({ showPrint: true });
  // 面板打开后画一次清单预览（预览=纸条本身，与纸张横竖无关，不随方向重绘）
  setTimeout(() => renderPreview(page), 30);
}

function closePanel(page) {
  page.setData({ showPrint: false });
}

function setOrient(page, e) {
  page.setData({ printOrient: e.currentTarget.dataset.o });
}

// 预览图按屏幕高度尽量放大：太小的纸条字看不清，但也不能把面板顶出屏幕。
// 面板里除预览外约 328px（标题 + 方向/输出两组 + 说明 + 遮罩留白），其余高度留给纸条。
function previewBox(strip) {
  let winH = 667;
  try {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    winH = Number(info && info.windowHeight) || winH;
  } catch (_e) {
    // 老基础库或测试桩拿不到窗口信息 → 用默认高度
  }
  const maxH = Math.max(220, Math.min(340, winH - 328));
  const scale = Math.min(1, 200 / strip.w, maxH / strip.h);
  return { w: Math.round(strip.w * scale), h: Math.round(strip.h * scale) };
}

function renderPreview(page) {
  if (!page.data.showPrint || !page.data.view.length) return;
  wx.createSelectorQuery()
    .in(page)
    .select("#printPreviewCanvas")
    .fields({ node: true, size: true })
    .exec((res) => {
      const canvas = res[0] && res[0].node;
      if (!canvas) return;
      const strip = printStrip.drawPreview(page, canvas, "landscape");
      if (!strip) return;
      // 显示尺寸必须走 setData 数据绑定：node.style 在 canvas 2d 上不生效，
      // 位图会被默认 300×150 拉成宽扁（竖版纸条变形）
      const box = previewBox(strip);
      page.setData({ previewW: box.w, previewH: box.h });
    });
}

function saveImage(page) {
  const orient = page.data.printOrient;
  page.setData({ showPrint: false });
  printStrip.saveImage(page, orient);
}

function exportPdf(page) {
  const orient = page.data.printOrient;
  page.setData({ showPrint: false });
  printStrip.exportPdf(page, orient);
}

module.exports = { openPanel, closePanel, setOrient, renderPreview, saveImage, exportPdf };
