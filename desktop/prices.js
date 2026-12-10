// 跳蚤价格自动刷新
// 数据源：https://json.tarkov.dev/regular/items（公开静态 JSON，17MB）
// 只留 5 个价格字段，落到 userData/prices.json（约 300KB），24 小时刷一次。
// 失败一律静默：界面继续用包内快照，绝不因为拉不到价格而卡住或白屏。
const https = require("https");
const fs = require("fs");
const path = require("path");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
         + "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const URL_ITEMS = "https://json.tarkov.dev/regular/items";
const MAX_AGE_MS = 24 * 3600 * 1000;   // 一天一次
const FETCH_TIMEOUT = 120 * 1000;

function cachePath(app) {
  return path.join(app.getPath("userData"), "prices.json");
}

function read(app) {
  try {
    const j = JSON.parse(fs.readFileSync(cachePath(app), "utf8"));
    if (j && j.price && typeof j.price === "object") return j;
  } catch { /* 没缓存 / 缓存坏了都当没有 */ }
  return null;
}

function get(app) {
  const j = read(app);
  return j ? { price: j.price, at: j.at } : null;
}

function stale(app) {
  const j = read(app);
  return !j || (Date.now() - (j.at || 0)) > MAX_AGE_MS;
}

// 跟随最多 3 次重定向的 GET
function download(url, hops) {
  hops = hops || 0;
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      headers: { "User-Agent": UA, "Referer": "https://tarkov.dev/",
                 "Accept": "application/json, text/plain, */*" },
    }, (res) => {
      const code = res.statusCode || 0;
      if (code >= 300 && code < 400 && res.headers.location && hops < 3) {
        res.resume();
        const next = new URL(res.headers.location, url).toString();
        return resolve(download(next, hops + 1));
      }
      if (code !== 200) { res.resume(); return reject(new Error("HTTP " + code)); }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    });
    req.on("error", reject);
    req.setTimeout(FETCH_TIMEOUT, () => req.destroy(new Error("timeout")));
  });
}

function extractPrice(items) {
  const price = {};
  for (const id in items) {
    const it = items[id] || {};
    price[id] = [
      it.avg24hPrice || 0,
      it.lastLowPrice || 0,
      it.lastOfferCount || 0,
      it.minLevelForFlea === undefined || it.minLevelForFlea === null ? -1 : it.minLevelForFlea,
      it.basePrice || 0,
    ];
  }
  return price;
}

// 强制刷新一次；成功返回 {price, at}，失败抛错（调用方决定安静地忽略）
async function refresh(app) {
  const buf = await download(URL_ITEMS);
  let json;
  try { json = JSON.parse(buf.toString("utf8")); }
  catch { throw new Error("返回的不是 JSON（可能被拦了）"); }
  const items = (json && json.data && json.data.items) || null;
  if (!items) throw new Error("数据结构不对，缺 data.items");
  const payload = { at: Date.now(), source: "json.tarkov.dev", price: extractPrice(items) };
  const tmp = cachePath(app) + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(payload));
  fs.renameSync(tmp, cachePath(app));   // 原子替换，避免半截文件
  return { price: payload.price, at: payload.at };
}

module.exports = { get, stale, refresh, cachePath };
