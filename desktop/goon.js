// 三狗追踪：抓 eftarkov /goon 的社区上报 + 各图刷率（只读展示，数据版权归该站）
const https = require("https");
const fs = require("fs");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const URL_GOON = "https://www.eftarkov.com/goon";
const MAP_CN = { customs: "海关", woods: "森林", lighthouse: "灯塔", shoreline: "海岸线" };

function stripTags(s) {
  return String(s || "").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim();
}

function parseGoon(html) {
  // 最新上报：<div class="goon-report-row"><strong>海关</strong><span>线上</span><span>上报人</span><time>9 小时前</time>
  const rows = [];
  const re = /<div class="goon-report-row">\s*<strong>([^<]*)<\/strong>\s*<span>([^<]*)<\/span>\s*<span>([^<]*)<\/span>\s*<time>([^<]*)<\/time>/g;
  let m;
  while ((m = re.exec(html)) && rows.length < 12) {
    rows.push({ map: stripTags(m[1]), env: stripTags(m[2]), by: stripTags(m[3]), time: stripTags(m[4]) });
  }
  // 刷率：三狗刷新率 → PVE / PVP / 赛季 三档，每档四张图
  const rates = {};
  const seg = html.split("三狗刷新率")[1] || "";
  const segEnd = seg.split("三狗成员")[0] || seg;
  const rateRe = /(PVE|PVP|赛季)[\s\S]{0,400}?海关[\s\S]{0,80}?(\d+)%[\s\S]{0,200}?森林[\s\S]{0,80}?(\d+)%[\s\S]{0,200}?灯塔[\s\S]{0,80}?(\d+)%[\s\S]{0,200}?海岸线[\s\S]{0,80}?(\d+)%/g;
  let r;
  while ((r = rateRe.exec(segEnd))) {
    rates[r[1]] = {
      customs: +r[2], woods: +r[3], lighthouse: +r[4], shoreline: +r[5],
    };
  }
  return { reports: rows, rates, fetchedAt: Date.now() };
}

function fetchGoon(cacheMs = 10 * 60 * 1000) {
  return new Promise((resolve) => {
    const req = https.get(URL_GOON, {
      headers: { "User-Agent": UA, Referer: "https://www.eftarkov.com/", "Accept-Language": "zh-CN,zh;q=0.9" },
      timeout: 12000,
    }, (res) => {
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { buf += d; });
      res.on("end", () => {
        try {
          resolve(parseGoon(buf));
        } catch (e) {
          resolve({ error: String(e) });
        }
      });
    });
    req.on("error", (e) => resolve({ error: String(e) }));
    req.on("timeout", () => { req.destroy(); resolve({ error: "timeout" }); });
  });
}

// 单文件自测：node goon.js /tmp/goon.html
if (require.main === module) {
  const file = process.argv[2];
  if (file) {
    const d = parseGoon(fs.readFileSync(file, "utf8"));
    console.log("上报条数:", d.reports.length);
    console.log(d.reports.slice(0, 5));
    console.log("刷率:", d.rates);
  } else {
    fetchGoon().then((d) => {
      console.log("上报条数:", (d.reports || []).length);
      console.log((d.reports || []).slice(0, 5));
      console.log("刷率:", d.rates);
    });
  }
}

module.exports = { fetchGoon, parseGoon };
