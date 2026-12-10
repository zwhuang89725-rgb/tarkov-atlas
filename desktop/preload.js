// 预加载脚本：把安全的最小 API 暴露给界面
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("atlas", {
  isDesktop: true,
  onPosition: (cb) => ipcRenderer.on("position", (_e, p) => cb(p)),
  onEnv: (cb) => ipcRenderer.on("env", (_e, p) => cb(p)),
  onWatchError: (cb) => ipcRenderer.on("watch-error", (_e, msg) => cb(msg)),
  pickDir: () => ipcRenderer.invoke("pick-dir"),
  rescan: () => ipcRenderer.invoke("rescan"),
  getEnv: () => ipcRenderer.invoke("get-env"),
  toggleTop: () => ipcRenderer.invoke("toggle-top"),
  openDir: () => ipcRenderer.invoke("open-dir"),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
  openGuide: (url) => ipcRenderer.invoke("open-guide", url),
  copyText: (text) => ipcRenderer.invoke("copy-text", text),
  getGoon: (force) => ipcRenderer.invoke("goon", force),

  // 跳蚤价格（「要不要留」子分类用；拉不到就用包内快照）
  getPrices: () => ipcRenderer.invoke("prices-get"),
  refreshPrices: () => ipcRenderer.invoke("prices-refresh"),
  onPrices: (cb) => ipcRenderer.on("prices", (_e, p) => cb(p)),

  // 小地图浮窗（画中画）
  getMiniState: () => ipcRenderer.invoke("mini-state"),
  toggleMini: () => ipcRenderer.invoke("mini-toggle"),
  closeMini: () => ipcRenderer.invoke("mini-close"),
  resizeMini: (d) => ipcRenderer.invoke("mini-resize", d),
  onMiniInit: (cb) => ipcRenderer.on("mini-init", (_e, p) => cb(p)),
  getMiniKeys: () => ipcRenderer.invoke("mini-keys-get"),
  setMiniKeys: (patch) => ipcRenderer.invoke("mini-keys", patch),
  // 左下角拖拽缩放（与 = / - 热键共用 miniSize）
  miniResizeStart: () => ipcRenderer.invoke("mini-resize-start"),
  miniResizeMove: (dx, dy) => ipcRenderer.send("mini-resize-move", dx, dy),
  miniResizeEnd: () => ipcRenderer.send("mini-resize-end"),
  // 标点同步：主窗 → 主进程 → 小窗
  sendMiniSync: (payload) => ipcRenderer.send("mini-sync", payload),
  getMiniSync: () => ipcRenderer.invoke("mini-sync-get"),
  onMiniSync: (cb) => ipcRenderer.on("mini-sync", (_e, p) => cb(p)),

  // 任务进度（读游戏日志）
  onTaskEvents: (cb) => ipcRenderer.on("task-events", (_e, p) => cb(p)),
  onCurrentMap: (cb) => ipcRenderer.on("current-map", (_e, p) => cb(p)),
  onLogEnv: (cb) => ipcRenderer.on("log-env", (_e, p) => cb(p)),
  getLogEnv: () => ipcRenderer.invoke("log-env"),
  pickLogDir: () => ipcRenderer.invoke("pick-log-dir"),
  rescanLogs: () => ipcRenderer.invoke("rescan-logs"),
  resetTaskProgress: () => ipcRenderer.invoke("reset-task-progress"),
  onNewEpoch: (cb) => ipcRenderer.on("new-epoch", (_e, p) => cb(p)),
  setEpoch: (ts) => ipcRenderer.invoke("set-epoch", ts),

  // 屏幕亮度 / Gamma（对应「小蝴蝶」）
  setGamma: (v) => ipcRenderer.invoke("gamma-set", v),
  setGammaHotkeys: (list) => ipcRenderer.invoke("gamma-hotkeys", list),
  onGammaApplied: (cb) => ipcRenderer.on("gamma-applied", (_e, p) => cb(p)),

  // 自动更新：查 → 用户确认 → 下载/解压/替换并重启
  checkUpdate: () => ipcRenderer.invoke("update-check"),
  installUpdate: (info) => ipcRenderer.invoke("update-install", info),
  openUpdatePage: (url) => ipcRenderer.invoke("update-open-page", url),
  onUpdateProgress: (cb) => ipcRenderer.on("update-progress", (_e, p) => cb(p)),
});
