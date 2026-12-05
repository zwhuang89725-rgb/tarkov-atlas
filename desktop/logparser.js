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
  rezervbase: "reserve",
  laboratory: "the-lab",
  lighthouse: "lighthouse",
  tarkovstreets: "streets-of-tarkov",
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

/* 从 application 日志文本里取「最后一次进图」记录。
 * 两种写法（新版都写，任取其一）：
 *   [Transit] Flag:Common, RaidId:..., Count:0, Locations:bigmap ->
 *   scene preset path:maps/customs_preset.bundle rcid:bigmap.scenespreset.asset
 * 返回 { raw, norm }，认不出返回 null。 */
function parseMapName(text) {
  const s = String(text || "");
  let best = null, bestAt = -1;
  const consider = (raw, at) => {
    if (at < bestAt) return;
    const key = String(raw || "").toLowerCase().trim();
    const norm = NORMS.has(key) ? key : MAP_ALIAS[key];
    if (!norm) return;
    bestAt = at;
    best = { raw, norm };
  };
  let m;
  const re1 = /\[Transit\][^\r\n]*?Locations:\s*([A-Za-z0-9_]+)/g;
  while ((m = re1.exec(s))) consider(m[1], m.index);
  const re2 = /maps\/([A-Za-z0-9_]+?)_preset\.bundle/gi;
  while ((m = re2.exec(s))) consider(m[1], m.index);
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

module.exports = { TASK_STATUS, MAP_ALIAS, parseTaskEvents, parseMapName };
