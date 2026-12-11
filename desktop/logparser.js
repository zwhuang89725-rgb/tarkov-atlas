"use strict";
/* 塔科夫日志解析（纯文本，无 Electron 依赖，方便单测）
 *
 * 任务开始/失败/完成时，服务端会推一条 ChatMessageReceived：
 *   <时间戳>|...|push-notifications|Got notification | ChatMessageReceived
 *   { "type": "new_message", "eventId": "...", "message": { "type": 12,
 *     "templateId": "<任务ID> successMessageText", "text": "quest started", ... } }
 * message.type: 10=任务开始 11=任务失败 12=任务完成
 * templateId 的前 24 位十六进制就是任务 ID（与 tarkov.dev 的 task.id 一致）。
 */

const TASK_STATUS = { 10: "started", 11: "failed", 12: "done" };

/* 游戏内部地图名 → 项目里的 norm 键。
 * 同一个世界坐标区间会同时落在好几张图的 bounds 里（中心区/工厂/迷宫几乎完全重叠），
 * 所以光靠截图坐标反推地图一定会错。日志里进图时写的地图名才是唯一可靠来源。 */
const MAP_ALIAS = {
  bigmap: "customs",
  factory4_day: "factory",
  factory4_night: "night-factory",
  factory_day: "factory",
  factory_night: "night-factory",
  woods: "woods",
  shoreline: "shoreline",
  interchange: "interchange",
  shopping_mall: "interchange",  // 立交桥的 scene preset 叫 shopping_mall
  rezervbase: "reserve",
  laboratory: "the-lab",
  lighthouse: "lighthouse",
  tarkovstreets: "streets-of-tarkov",
  city: "streets-of-tarkov",       // 街区的 scene preset 叫 city，不是 tarkovstreets
  sandbox: "ground-zero",
  sandbox_high: "ground-zero-21",
  labyrinth: "the-labyrinth",
  terminal: "terminal",
  icebreaker: "icebreaker",
};

// 本身已是合法 norm 的（scene preset 里常直接写 customs / woods）
const NORMS = new Set([
  "ground-zero", "ground-zero-21", "reserve", "streets-of-tarkov", "night-factory",
  "the-lab", "the-lab-dark", "infected-lab", "factory", "infected-factory", "woods",
  "customs", "shoreline", "lighthouse", "terminal", "icebreaker", "interchange",
  "the-labyrinth",
]);

/* 会话目录名 → 开始时间戳（毫秒）。
 * 游戏写的是 log_YYYY.MM.DD_H-M-S_<版本>，时/分/秒都不补零：
 *   log_2026.12.08_8-41-43_...   ← 早上 8 点
 *   log_2026.12.08_14-28-51_...  ← 下午 14 点
 * 直接按字符串排序 '8' > '1'，会把早上那场排到下午之后，于是永远盯着旧会话。
 * 必须解析成时间再比。 */
function sessionStart(name) {
  const m = /^log_(\d{4})\.(\d{2})\.(\d{2})_(\d{1,2})-(\d{1,2})-(\d{1,2})/.exec(String(name || ""));
  if (!m) return 0;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

/* 会话列表按开始时间升序（旧→新）。名字认不出的（时间 0）排最前，不干扰正常会话。 */
function sortSessions(names) {
  return (names || []).slice().sort((a, b) => {
    const d = sessionStart(a) - sessionStart(b);
    return d !== 0 ? d : String(a).localeCompare(String(b));
  });
}

/* 取一行的时间戳前缀（日志每行形如 2026-12-08 15:14:14.899|版本|Info|...） */
function lineTs(s, at) {
  const start = s.lastIndexOf("\n", at) + 1;
  const m = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})/.exec(s.slice(start, start + 40));
  return m ? m[1] : null;
}

/* 从 application 日志文本里取「最后一次进图」记录。
 * 三种写法（越靠后越权威）：
 *   TRACE-NetworkGameCreate ... Location:TarkovStreets, ...  ← 真值来源，优先
 *   [Transit] Flag:Common, RaidId:..., Count:0, Locations:bigmap ->
 *   scene preset path:maps/customs_preset.bundle rcid:bigmap.scenespreset.asset
 * 返回 { raw, norm, ts }，认不出返回 null。 */
function parseMapName(text) {
  const s = String(text || "");
  let best = null, bestAt = -1, bestWeight = -1;
  const consider = (raw, at, weight) => {
    const key = String(raw || "").toLowerCase().trim();
    const norm = NORMS.has(key) ? key : MAP_ALIAS[key];
    if (!norm) return;
    // 以日志位置为主：后写的才是当前这一局。
    // 权重只在同一位置（同一条日志）里决定取舍——绝不能拿权重盖过时间，
    // 否则「同一个 application log 里先玩街区、后进立交桥」时，旧的
    // Location 行会压住新的 [Transit] Locations 行，地图永远停在上一张。
    if (at < bestAt || (at === bestAt && weight <= bestWeight)) return;
    bestAt = at;
    bestWeight = weight;
    best = { raw, norm, ts: lineTs(s, at) };
  };
  let m;
  // TRACE-NetworkGameCreate 里的 Location: —— 街区这类图没有 [Transit] Locations 行，
  // preset 名又叫 city，只有这条能认出来
  const re0 = /NetworkGameCreate[^\r\n]*?Location:\s*([A-Za-z0-9_]+)/g;
  while ((m = re0.exec(s))) consider(m[1], m.index, 3);
  // [Transit] 的 Locations 可能是「转移链」：Locations:bigmap -> Shoreline ->
  // Count:1 的跨图转移就是这种写法，目标图在链尾，只抓第一个词会把地图判成出发点。
  const re1 = /\[Transit\][^\r\n]*?Locations:\s*([A-Za-z0-9_ \t>-]+)/g;
  while ((m = re1.exec(s))) {
    const legs = m[1].split("->").map((x) => x.trim()).filter((x) => /^[A-Za-z0-9_]+$/.test(x));
    if (legs.length) consider(legs[legs.length - 1], m.index, 2);
  }
  const re2 = /maps\/([A-Za-z0-9_]+?)_preset\.bundle/gi;
  while ((m = re2.exec(s))) consider(m[1], m.index, 1);
  return best;
}


function parseTaskEvents(text) {
  const out = [];
  let collecting = false, buf = [], ts = null;

  const flush = () => {
    if (!collecting) { buf = []; return; }
    const body = buf.join("\n");
    buf = [];
    collecting = false;
    const s = body.indexOf("{"), e = body.lastIndexOf("}");
    if (s < 0 || e <= s) return;
    let j;
    try { j = JSON.parse(body.slice(s, e + 1)); } catch { return; }
    const m = j && j.message;
    if (!m || !TASK_STATUS[m.type] || !m.templateId) return;
    const taskId = String(m.templateId).trim().split(/\s+/)[0];
    if (!/^[0-9a-f]{24}$/i.test(taskId)) return;
    out.push({
      id: j.eventId || (m._id || "") || (taskId + "|" + m.type + "|" + ts),
      taskId,
      status: TASK_STATUS[m.type],
      ts,
    });
  };

  for (const line of String(text || "").split(/\r?\n/)) {
    const head = line.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\|(.*)$/);
    if (head) {
      flush();
      ts = head[1];
      collecting = /Got notification \| ChatMessageReceived\s*$/.test(head[2]);
      continue;
    }
    if (collecting) buf.push(line);
  }
  flush();
  return out;
}

module.exports = {
  TASK_STATUS, MAP_ALIAS, parseTaskEvents, parseMapName, sessionStart, sortSessions,
};
