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

module.exports = { TASK_STATUS, parseTaskEvents };
