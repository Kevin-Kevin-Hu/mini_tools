// 【已废弃，保留仅作历史参考】每日计划 · 旧编辑态的标题/详情输入草稿。
// 单页化后编辑改在浮层里进行，草稿逻辑由 dpSheet.js 的 _sheet 承担（同样不在
// bindinput 里 setData，避免打断中文输入法组字态）。本文件已无调用方，
// 待确认不再需要「回退到旧编辑态」后可删除。
function bucketOf(field) {
  return field === "title" ? "titles" : "details";
}

function input(page, field, e) {
  if (!page._drafts) page._drafts = { titles: {}, details: {} };
  page._drafts[bucketOf(field)][Number(e.currentTarget.dataset.i)] = e.detail.value;
}

function commit(page, field, e) {
  if (!page._drafts) return;
  const i = Number(e.currentTarget.dataset.i);
  const bucket = bucketOf(field);
  delete page._drafts[bucket][i];
  const cur = page.data.tasks[i] ? page.data.tasks[i][field] : undefined;
  if (e.detail.value !== cur) page.updateTask(i, { [field]: e.detail.value });
}

// 把尚未失焦提交的草稿落进 tasks（改其他字段或切走页面时调用，避免丢字）
function flush(page) {
  if (!page._drafts) return;
  const { titles, details } = page._drafts;
  if (Object.keys(titles).length === 0 && Object.keys(details).length === 0) return;
  const tasks = page.data.tasks.map((t, i) => {
    let nt = t;
    if (titles[i] !== undefined && titles[i] !== t.title) nt = Object.assign({}, nt, { title: titles[i] });
    if (details[i] !== undefined && details[i] !== t.detail) nt = Object.assign({}, nt, { detail: details[i] });
    return nt;
  });
  page._drafts = { titles: {}, details: {} };
  page.setData({ tasks });
  page.resched();
}

module.exports = { input, commit, flush };
