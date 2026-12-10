// TarkovAtlas · Electron 主进程
// 职责：开窗口 / 监视塔科夫截图目录 / 解析文件名坐标 / 推给界面
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require("electron");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const { TASK_STATUS, parseTaskEvents, parseMapName, sessionStart, sortSessions } = require("./logparser");
const { fetchGoon } = require("./goon");
const updater = require("./updater");
const prices = require("./prices");

// 说明：曾为排查任务页"透明叠层"问题关过硬件加速，后来定位到真因是 CSS 类名冲突
// （表格行 class="live" 命中了地图浮层的 .live{position:absolute}），已恢复硬件加速。
// 如再遇到渲染残留可临时打开下面这行。
// app.disableHardwareAcceleration();

// 新手任务：只在新档（wipe / 转生）时重新接，用来推断"当前档从哪一刻开始"
const STARTER_TASKS = new Set([
  "5936d90786f7742b1420ba5b",   // 首秀
  "5d2495a886f77425cd51e403",   // 介绍
  "657315ddab5a49b71f098853",   // 新手上路
]);

let win = null;
let guideWin = null;   // 攻略内嵌窗口（打开 eftarkov 这类外站）
let watchDir = null;
let watcher = null;
let lastFile = null;

const DEFAULT_SHOT_DIR = path.join(
  os.homedir(), "Documents", "Escape from Tarkov", "Screenshots"
);

// 文件名格式（EFT 1.0）：
//   2026-08-04[19-19]_103.09, 23.61, -86.76_0.01132, -0.65048, 0.00969, 0.75938_10.26 (0).png
//   时间_位置xyz_四元数xyzw_视场角.png   （部分老版本中间会多一段地图名）
function parseShotName(name) {
  const base = name.replace(/\.(png|jpg|jpeg)$/i, "");
  const parts = base.split("_");
  if (parts.length < 3) return null;
  const numList = (s) =>
    s.split(",").map((v) => parseFloat(v.trim())).filter((v) => !Number.isNaN(v));
  let pos = null, quat = null, fov = null;
  for (let i = 1; i < parts.length; i++) {
    const nums = numList(parts[i]);
    if (!pos && nums.length === 3) pos = nums;
    else if (!quat && nums.length === 4) quat = nums;
    else if (fov === null && nums.length === 1) fov = nums[0];
  }
  if (!pos) return null;
  // 老版本文件名里带地图名（如 _customs_）
  const mapHint = parts.slice(1).find((p) => /^[a-z][a-z0-9-]+$/.test(p.trim())) || null;
  return { file: name, x: pos[0], y: pos[1], z: pos[2], quat, fov, mapHint, mtime: null };
}

function scanOnce(dir, notify = true) {
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g)$/i.test(f));
  } catch (e) {
    return null;
  }
  if (!files.length) return null;
  // 取最新一张
  let newest = null, newestTime = 0;
  for (const f of files) {
    const p = path.join(dir, f);
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    if (st.mtimeMs > newestTime) { newestTime = st.mtimeMs; newest = f; }
  }
  if (!newest) return null;
  const parsed = parseShotName(newest);
  if (!parsed) return null;
  parsed.mtime = newestTime;
  // 附上日志读到的当前地图：前端优先按它选图（截图坐标范围会重叠，反推会认错图）
  // 按这张截图的时间对会话——游戏刚重启时「截图所属会话」和「最新会话」可能不是同一场
  const lm = mapForShot(newestTime) || currentMap;
  parsed.logMap = lm ? lm.norm : null;
  lastPos = parsed;          // 小地图后开也要能立刻显示当前位置
  if (lastFile !== newest) {
    lastFile = newest;
    if (notify) send("position", parsed);
  }
  return parsed;
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  // 小地图浮窗是同一条数据流的第二个订阅者（position / current-map 都要收到）
  if (miniWin && !miniWin.isDestroyed()) miniWin.webContents.send(channel, payload);
}

function log(...args) {
  try {
    fs.appendFileSync(path.join(app.getPath("userData"), "watch.log"),
      new Date().toISOString() + " " + args.join(" ") + "\n");
  } catch {}
}

// Windows 上 fs.watch 对部分目录不触发，改用 1 秒轮询最新文件（更稳）
function startWatch(dir) {
  stopWatch();
  watchDir = dir;
  if (!dir) return;
  let lastMtime = 0;
  scanOnce(dir, false); // 初始化 lastFile
  try { lastMtime = latestMtime(dir); } catch {}
  log("watch start", dir, "lastMtime", lastMtime);
  let ticks = 0;
  watcher = setInterval(() => {
    ticks++;
    if (ticks % 5 === 0) log("tick", ticks, "latest", latestMtime(dir));
    try {
      const m = latestMtime(dir);
      if (m > lastMtime) {
        lastMtime = m;
        const f = scanOnce(dir, true);
        log("poll new file", f && f.file, f && f.x, f && f.z);
      }
    } catch (e) { log("poll error", String(e)); }
  }, 1000);
}

function latestMtime(dir) {
  let newest = 0;
  for (const f of fs.readdirSync(dir)) {
    if (!/\.(png|jpe?g)$/i.test(f)) continue;
    try {
      const st = fs.statSync(path.join(dir, f));
      if (st.mtimeMs > newest) newest = st.mtimeMs;
    } catch {}
  }
  return newest;
}

function stopWatch() {
  if (watcher) { clearInterval(watcher); watcher = null; }
}

/* ================= 任务进度：解析游戏日志 =================
 * 塔科夫的任务开始/失败/完成，服务端会推一条 ChatMessageReceived，
 * 落在 <游戏目录>/Logs/log_<时间>/...push-notifications_000.log 里：
 *   message.type 10=开始 11=失败 12=完成，templateId = "<任务ID> successMessageText"
 * 只读日志文件，不碰游戏进程/内存。
 */
let logDir = null;
let logTimer = null;
let currentMap = null;      // 日志里读到的当前地图 { raw, norm }
let currentMapSession = null;  // 上面这个地图属于哪个日志会话
let appMtime = 0;           // application 日志上次读到的 mtime，没变就不重解析
const seenEvents = new Set();   // eventId 去重，防止重扫重复推送
const fileSize = new Map();     // 文件 -> 已读字节数

function cfgPath() { return path.join(app.getPath("userData"), "atlas-config.json"); }
function loadCfg() {
  try {
    // 去掉可能的 UTF-8 BOM（Windows 手改配置时常见，JSON.parse 会直接报错）
    const raw = fs.readFileSync(cfgPath(), "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch { return {}; }
}
function saveCfg(patch) {
  const c = { ...loadCfg(), ...patch };
  try { fs.writeFileSync(cfgPath(), JSON.stringify(c, null, 2)); } catch {}
  return c;
}

/* 会话目录按「开始时间」排序（不是字符串）。游戏的名字里时/分/秒不补零，
 * 字符串排序会把 log_..._8-41-43 排到 log_..._14-28-51 之后，导致常年读旧会话。 */
function listSessions(dir) {
  try {
    const names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^log_\d{4}/.test(d.name))
      .map((d) => d.name);
    return sortSessions(names);
  } catch { return []; }
}

/* 同一类日志可能轮转出多个（application_000.log / _001.log），取 mtime 最新的那个 */
function newestFile(full, test) {
  try {
    let best = null, bestT = -1;
    for (const n of fs.readdirSync(full)) {
      if (!test(n)) continue;
      let st;
      try { st = fs.statSync(path.join(full, n)); } catch { continue; }
      if (st.mtimeMs > bestT) { bestT = st.mtimeMs; best = n; }
    }
    return best ? path.join(full, best) : null;
  } catch { return null; }
}

function notifFile(dir, session) {
  return newestFile(path.join(dir, session), (n) => n.includes("push-notifications"));
}

// 同一场会话里的 application 日志：进图时会写地图名
function appLogFile(dir, session) {
  return newestFile(path.join(dir, session), (n) => /application.*\.log$/i.test(n));
}

// 读文件末尾 N 字节（application 日志动辄几 MB，只看尾部就能判断"最后一次进图"）
function readTail(file, bytes) {
  try {
    const st = fs.statSync(file);
    const start = Math.max(0, st.size - bytes);
    const len = st.size - start;
    if (len <= 0) return "";
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    fs.closeSync(fd);
    return buf.toString("utf8");
  } catch { return ""; }
}

/* 刷新「当前地图」。地图名只从游戏日志拿：
 * 各图的世界坐标区间大量重叠（中心区 / 工厂 / 迷宫几乎同一片），
 * 光用截图坐标反推一定认错图；日志每局进图都会写一行，最可靠。 */
function refreshCurrentMap(session) {
  if (!logDir || !session) return null;
  if (currentMapSession !== session) {
    currentMap = null; currentMapSession = session; appMtime = 0;
  }
  const f = appLogFile(logDir, session);
  if (!f) return currentMap;
  let st;
  try { st = fs.statSync(f); } catch { return currentMap; }
  if (!st.size) return currentMap;        // 刚开游戏，日志还是空的
  if (st.mtimeMs === appMtime) return currentMap;
  appMtime = st.mtimeMs;
  // 2MB 而不是 400KB：一局长会话能把进图那行挤出尾部窗口，读不到就会退回上一张图
  const hit = parseMapName(readTail(f, 2 * 1024 * 1024));
  if (!hit) return currentMap;
  const changed = !currentMap || currentMap.norm !== hit.norm;
  currentMap = hit;
  if (changed) {
    log("map ->", hit.raw, hit.norm, hit.ts || "");
    send("current-map", { ...hit, session });
  }
  return currentMap;
}

/* 这张截图该用哪场会话的地图名。
 * 取开始时间不晚于截图的最后一场；但如果截图比「最新一场会话」还早（重扫、切目录
 * 时带出来的旧图），就不要拿它去翻地图——否则界面会莫名跳回上一场的图。 */
function mapForShot(ms) {
  if (!logDir) return currentMap;
  const ss = listSessions(logDir);
  if (!ss.length) return currentMap;
  const newest = ss[ss.length - 1];
  const tNew = sessionStart(newest);
  if (!ms || !tNew || ms >= tNew) return refreshCurrentMap(newest);
  return currentMap;
}

// 转生/手动重置后的时间断点：只认这之后的任务事件
function eventSince() {
  const v = (loadCfg().eventSince || "").trim();
  return v;
}

function afterSince(ev) {
  const since = eventSince();
  if (!since) return true;
  return String(ev.ts || "") > since;
}

// 只读文件增量（大小没变就跳过），返回新事件
function scanFile(file) {
  let st;
  try { st = fs.statSync(file); } catch { return []; }
  if (!st.size || fileSize.get(file) === st.size) return [];
  fileSize.set(file, st.size);
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch { return []; }
  const evs = [];
  for (const ev of parseTaskEvents(text)) {
    if (seenEvents.has(ev.id)) continue;
    seenEvents.add(ev.id);
    evs.push(ev);
  }
  return evs;
}

function logEnv() {
  const exists = !!(logDir && fs.existsSync(logDir));
  return {
    logDir,
    exists,
    sessions: exists ? listSessions(logDir).length : 0,
    events: seenEvents.size,
  };
}

function startLogWatch(dir) {
  if (logTimer) { clearInterval(logTimer); logTimer = null; }
  logDir = dir || null;
  if (!logDir || !fs.existsSync(logDir)) { log("logwatch: no log dir"); send("log-env", logEnv()); return; }
  saveCfg({ logDir });

  // 首次全量回填：按会话时间顺序把历史任务事件都读一遍
  const all = [];
  let latestStarter = null;
  for (const s of listSessions(logDir)) {
    const f = notifFile(logDir, s);
    if (!f) continue;
    for (const ev of scanFile(f)) {
      ev.session = s;
      all.push(ev);
      if (ev.status === "started" && STARTER_TASKS.has(ev.taskId)) {
        if (!latestStarter || String(ev.ts) > latestStarter) latestStarter = ev.ts;
      }
    }
  }
  all.sort((a, b) => String(a.ts || "").localeCompare(String(b.ts || "")));
  const kept = all.filter(afterSince);
  const dropped = all.length - kept.length;
  all.length = 0;
  all.push(...kept);
  if (dropped) log("事件断点过滤", dropped, "条（转生/重置前）");
  if (all.length) send("task-events", { events: all.slice(-4000), backfill: true });
  send("log-env", logEnv());
  log("logwatch start", logDir, "backfill", all.length);

  // 立刻算一次当前地图，别等 2 秒轮询（软件是新开的、游戏早就在图里时尤其要紧）
  try {
    const ss = listSessions(logDir);
    if (ss.length) refreshCurrentMap(ss[ss.length - 1]);
  } catch {}

  // 检测到比当前断点更新的"新档起点"，提示用户（同一天不提示，避免误报）
  try {
    const since = (loadCfg().eventSince || "").trim();
    const day = (v) => String(v || "").slice(0, 10);
    if (latestStarter && (!since || (String(latestStarter) > since && day(latestStarter) !== day(since)))) {
      log("new-epoch SEND", latestStarter);
      setTimeout(() => send("new-epoch", { ts: latestStarter, since }), 300);
    }
  } catch {}

  // 之后只盯最新一场会话的推送日志
  logTimer = setInterval(() => {
    try {
      const ss = listSessions(logDir);
      const last = ss[ss.length - 1];
      if (!last) return;
      // 先刷新当前地图（进图会写日志），再处理任务事件
      refreshCurrentMap(last);
      const f = notifFile(logDir, last);
      if (!f) return;
      const evs = scanFile(f).filter(afterSince).map((e) => ({ ...e, session: last }));
      if (evs.length) {
        log("task events", evs.length);
        send("task-events", { events: evs });
        send("log-env", logEnv());
      }
    } catch (e) { log("logwatch error", String(e)); }
  }, 2000);
}

// 找游戏目录：配置 → 扫盘（游戏常以管理员启动，读不到进程路径）→ 进程路径
function scanForLogDir(cb) {
  const roots = [];
  for (const d of "CDEFGH") {
    const r = d + ":\\";
    if (fs.existsSync(r)) roots.push(r);
  }
  const skipC = /^(Windows|Program Files|Program Files \(x86\)|ProgramData|Users|Recovery|PerfLogs|\$Recycle\.Bin|System Volume Information)$/i;
  const hits = [];
  const hasGame = (dir) => fs.existsSync(path.join(dir, "EscapeFromTarkov.exe")) &&
                        fs.existsSync(path.join(dir, "Logs"));
  for (const root of roots) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (root === "C:\\" && skipC.test(e.name)) continue;
      const dir = path.join(root, e.name);
      if (hasGame(dir)) { hits.push(path.join(dir, "Logs")); continue; }
      let subs = [];
      try { subs = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const s of subs) {
        if (!s.isDirectory()) continue;
        const d2 = path.join(dir, s.name);
        if (hasGame(d2)) hits.push(path.join(d2, "Logs"));
      }
    }
  }
  if (!hits.length) return cb(null);
  // 多份就取最近还在写的那份
  const newest = (d) => {
    try {
      return Math.max(0, ...fs.readdirSync(d, { withFileTypes: true })
        .filter((x) => x.isDirectory())
        .map((x) => fs.statSync(path.join(d, x.name)).mtimeMs));
    } catch { return 0; }
  };
  hits.sort((a, b) => newest(b) - newest(a));
  cb(hits[0]);
}

function detectLogDir(cb) {
  const cfg = loadCfg();
  if (cfg.logDir && fs.existsSync(cfg.logDir)) return cb(cfg.logDir);
  scanForLogDir((found) => {
    if (found) { log("log dir by scan", found); return cb(found); }
    execFile("powershell", ["-NoProfile", "-Command",
      "(Get-Process EscapeFromTarkov -ErrorAction SilentlyContinue | Select-Object -First 1).Path"],
      { windowsHide: true, timeout: 10000 }, (_err, stdout) => {
        const p = String(stdout || "").trim();
        if (p && /EscapeFromTarkov\.exe$/i.test(p)) {
          const d = path.join(path.dirname(p), "Logs");
          if (fs.existsSync(d)) return cb(d);
        }
        log("log dir not found");
        cb(null);
      });
  });
}


function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 920, minWidth: 900, minHeight: 620,
    backgroundColor: "#0f1113",
    title: "TarkovAtlas",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, "renderer", "index.html"));
  // 外链一律交给系统浏览器：应用内 window.open 会新开一个 Electron 窗口，
  // 而 Fandom 有 Cloudflare 验证，用户看到的就是「点进去一片空白」。
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) openExternalSafe(url);
    return { action: "deny" };
  });
  // 页面内 iframe/脚本想整页跳走时同样拦住（应用本身只允许本地文件）
  win.webContents.on("will-navigate", (e, url) => {
    if (/^file:/i.test(url)) return;
    e.preventDefault();
    if (/^https?:\/\//i.test(url)) openExternalSafe(url);
  });
  // F12 / Ctrl+Shift+I 打开开发者工具（排查界面元素用）
  win.webContents.on("before-input-event", (e, input) => {
    if (input.type !== "keyDown") return;
    const k = String(input.key || "").toLowerCase();
    if (k === "f12" || (input.control && input.shift && k === "i")) {
      win.webContents.toggleDevTools();
      e.preventDefault();
    }
  });
  win.webContents.on("console-message", (_e, level, message) => {
    log("console[" + level + "]", String(message).slice(0, 300));
  });
  win.on("closed", () => { win = null; });
}

/* ---------- 小地图浮窗（画中画） ----------
 * 独立置顶窗口：圆角方形、不占任务栏、开完不抢焦点。
 * 只画底图 + 自己（含朝向/短轨迹）+ 撤离点，跟着定位平移，不缩放。
 * 能盖住游戏的前提是游戏用「全屏无边框」；独占全屏会盖住任何置顶窗（Windows 的规则）。
 */
let miniWin = null;
let lastPos = null;          // 最近一次解析出的位置（后开的小窗要立刻能画）
let miniSize = 420;          // 正方形边长；= / - 热键按 40 一档调

function createMini() {
  if (miniWin && !miniWin.isDestroyed()) return miniWin;
  const c = loadCfg();
  log("mini creating, cfgSize", c.miniSize, "xl", c.miniX, "yl", c.miniY);
  miniSize = Math.max(240, Math.min(900, +c.miniSize || 420));
  const opt = {
    width: miniSize, height: miniSize,
    frame: false, transparent: true, backgroundColor: "#00000000",
    // resizable 必须是 true：frameless 窗口在 Windows 上 resizable:false 时
    // 程序化 setSize/setBounds 会被忽略，「左下角拖拽缩放」和 = / - 就都失效了
    resizable: true, minWidth: 240, minHeight: 240, maxWidth: 900, maxHeight: 900,
    maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, hasShadow: false, show: false, title: "Atlas 小地图",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,     // 游戏在前台时浏览器会把后台窗口降频，小窗要一直跟
    },
  };
  if (typeof c.miniX === "number" && typeof c.miniY === "number") { opt.x = c.miniX; opt.y = c.miniY; }
  miniWin = new BrowserWindow(opt);
  miniWin.setAlwaysOnTop(true, "screen-saver");
  // 上次的位置可能来自另一套分辨率/另一台显示器，开之前先夹一次
  if (typeof c.miniX === "number" && typeof c.miniY === "number") {
    const [cx, cy] = clampMiniPos(c.miniX, c.miniY);
    miniWin.setPosition(cx, cy, false);
  }
  miniWin.loadFile(path.join(__dirname, "renderer", "mini.html"));
  miniWin.once("ready-to-show", () => { if (miniWin && !miniWin.isDestroyed()) miniWin.showInactive(); });
  miniWin.webContents.on("did-finish-load", () => {
    if (!miniWin || miniWin.isDestroyed()) return;
    miniWin.webContents.send("mini-init", { mapNorm: currentMap ? currentMap.norm : null, size: miniSize });
    if (lastPos) miniWin.webContents.send("position", lastPos);
    if (miniSyncCache) miniWin.webContents.send("mini-sync", miniSyncCache);   // 小窗后开也补上标点
    registerHotkeys();      // 小窗开着才注册 = / -（否则会在别处吞掉按键）
    log("mini open", miniSize);
  });
  miniWin.on("move", () => {
    if (!miniWin || miniWin.isDestroyed()) return;
    // 拖动时每帧都会触发，写配置要防抖，否则一路拖一路写盘
    // 注意用 move 不用 moved：moved 在部分平台/程序化 setPosition 时不触发
    clearTimeout(miniWin._posTimer);
    miniWin._posTimer = setTimeout(() => {
      if (!miniWin || miniWin.isDestroyed()) return;
      const [nx, ny] = miniWin.getPosition();
      saveCfg({ miniX: nx, miniY: ny });     // 记住位置，下次开在原地
    }, 400);
  });
  miniWin.on("closed", () => {
    miniWin = null;
    saveCfg({ miniOpen: false });
    registerHotkeys();
    log("mini closed");
  });
  return miniWin;
}

function closeMini() {
  if (miniWin && !miniWin.isDestroyed()) miniWin.close();
  miniWin = null;
}

function toggleMini() {
  if (miniWin && !miniWin.isDestroyed()) { closeMini(); return false; }
  createMini();
  saveCfg({ miniOpen: true });
  return true;
}

function resizeMini(delta) {
  if (!miniWin || miniWin.isDestroyed()) return miniSize;
  miniSize = Math.max(240, Math.min(900, (miniSize || 420) + delta));
  miniWin.setSize(miniSize, miniSize, false);
  saveCfg({ miniSize });
  // 窗口尺寸变了要让 Leaflet 重新量一次，否则底图按旧尺寸算、整体错位
  miniWin.webContents.executeJavaScript("window.ATLAS_MINI_RESIZE && window.ATLAS_MINI_RESIZE()").catch(() => {});
  return miniSize;
}

/* 拖动时把窗口夹在所有显示器的并集里，至少留 80px 能抓回来（防止拖到看不见的地方） */
function clampMiniPos(x, y) {
  try {
    const { screen } = require("electron");
    const ds = screen.getAllDisplays();
    if (!ds.length) return [Math.round(x), Math.round(y)];
    const minX = Math.min(...ds.map((d) => d.bounds.x));
    const minY = Math.min(...ds.map((d) => d.bounds.y));
    const maxX = Math.max(...ds.map((d) => d.bounds.x + d.bounds.width));
    const maxY = Math.max(...ds.map((d) => d.bounds.y + d.bounds.height));
    const keep = 80;
    return [
      Math.max(minX - miniSize + keep, Math.min(maxX - keep, Math.round(x))),
      Math.max(minY, Math.min(maxY - keep, Math.round(y))),
    ];
  } catch (e) {
    return [Math.round(x), Math.round(y)];
  }
}

app.whenReady().then(async () => {
  createWindow();
  log("argv", process.argv.join(" "));

  // 跳蚤价格：启动 20 秒后静默检查一次，24 小时内刷过就只把缓存推给界面。
  // 放延迟里是为了不和首屏抢带宽（全量 items 有 17MB）。
  setTimeout(async () => {
    const cached = prices.get(app);
    if (cached && !prices.stale(app)) { send("prices", cached); return; }
    try {
      const r = await prices.refresh(app);
      send("prices", r);
      log("prices auto refresh ok", Object.keys(r.price || {}).length);
    } catch (e) {
      log("prices auto refresh fail", (e && e.message) || e);
    }
  }, 20000);

  /* 小地图自检（远程验证用）：
   *   --mini                 启动就开小窗
   *   --mini-map=<norm>      指定地图（没游戏日志时用来出图）
   *   --mini-pos=x,z         伪造一次定位（验证玩家箭头与跟随）
   *   --mini-snap=<png>      截小窗的图
   *   --mini-dump=<json>     导出小窗状态（地图/缩放/箭头数/轨迹长度）
   *   --mini-quit            自检结束退出
   */
  const miniSelfCheck = process.argv.find((a) =>
    a === "--mini" || a.startsWith("--mini-snap=") || a.startsWith("--mini-dump=") || a.startsWith("--mini-map="));
  if (miniSelfCheck) {
    log("mini selfcheck mode", process.argv.join(" ").slice(0, 120));
    setTimeout(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const p = (k) => (process.argv.find((a) => a.startsWith(k)) || "").split("=").slice(1).join("=");
      try {
        if (!miniWin) { createMini(); saveCfg({ miniOpen: true }); }
        await wait(2500);
        if (!miniWin || miniWin.isDestroyed()) { console.log("MINI_NOWIN"); if (process.argv.includes("--mini-quit")) app.quit(); return; }
        const mp = p("--mini-map=");
        if (mp) { await miniWin.webContents.executeJavaScript(`window.ATLAS_MINI_OPEN && window.ATLAS_MINI_OPEN(${JSON.stringify(mp)})`).catch(() => {}); await wait(1800); }
        const pos = p("--mini-pos=");
        if (pos) {
          const [mx, mz] = pos.split(",").map(Number);
          await miniWin.webContents.executeJavaScript(
            `window.ATLAS_MINI_POS && window.ATLAS_MINI_POS(${mx}, ${mz}, ${JSON.stringify(mp || null)})`
          ).catch((e) => log("mini pos fail", String(e)));
          await wait(900);
        }
        // 左下角拖拽缩放：走与界面相同的 IPC 路径
        const sz = p("--mini-sizer=");
        if (sz) {
          await miniWin.webContents.executeJavaScript(
            `window.ATLAS_MINI_SIZER && window.ATLAS_MINI_SIZER(${Number(sz)})`
          ).catch((e) => log("mini sizer fail", String(e)));
          await wait(800);
        }
        // 标点同步：在主窗里点两行图层（钥匙门 / PMC 出生点），看小窗是否跟着变
        if (process.argv.includes("--mini-pins-test") && win) {
          const r = await win.webContents.executeJavaScript(`(function(){
            const keys = ['locks','spawnPmc'];
            const out = [];
            keys.forEach(function(k){
              const row = document.querySelector('.layer-row[data-k="' + k + '"]');
              if (row) { row.click(); out.push(k); }
            });
            return out.join(',') || 'none';
          })()`).catch((e) => "ERR " + e.message);
          log("mini pins test click", String(r));
          await wait(1600);
        }
        const dumpArg = p("--mini-dump=");
        if (dumpArg) {
          const j = await miniWin.webContents.executeJavaScript(`JSON.stringify((function(){
            const st = window.ATLAS_MINI_STATE ? window.ATLAS_MINI_STATE() : {};
            const el = document.getElementById('m');
            const svg = el ? el.querySelector('svg') : null;
            st.contW = el ? Math.round(el.getBoundingClientRect().width) : -1;
            st.contH = el ? Math.round(el.getBoundingClientRect().height) : -1;
            st.svgW = svg ? Math.round(svg.getBoundingClientRect().width) : -1;
            st.pm = document.querySelectorAll('.pm').length;
            st.ex = document.querySelectorAll('.ex').length;
            st.title = (document.getElementById('mname') || {}).textContent || '';
            return st;
          })())`).catch((e) => "MINI_DUMP_ERR " + e.message);
          fs.writeFileSync(dumpArg, j);
          console.log("MINI_DUMP " + j);
          log("mini dump", j);
          // 窗口真实位置/大小只能从主进程拿（渲染层看不到）
          try {
            const o = JSON.parse(j);
            o.winPos = miniWin.getPosition();
            o.winSize = miniWin.getSize();
            fs.writeFileSync(dumpArg, JSON.stringify(o));
            console.log("MINI_WINPOS " + o.winPos.join(",") + " size " + o.winSize.join("x"));
          } catch (e) {}
        }
        const snapArg = p("--mini-snap=");
        if (snapArg) {
          const png = await miniWin.webContents.capturePage();
          fs.writeFileSync(snapArg, png.toPNG());
          console.log("MINI_SNAP_OK " + snapArg);
        }
      } catch (e) {
        console.log("MINI_SNAP_FAIL " + (e && e.message));
      } finally {
        if (process.argv.includes("--mini-quit")) app.quit();
      }
    }, 1600);
  } else {
    // 上次开着就接着开（不抢焦点）
    setTimeout(() => { try { if (loadCfg().miniOpen) createMini(); } catch (e) {} }, 1500);
  }

  // 每次启动顺手清更新残留（跳过 2 分钟内新建的：那可能是刚完成的替换脚本还在收尾）
  setTimeout(() => {
    try {
      const root = path.join(os.tmpdir(), "TarkovAtlas-update");
      const gone = updater.sweepOld(root, null, 120000);
      if (gone.length) log("update temp swept", gone.join(","));
    } catch (e) { /* 清理失败不影响启动 */ }
  }, 15000);

  // 自检模式：--snap=<png路径> 启动后抓窗口截图再退出（远程验证用）
  const snapArg = process.argv.find((a) => a.startsWith("--snap="));

  const argDir = process.argv.find((a) => a.startsWith("--shots="));
  const dir = argDir ? argDir.split("=")[1] : (loadCfg().shotDir || DEFAULT_SHOT_DIR);

  // 先把日志目录从配置里读出来。日志轮询要等界面挂好监听（下面 800ms 后）才启动，
  // 但截图定位在 startWatch 里立刻就跑——没有这个目录，第一张截图只能按坐标猜图，
  // 海关/立交桥这种坐标重叠的图必猜错。这里只取路径，不启动轮询。
  if (!logDir) {
    const savedLogDir = String(loadCfg().logDir || "").trim();
    if (savedLogDir && fs.existsSync(savedLogDir)) logDir = savedLogDir;
  }

  const exists = fs.existsSync(dir);
  startWatch(exists ? dir : null);
  const first = exists ? scanOnce(dir, false) : null;

  win.webContents.once("did-finish-load", () => {
    send("env", {
      shotDir: dir,
      dirExists: exists,
      firstShot: first,
      appVersion: app.getVersion(),
      onTop: win.isAlwaysOnTop(),
      currentMap: currentMap ? currentMap.norm : null,
    });
    if (first) send("position", first);

    // 一键重置任务进度（命令行用）：写断点 + 清 renderer 记录
    const resetArg = process.argv.find((a) => a.startsWith("--reset-tasks"));
    if (resetArg) {
      setTimeout(async () => {
        const d = new Date();
        const p2 = (n) => String(n).padStart(2, "0");
        const ts = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ` +
                   `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.000`;
        saveCfg({ eventSince: ts });
        seenEvents.clear();
        fileSize.clear();
        await win.webContents.executeJavaScript(
          "(function(){ if (window.atlasResetTasks) window.atlasResetTasks(); return 1; })()"
        ).catch(() => {});
        log("reset-tasks done, breakpoint", ts);
        console.log("RESET_TASKS_OK " + ts);
      }, 2500);
    }

    // 任务进度：等界面挂好监听再开始读日志（否则回填事件会丢）
    const logsArg = process.argv.find((a) => a.startsWith("--logs="));
    setTimeout(() => {
      send("log-env", logEnv());
      if (logsArg) startLogWatch(logsArg.split("=")[1]);
      else detectLogDir((d) => startLogWatch(d));
    }, 800);

    const mapArg = process.argv.find((a) => a.startsWith("--map="));
    if (mapArg) {
      setTimeout(() => {
        const name = mapArg.split("=")[1];
        win.webContents.executeJavaScript(`window.openMapByName && window.openMapByName("${name}")`)
          .catch(() => {});
      }, 2500);
    }

    if (snapArg) {
      const out = snapArg.split("=")[1];
      const afterArg = process.argv.find((a) => a.startsWith("--snapafter="));
      const delay = afterArg ? parseInt(afterArg.split("=")[1], 10) : 4500;
      setTimeout(async () => {
        try {
          await new Promise((r) => setTimeout(r, 1500));
          // 自检：--view=map|hideout 先切视图
          const viewArg = process.argv.find((a) => a.startsWith("--view="));
          if (viewArg) {
            const v = viewArg.split("=")[1];
            await win.webContents.executeJavaScript(
              `(function(){ if (window.setView) window.setView(${JSON.stringify(v)}); return 1; })()`
            ).catch(() => {});
            await new Promise((r) => setTimeout(r, 700));
          }
          // 自检：--panel=tasks|locate|sync 先把抽屉切到指定页签再截图
          const panelArg = process.argv.find((a) => a.startsWith("--panel="));
          if (panelArg) {
            const tab = panelArg.split("=")[1];
            await win.webContents.executeJavaScript(
              `(function(){ if (window.openDrawer) window.openDrawer(${JSON.stringify(tab)}); return 1; })()`
            ).catch(() => {});
            await new Promise((r) => setTimeout(r, 900));
          }
          // 自检：--open-task=<任务ID> 打开任务详情（验证外链按钮等）
          const taskArg = process.argv.find((a) => a.startsWith("--open-task="));
          if (taskArg) {
            const tid = taskArg.split("=").slice(1).join("=");
            await win.webContents.executeJavaScript(
              `(function(){ if (window.showTaskDetail) window.showTaskDetail(${JSON.stringify(tid)}); else if (window.openDetail) window.openDetail(${JSON.stringify(tid)}); return 1; })()`
            ).catch((e) => log("open-task fail", String(e)));
            await new Promise((r) => setTimeout(r, 900));
          }
          // 自检：--click=<CSS选择器> 点击元素（验证按钮真的把链接交给系统浏览器）
          const clickArg = process.argv.find((a) => a.startsWith("--click="));
          if (clickArg) {
            const sel = clickArg.split("=").slice(1).join("=");
            const r = await win.webContents.executeJavaScript(
              `(function(){ const el=document.querySelector(${JSON.stringify(sel)}); if(!el) return "notfound"; el.click(); return "clicked:"+el.textContent.trim(); })()`
            ).catch((e) => "error:" + e.message);
            log("selfcheck click", sel, "->", String(r));
            console.log("CLICK_RESULT " + r);
            await new Promise((r2) => setTimeout(r2, 1200));
          }
          // 自检：--open-guide=<任务ID|url> 打开攻略内嵌窗口，并单独截子窗口的图
          const guideArg = process.argv.find((a) => a.startsWith("--open-guide="));
          if (guideArg) {
            const gval = guideArg.split("=").slice(1).join("=");
            const gurl = /^https?:/i.test(gval) ? gval : `https://www.eftarkov.com/task/${gval}`;
            openGuide(gurl);
            await new Promise((r) => setTimeout(r, 9000));
            if (guideWin && !guideWin.isDestroyed()) {
              try {
                const gi = await guideWin.webContents.capturePage();
                const gpath = out.replace(/\.png$/i, "-guide.png");
                fs.writeFileSync(gpath, gi.toPNG());
                console.log("GUIDE_SNAP_OK " + gpath + " url=" + guideWin.webContents.getURL());
                log("guide snap", gpath, guideWin.webContents.getURL());
              } catch (e) { log("guide snap fail", String(e)); }
            } else {
              console.log("GUIDE_SNAP_NOWIN");
            }
          }
          // 自检：--eval="<js>" 执行一段 JS 并打印结果（调试任意界面状态用）
          const evalArg = process.argv.find((a) => a.startsWith("--eval="));
          if (evalArg) {
            const code = evalArg.split("=").slice(1).join("=");
            const r = await win.webContents.executeJavaScript(`(async () => { return (${code}); })()`)
              .catch((e) => "EVAL_ERR " + e.message);
            console.log("EVAL_RESULT " + JSON.stringify(r));
            log("selfcheck eval", code.slice(0, 80), "->", JSON.stringify(r).slice(0, 200));
            await new Promise((r2) => setTimeout(r2, 400));
          }
          // 自检：--diag 输出底图渲染状态（排查「冷启动地图全黑」这类问题）
          if (process.argv.includes("--diag")) {
            const info = await win.webContents.executeJavaScript(
              `JSON.stringify((function(){
                 const m = document.getElementById('map');
                 const c = m ? m.getBoundingClientRect() : null;
                 const s = m ? m.querySelector('svg') : null;
                 const r = s ? s.getBoundingClientRect() : null;
                 const cs = s ? getComputedStyle(s) : null;
                 return {
                   contW: c ? Math.round(c.width) : -1, contH: c ? Math.round(c.height) : -1,
                   svgW: r ? Math.round(r.width) : -1, svgH: r ? Math.round(r.height) : -1,
                   svgX: r ? Math.round(r.x) : -1, svgY: r ? Math.round(r.y) : -1,
                   svgAttr: s ? {w: s.getAttribute('width'), h: s.getAttribute('height'), vb: s.getAttribute('viewBox')} : null,
                   display: cs ? cs.display : null, opacity: cs ? cs.opacity : null,
                   zoom: (window.ATLAS && window.ATLAS.map) ? window.ATLAS.map.getZoom() : null,
                   norm: (window.ATLAS && window.ATLAS.current) ? window.ATLAS.current.norm : null,
                   paths: s ? s.querySelectorAll('path,rect,polygon').length : 0
                 };
               })())`
            ).catch((e) => "DIAG_ERR " + e.message);
            console.log("DIAG " + info);
            log("diag", info);
          }
          const img = await win.webContents.capturePage();
          fs.writeFileSync(out, img.toPNG());
          const dumpArg = process.argv.find((a) => a.startsWith("--dump="));
          if (dumpArg) {
            try {
              const info = await win.webContents.executeJavaScript(
                `JSON.stringify({pm: document.querySelectorAll('.pm').length,
                  collapse: document.querySelectorAll('.player-icon').length,
                  map: window.ATLAS && window.ATLAS.current && window.ATLAS.current.norm,
                  playerMap: window.__atlasPlayerMap || null,
                  markers: window.ATLAS && window.ATLAS.markerLayer && window.ATLAS.markerLayer.getLayers().length,
                  taskPanel: !!document.getElementById('tasksync-panel'),
                  tsStatus: (document.getElementById('ts-status') || {}).innerText || '',
                  tsFeedLen: (document.getElementById('ts-feed') || {}).innerText || '',
                  doneCount: window.ATLAS && window.ATLAS.done && window.ATLAS.done.size,
                  activeCount: window.ATLAS && window.ATLAS.active && window.ATLAS.active.size,
                  activeIds: window.ATLAS && window.ATLAS.active ? [...window.ATLAS.active].slice(-12) : [],
                  activeNames: window.ATLAS && window.ATLAS.active ? [...window.ATLAS.active].slice(-6).map((id) => (window.ATLAS.taskById.get(id) || {}).n) : [],
                  pinScope: window.ATLAS && window.ATLAS.pinScope,
                  pinsOnMap: window.ATLAS && window.ATLAS.counts && window.ATLAS.counts.taskPins,
                  progress: (document.getElementById('pg-text') || {}).textContent || '',
                  overlays: [...document.querySelectorAll('[id]')].filter((el) => {
                    const s = getComputedStyle(el);
                    return (s.position === 'fixed' || s.position === 'absolute')
                      && s.display !== 'none' && s.visibility !== 'hidden' && +s.opacity > 0
                      && el.getBoundingClientRect().width > 60;
                  }).map((el) => ({ id: el.id, cls: String(el.className).slice(0, 24),
                    pos: getComputedStyle(el).position, z: getComputedStyle(el).zIndex,
                    rect: [Math.round(el.getBoundingClientRect().left), Math.round(el.getBoundingClientRect().top),
                           Math.round(el.getBoundingClientRect().width), Math.round(el.getBoundingClientRect().height)],
                    txt: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 40) }))})`);
              fs.writeFileSync(dumpArg.split("=")[1], info);
            } catch (e) { console.log("DUMP_FAIL " + e.message); }
          }
          console.log("SNAP_OK " + out);
        } catch (e) {
          console.log("SNAP_FAIL " + (e && e.message));
        } finally {
          app.quit();
        }
      }, delay);
    }
  });

  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on("window-all-closed", () => { stopWatch(); if (logTimer) clearInterval(logTimer); app.quit(); });

// ---------- IPC ----------
// 屏幕亮度 / Gamma（对应妙妙工具箱的「小蝴蝶」）
// Windows 用 gdi32.SetDeviceGammaRamp 调显示器 gamma，必须在交互式桌面里调用；
// SSH/服务会话拿不到真实显示器 DC（会返回 false），所以只能由界面按钮触发。
const GAMMA_CS = [
  "using System;",
  "using System.Runtime.InteropServices;",
  "public class AtlasGamma {",
  "  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]",
  "  public struct DD {",
  "    public int cb;",
  "    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string DeviceName;",
  "    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string DeviceString;",
  "    public int StateFlags;",
  "    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string DeviceID;",
  "    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=128)] public string DeviceKey;",
  "  }",
  "  [StructLayout(LayoutKind.Sequential)]",
  "  public struct RAMP {",
  "    [MarshalAs(UnmanagedType.ByValArray, SizeConst=256)] public ushort[] Red;",
  "    [MarshalAs(UnmanagedType.ByValArray, SizeConst=256)] public ushort[] Green;",
  "    [MarshalAs(UnmanagedType.ByValArray, SizeConst=256)] public ushort[] Blue;",
  "  }",
  '  [DllImport("gdi32.dll")] public static extern bool SetDeviceGammaRamp(IntPtr hDC, ref RAMP lpRamp);',
  '  [DllImport("gdi32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr CreateDCW(string drv, string dev, string port, IntPtr pdm);',
  '  [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr hDC);',
  '  [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hWnd);',
  '  [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);',
  '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool EnumDisplayDevices(string dev, uint n, ref DD dd, uint flags);',
  "  public static int Apply(double gamma, double bright, double contrast, int rr, int gg, int bb) {",
  "    RAMP r = new RAMP();",
  "    r.Red = new ushort[256]; r.Green = new ushort[256]; r.Blue = new ushort[256];",
  "    for (int i = 0; i < 256; i++) {",
  "      double v = 255.0 * Math.Pow(i / 255.0, 1.0 / gamma);",
  "      v += bright * 0.45;",
  "      v = (v - 128.0) * (1.0 + contrast / 100.0) + 128.0;",
  "      v = Math.Max(0, Math.Min(255, v));",
  "      double rv = Math.Min(255, v * (rr / 128.0));",
  "      double gv = Math.Min(255, v * (gg / 128.0));",
  "      double bv = Math.Min(255, v * (bb / 128.0));",
  "      r.Red[i] = (ushort)(rv * 257); r.Green[i] = (ushort)(gv * 257); r.Blue[i] = (ushort)(bv * 257);",
  "    }",
  "    // GetDC(NULL) 在 AMD + 多显示器(含 10bit 输出)环境下返回的 screen DC 不接受",
  "    // gamma ramp（恒 False）；必须按显示器取真实设备 DC。每块挂在桌面上的屏都设一遍。",
  "    int ok = 0;",
  "    uint idx = 0;",
  "    DD dd = new DD();",
  "    dd.cb = Marshal.SizeOf(typeof(DD));",
  "    while (EnumDisplayDevices(null, idx, ref dd, 0)) {",
  "      if ((dd.StateFlags & 1) != 0) {",
  '        IntPtr h = CreateDCW("DISPLAY", dd.DeviceName, null, IntPtr.Zero);',
  "        if (h != IntPtr.Zero) {",
  "          if (SetDeviceGammaRamp(h, ref r)) ok++;",
  "          DeleteDC(h);",
  "        }",
  "      }",
  "      idx++;",
  "      dd = new DD();",
  "      dd.cb = Marshal.SizeOf(typeof(DD));",
  "    }",
  "    if (ok == 0) {",
  "      IntPtr h2 = GetDC(IntPtr.Zero);",
  "      if (SetDeviceGammaRamp(h2, ref r)) ok++;",
  "      ReleaseDC(IntPtr.Zero, h2);",
  "    }",
  "    return ok;",
  "  }",
  "}",
].join("\n");

function applyGamma(p) {
  const { execFile } = require("child_process");
  const o = typeof p === "number" ? { gamma: p } : (p || {});
  const g = Math.max(0.8, Math.min(3.5, Number(o.gamma) || 1));
  const b = Math.max(-100, Math.min(100, Number(o.brightness) || 0));
  const c = Math.max(-100, Math.min(100, Number(o.contrast) || 0));
  const rr = Math.max(0, Math.min(255, Number(o.r) || 128));
  const gg = Math.max(0, Math.min(255, Number(o.g) || 128));
  const bb = Math.max(0, Math.min(255, Number(o.b) || 128));
  const args = [g.toFixed(2), b.toFixed(0), c.toFixed(0), rr, gg, bb].join(",");
  const ps = "Add-Type -TypeDefinition @'\n" + GAMMA_CS + "\n'@\n[AtlasGamma]::Apply(" + args.replace(/,/g, ",") + ")";
  const b64 = Buffer.from(ps, "utf16le").toString("base64");
  return new Promise((resolve) => {
    execFile("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", b64],
      { timeout: 15000, windowsHide: true }, (err, stdout) => {
        const out = String(stdout || "").trim();
        const n = parseInt(out, 10) || 0;   // Apply 返回成功设置的显示器数
        const ok = !err && n > 0;
        if (!ok) log("gamma fail", err ? err.message : (out || "(empty)"));
        else log("gamma applied", n, g.toFixed(2));
        resolve({ ok, displays: n, gamma: g, brightness: b, contrast: c });
      });
  });
}
ipcMain.handle("gamma-set", (_e, v) => applyGamma(v));

// 视觉方案热键：渲染层把 {key,gamma,brightness,contrast} 列表传过来，主进程全局注册
let gammaBindings = [];

/* 小地图热键（可自定义，存在 atlas-config.json 的 miniKeys 里）
 * 默认 ` 开关、= 放大、- 缩小（社区工具里最顺手的三个键位） */
const MINI_KEY_DEFAULT = { toggle: "`", up: "=", down: "-" };
function miniKeys() {
  const k = (loadCfg().miniKeys) || {};
  const pick = (v, d) => (typeof v === "string" && v.trim() ? v.trim() : d);
  return {
    toggle: pick(k.toggle, MINI_KEY_DEFAULT.toggle),
    up: pick(k.up, MINI_KEY_DEFAULT.up),
    down: pick(k.down, MINI_KEY_DEFAULT.down),
  };
}

/* 唯一的全局热键注册入口。
 * 原来 gamma-hotkeys 里直接 globalShortcut.unregisterAll()，会把小地图的键一起清掉，
 * 所以集中在这里：gamma 方案（F2~F6）+ 小地图（默认 ` 开关、=/- 调大小）。
 * =/- 只在小窗开着时注册——全局热键优先于输入框，常开会把主窗搜索框的「=」吃掉。 */
function registerHotkeys() {
  const { globalShortcut } = require("electron");
  try { globalShortcut.unregisterAll(); } catch (e) {}
  let ok = 0;
  const failed = [];
  gammaBindings.forEach((p) => {
    try {
      if (globalShortcut.register(p.key, () => {
        applyGamma(p);
        if (win) win.webContents.send("gamma-applied", p);
      })) ok++;
      else failed.push(p.key);
    } catch (e) { failed.push(p.key); log("hotkey throw", p.key, e.message); }
  });

  const mk = miniKeys();
  const miniKeys2 = [{ key: mk.toggle, fn: () => toggleMini() }];
  if (miniWin && !miniWin.isDestroyed()) {
    miniKeys2.push({ key: mk.up, fn: () => resizeMini(40) });
    miniKeys2.push({ key: mk.down, fn: () => resizeMini(-40) });
  }
  const miniFailed = [];
  miniKeys2.forEach((k) => {
    try { if (!globalShortcut.register(k.key, k.fn)) miniFailed.push(k.key); }
    catch (e) { miniFailed.push(k.key); log("mini hotkey throw", k.key, e.message); }
  });

  log("hotkeys", ok + "/" + gammaBindings.length,
      "failed:", failed.length ? failed.join(",") : "none",
      "keys:", gammaBindings.map((x) => x.key).join(",") || "none",
      "mini:", miniKeys2.map((x) => x.key).join(","),
      "miniFailed:", miniFailed.length ? miniFailed.join(",") : "none");
  return { ok, total: gammaBindings.length, failed, miniKeys: mk, miniFailed };
}

ipcMain.handle("gamma-hotkeys", (_e, list) => {
  gammaBindings = Array.isArray(list) ? list.filter((x) => x && x.key) : [];
  return registerHotkeys();
});

/* ---------- 小地图浮窗 IPC ---------- */
ipcMain.handle("mini-state", () => ({
  on: !!(miniWin && !miniWin.isDestroyed()),
  size: miniSize,
  mapNorm: currentMap ? currentMap.norm : null,
}));
ipcMain.handle("mini-toggle", () => {
  const on = toggleMini();
  const r = registerHotkeys();       // 开窗后 =/- 才生效，顺手回报注册失败（被占用）
  return { on, size: miniSize, failed: r.miniFailed };
});
ipcMain.handle("mini-close", () => { closeMini(); return true; });
ipcMain.handle("mini-resize", (_e, delta) => resizeMini(+delta || 0));

/* 小地图标点同步（主窗 → 主进程 → 小窗） */
let miniResize = null;
ipcMain.on("mini-sync", (_e, payload) => {
  if (!payload || !Array.isArray(payload.pins)) return;
  miniSyncCache = payload;
  if (miniWin && !miniWin.isDestroyed()) miniWin.webContents.send("mini-sync", payload);
});
let miniSyncCache = null;      // 主窗最近一次推来的标点快照（小窗后开也要能补上）

ipcMain.handle("mini-sync-get", () => miniSyncCache);

ipcMain.handle("mini-resize-start", () => {
  if (!miniWin || miniWin.isDestroyed()) return false;
  const b = miniWin.getBounds();
  miniResize = b;
  return b;
});
ipcMain.on("mini-resize-move", (_e, dx) => {
  if (!miniWin || miniWin.isDestroyed() || !miniResize) return;
  // 左下角把手：右下角固定，往左上方向长
  const size = Math.max(240, Math.min(900, miniResize.width - (Number(dx) || 0)));
  const right = miniResize.x + miniResize.width;
  const bottom = miniResize.y + miniResize.height;
  miniSize = size;
  miniWin.setBounds({ x: Math.round(right - size), y: Math.round(bottom - size), width: size, height: size }, false);
});
ipcMain.on("mini-resize-end", () => {
  miniResize = null;
  if (!miniWin || miniWin.isDestroyed()) return;
  saveCfg({ miniSize });
  const [x, y] = miniWin.getPosition();
  saveCfg({ miniX: x, miniY: y });
  // 尺寸变了要让 Leaflet 重新量一次，否则底图按旧尺寸算、整体错位
  miniWin.webContents.executeJavaScript("window.ATLAS_MINI_RESIZE && window.ATLAS_MINI_RESIZE()").catch(() => {});
});

/* 自定义小地图热键：先落盘再注册，注册不上就回滚（别让用户以为设上了） */
ipcMain.handle("mini-keys-get", () => miniKeys());
ipcMain.handle("mini-keys", (_e, patch) => {
  const cur = miniKeys();
  const next = { ...cur };
  if (patch && typeof patch === "object") {
    for (const k of ["toggle", "up", "down"]) {
      if (typeof patch[k] === "string" && patch[k].trim()) next[k] = patch[k].trim();
    }
  }
  if (JSON.stringify(next) === JSON.stringify(cur)) return { ok: true, keys: cur, failed: [] };
  // 三个键不能重复（否则后注册的那个必然失败，用户还看不出为什么）
  const vals = [next.toggle, next.up, next.down].map((x) => String(x).toLowerCase());
  if (new Set(vals).size !== vals.length) {
    return { ok: false, failed: [next.toggle], keys: cur, reason: "dup" };
  }
  saveCfg({ miniKeys: next });
  const r = registerHotkeys();
  // 小窗没开时 up/down 不注册，冲突只能等开窗时暴露 —— 但开关键是恒久注册的，冲突当场能抓到
  if (r.miniFailed.length && (miniWin && !miniWin.isDestroyed() ? true : r.miniFailed.includes(next.toggle))) {
    saveCfg({ miniKeys: cur });
    registerHotkeys();
    log("mini keys rejected", JSON.stringify(next), "failed", r.miniFailed.join(","));
    return { ok: false, failed: r.miniFailed, keys: cur };
  }
  log("mini keys set", JSON.stringify(next), "miniFailed:", r.miniFailed.join(",") || "none");
  return { ok: true, keys: next, failed: r.miniFailed };
});

ipcMain.handle("pick-dir", async () => {
  const r = await dialog.showOpenDialog(win, {
    title: "选择塔科夫截图目录",
    properties: ["openDirectory"],
    defaultPath: watchDir || DEFAULT_SHOT_DIR,
  });
  if (r.canceled || !r.filePaths.length) return null;
  const dir = r.filePaths[0];
  saveCfg({ shotDir: dir });   // 记住，下次启动直接接着监听
  startWatch(dir);
  const first = scanOnce(dir, false);
  return { dir, firstShot: first };
});

ipcMain.handle("rescan", () => {
  if (!watchDir) return null;
  const f = scanOnce(watchDir, true);
  return f;
});

ipcMain.handle("get-env", () => ({
  shotDir: watchDir, dirExists: !!watchDir && fs.existsSync(watchDir),
  appVersion: app.getVersion(),
}));

ipcMain.handle("toggle-top", () => {
  if (!win) return false;
  const next = !win.isAlwaysOnTop();
  win.setAlwaysOnTop(next, "screen-saver");
  return next;
});

ipcMain.handle("open-dir", () => {
  if (watchDir) shell.openPath(watchDir);
});

// 界面里的外链（Wiki / tarkov.dev）走系统默认浏览器
async function openExternalSafe(url) {
  try {
    await shell.openExternal(url);
    log("open-external", url);
    return true;
  } catch (e) {
    log("open-external fail", String(e));
  }
  // 兜底：部分机器 ShellExecute 关联异常，退一步走 cmd start
  return new Promise((resolve) => {
    execFile("cmd", ["/c", "start", "", url], { windowsHide: true, timeout: 8000 }, (err) => {
      log("open-external fallback", err ? String(err) : "ok");
      resolve(!err);
    });
  });
}

ipcMain.handle("open-external", (_e, url) => {
  const u = String(url || "");
  if (!/^https?:\/\//i.test(u)) return Promise.resolve(false);
  return openExternalSafe(u);
});

/* ---------- 攻略内嵌窗口 ----------
 * 打游戏时看攻略是要「放旁边对照」，所以默认在应用内开独立窗口；
 * 站点挂掉 / 需要登录态时，界面上的 ↗ 按钮仍可交给系统浏览器。
 * 安全口径：无 preload、nodeIntegration=false、contextIsolation、sandbox、独立分区。
 */
const GUIDE_HOST = "eftarkov.com";
function openGuide(url) {
  const u = String(url || "");
  if (!/^https?:\/\//i.test(u)) return false;
  if (guideWin && !guideWin.isDestroyed()) {
    guideWin.loadURL(u).catch(() => {});
    if (guideWin.isMinimized()) guideWin.restore();
    guideWin.focus();
    return true;
  }
  guideWin = new BrowserWindow({
    width: 1120, height: 860, minWidth: 720, minHeight: 560,
    backgroundColor: "#161616",
    title: "攻略",
    autoHideMenuBar: true,
    parent: win || undefined,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      partition: "persist:guide",   // 独立 cookie：站内登录一次，之后还在
    },
  });
  guideWin.setMenuBarVisibility(false);
  // 站内链接在本窗口跳转；站外链接交系统浏览器，免得攻略窗变成浏览器
  guideWin.webContents.setWindowOpenHandler(({ url: target }) => {
    if (!/^https?:\/\//i.test(target)) return { action: "deny" };
    if (target.includes(GUIDE_HOST)) { guideWin.loadURL(target).catch(() => {}); return { action: "deny" }; }
    openExternalSafe(target);
    return { action: "deny" };
  });
  guideWin.webContents.on("did-finish-load", () => {
    log("guide loaded", guideWin.webContents.getURL());
  });
  guideWin.webContents.on("did-fail-load", (_e, code, desc, failedUrl, isMainFrame) => {
    if (isMainFrame) log("guide fail-load", code, desc, failedUrl);
  });
  guideWin.on("closed", () => { guideWin = null; });
  guideWin.loadURL(u).catch((err) => log("guide loadURL error", String(err)));
  return true;
}

ipcMain.handle("open-guide", (_e, url) => openGuide(url));

// 写系统剪贴板（Alt+点击取地名坐标用；渲染层在沙箱里拿不到 electron.clipboard）
ipcMain.handle("copy-text", (_e, text) => {
  try {
    clipboard.writeText(String(text == null ? "" : text));
    return true;
  } catch (e) {
    log("copy-text fail", String(e));
    return false;
  }
});

/* ---------- 三狗追踪 ----------
 * 只读展示 eftarkov 的社区上报（三狗最近出现在哪张图）+ 各图刷率。
 * 自己不做上报：那是社区玩法，本地只有一个用户没有意义。
 */
let goonCache = null;
ipcMain.handle("goon", async (_e, force) => {
  if (!force && goonCache && Date.now() - (goonCache._t || 0) < 10 * 60 * 1000) {
    return { ...goonCache, _cached: true };
  }
  const d = await fetchGoon();
  d._t = Date.now();
  if (!d.error) goonCache = d;
  return d;
});

// ---------- 任务进度 IPC ----------
ipcMain.handle("log-env", () => logEnv());

ipcMain.handle("pick-log-dir", async () => {
  const r = await dialog.showOpenDialog(win, {
    title: "选择塔科夫 Logs 目录（游戏目录下的 Logs）",
    properties: ["openDirectory"],
    defaultPath: logDir || loadCfg().logDir || undefined,
  });
  if (r.canceled || !r.filePaths.length) return null;
  startLogWatch(r.filePaths[0]);
  return logEnv();
});

ipcMain.handle("set-epoch", (_e, ts) => {
  if (typeof ts !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/.test(ts)) {
    return { ok: false, error: "bad ts" };
  }
  saveCfg({ eventSince: ts });
  seenEvents.clear();
  fileSize.clear();
  log("epoch set", ts);
  return { ok: true, since: ts };
});

ipcMain.handle("reset-task-progress", () => {
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  const ts = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ` +
             `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}.000`;
  saveCfg({ eventSince: ts });
  seenEvents.clear();
  fileSize.clear();
  log("task progress reset since", ts);
  return { since: ts };
});

ipcMain.handle("rescan-logs", () => {
  fileSize.clear();      // 强制重读所有会话文件
  startLogWatch(logDir);
  return logEnv();
});

/* ---------- 自动更新 ----------
 * 这里只做「查版本 / 下载 / 校验 / 解压 / 写脚本」，真正替换文件交给退出后运行的批处理：
 * Windows 不允许覆盖正在运行的 exe，必须先退出再替换（updater.writeApplyScript）。
 */
ipcMain.handle("update-check", async () => {
  const current = app.getVersion();
  try {
    const info = await updater.checkLatest(current);
    log("update check", "latest", info.latest, "current", current, "hasUpdate", info.hasUpdate);
    return Object.assign({ packaged: app.isPackaged, appDir: path.dirname(app.getPath("exe")) }, info);
  } catch (e) {
    log("update check fail", (e && e.message) || e);
    return { ok: false, current, packaged: app.isPackaged, error: String((e && e.message) || e) };
  }
});

ipcMain.handle("update-install", async (_e, info) => {
  const appDir = path.dirname(app.getPath("exe"));
  let tmp = null;
  try {
    if (!app.isPackaged) throw new Error("开发模式下不自动更新");
    if (!info || !info.asset || !/\.zip$/i.test(String(info.asset.name || ""))) {
      throw new Error("没有可用的安装包，请到发布页手动下载");
    }
    tmp = updater.newWorkDir();                 // 每次一个新目录：老目录删不掉也不影响本次
    updater.sweepOld(path.dirname(tmp), tmp);   // 顺手清旧的，失败就算了
    const zip = path.join(tmp, String(info.asset.name));

    send("update-progress", { phase: "download", got: 0, total: info.asset.size || 0 });
    await updater.download(info.asset.url, zip, (p) =>
      send("update-progress", { phase: "download", got: p.got, total: p.total }));

    if (info.sha256) {
      const h = updater.sha256File(zip);
      if (h !== String(info.sha256).toLowerCase()) {
        throw new Error("安装包校验失败（SHA256 不一致），已中止");
      }
      log("update sha256 ok", h.slice(0, 12));
    }

    send("update-progress", { phase: "extract" });
    const stage = path.join(tmp, "stage");
    const how = await updater.extractZip(zip, stage);
    const root = updater.findAppRoot(stage);
    if (!root) throw new Error("压缩包结构不认识，没找到 " + updater.EXE);
    const chk = updater.validatePackage(root);
    if (!chk.ok) throw new Error("安装包不完整（缺 " + chk.missing.join(" / ") + "），已中止，现有文件未动");
    log("update extracted", "by", how, "root", root, "validated");

    send("update-progress", { phase: "apply" });
    const bat = updater.writeApplyScript({ stageRoot: root, appDir, tmpDir: tmp });
    updater.launchApply(bat);
    log("update apply", bat, "->", appDir);

    setTimeout(() => { app.quit(); setTimeout(() => app.exit(0), 3000); }, 400);
    return { ok: true, restarting: true };
  } catch (e) {
    log("update install fail", (e && e.message) || e);
    return { ok: false, error: String((e && e.message) || e) };
  }
});

ipcMain.handle("update-open-page", (_e, url) => {
  const u = String(url || "");
  if (!/^https:\/\/github\.com\//i.test(u)) return Promise.resolve(false);
  return openExternalSafe(u);
});

/* ---------- 跳蚤价格（「要不要留」用） ----------
 * 只读公开 JSON，不碰游戏。缓存落在 userData/prices.json，24 小时刷一次。
 * 拉不到就静默失败，界面继续用安装包里的快照。
 */
ipcMain.handle("prices-get", () => prices.get(app));

ipcMain.handle("prices-refresh", async () => {
  try {
    const r = await prices.refresh(app);
    send("prices", r);
    log("prices refresh ok", Object.keys(r.price || {}).length);
    return { ok: true, price: r.price, at: r.at };
  } catch (e) {
    log("prices refresh fail", (e && e.message) || e);
    return { ok: false, error: String((e && e.message) || e) };
  }
});
