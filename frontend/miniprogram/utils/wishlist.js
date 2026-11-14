// 我的心愿单：把「想要的礼物」(meta.wishes) 与「已兑换记录」(meta.redeemed) 合并成一份清单。
// 去重口径：同一天 + 同一礼物名 算一条，重复次数记 count；同一条里「已得到」优先于「想要中」。
// 纯函数，不碰网络、不依赖小程序宿主，方便单测。
const FALLBACK_ICON = "🎁";
const NO_DATE = "";

// 本地时区的今天（别用 UTC 构造，跨时区/夏令时会算错一天）
function todayStr() {
  const d = new Date();
  const p = (n) => (n < 10 ? "0" + n : String(n));
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

// 兑换时间戳：日期与时间都用本地时区，别用 toISOString（UTC 会让展示时间差 8 小时）
function nowStamp() {
  const d = new Date();
  const p = (n) => (n < 10 ? "0" + n : String(n));
  return todayStr() + "T" + p(d.getHours()) + ":" + p(d.getMinutes()) + ":" + p(d.getSeconds());
}

function nameOf(r) {
  return String((r && r.name) || "").trim();
}

// date 优先，旧数据只有 ISO 的 at，再旧的数据没有日期 → 空串（归「更早」）
function dateOf(r) {
  const raw = r && (r.date || r.at || r.addedAt);
  if (typeof raw !== "string" || raw.length < 10) return NO_DATE;
  return raw.slice(0, 10);
}

function timeOf(r) {
  const raw = r && r.at;
  if (typeof raw !== "string" || raw.length < 16) return "";
  return raw.slice(11, 16);
}

function normalize(list, status) {
  return (Array.isArray(list) ? list : [])
    .filter((x) => x && nameOf(x))
    .map((x) => ({
      name: nameOf(x),
      cost: Math.max(0, Math.floor(Number(x.cost) || 0)),
      icon: String(x.icon || "") || FALLBACK_ICON,
      date: dateOf(x),
      time: status === "got" ? timeOf(x) : "",
      status,
    }));
}

function mergeWishlist(wishes, redeemed) {
  const all = normalize(wishes, "want").concat(normalize(redeemed, "got"));
  const buckets = new Map();
  all.forEach((item) => {
    const key = item.date + "|" + item.name;
    const cur = buckets.get(key);
    if (!cur) {
      buckets.set(key, {
        key,
        name: item.name,
        cost: item.cost,
        icon: item.icon,
        date: item.date,
        time: item.time,
        status: item.status,
        count: 1,
        wantCount: item.status === "want" ? 1 : 0,
        gotCount: item.status === "got" ? 1 : 0,
      });
      return;
    }
    cur.count += 1;
    if (item.status === "got") {
      cur.gotCount += 1;
      cur.status = "got";
      if (item.icon) cur.icon = item.icon;
      if (item.time) cur.time = item.time;
      if (item.cost) cur.cost = item.cost;
    } else {
      cur.wantCount += 1;
    }
  });
  const items = Array.from(buckets.values()).map((x) =>
    Object.assign({}, x, {
      got: x.status === "got",
      costText: (x.status === "got" ? "−" : "") + x.cost + " 星",
      timeText: x.status === "got" ? (x.time ? x.time + " 兑换" : "已兑换") : "加入心愿",
      countText: x.count > 1 ? "×" + x.count : "",
    })
  );
  // 日期倒序（无日期排最后）；同一天里已得到在前，再按名称稳定排序
  items.sort((a, b) => {
    if (a.date !== b.date) return a.date > b.date ? -1 : 1;
    if (a.status !== b.status) return a.status === "got" ? -1 : 1;
    return a.name.localeCompare(b.name, "zh");
  });
  return items;
}

function labelOf(date, today) {
  if (!date) return "更早";
  const parts = String(date).split("-").map(Number);
  if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) return "更早";
  const md = parts[1] + "月" + parts[2] + "日";
  return date === today ? "今天 · " + md : md;
}

function groupByDate(items, today) {
  const groups = [];
  const byLabel = new Map();
  (Array.isArray(items) ? items : []).forEach((it) => {
    const label = labelOf(it.date, today);
    if (!byLabel.has(label)) {
      const g = { label, items: [] };
      byLabel.set(label, g);
      groups.push(g);
    }
    byLabel.get(label).items.push(it);
  });
  return groups;
}

function summary(items) {
  const list = Array.isArray(items) ? items : [];
  const want = list.filter((x) => !x.got).length;
  const got = list.filter((x) => x.got).length;
  const spent = list.reduce((s, x) => s + x.cost * x.gotCount, 0);
  return { want, got, total: list.length, spent };
}

function filterItems(items, filter) {
  const list = Array.isArray(items) ? items : [];
  if (filter === "want") return list.filter((x) => !x.got);
  if (filter === "got") return list.filter((x) => x.got);
  return list;
}

module.exports = {
  todayStr,
  nowStamp,
  dateOf,
  labelOf,
  mergeWishlist,
  groupByDate,
  summary,
  filterItems,
  FALLBACK_ICON,
};
