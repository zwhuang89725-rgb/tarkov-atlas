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
