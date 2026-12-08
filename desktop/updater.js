// TarkovAtlas · 自动更新（只依赖 Node 内置模块，可脱离 Electron 单测）
//
// 流程：查 GitHub 最新 Release → 下载 zip（带进度）→ 校验 SHA256 → 解压 →
//       写一个批处理，等本进程退出后 robocopy 覆盖安装目录 → 重新拉起。
//
// 为什么用批处理而不是自己覆盖：Windows 不允许覆盖正在运行的 exe，
// 必须先退出再替换；批处理是最省事、无额外依赖的「退出后执行」载体。
const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");
const crypto = require("crypto");
const { execFile, spawn } = require("child_process");

const REPO = "zwhuang89725-rgb/tarkov-atlas";
const UA = "TarkovAtlas-Updater";
const EXE = "TarkovAtlas.exe";

// 语义化版本比较：a > b 返回 1，相等 0，小于 -1
function compareVersions(a, b) {
  const pa = String(a || "0").replace(/^v/i, "").split(".").map((x) => parseInt(x, 10) || 0);
  const pb = String(b || "0").replace(/^v/i, "").split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

function getJSON(url, timeout, redirect) {
  timeout = timeout || 9000;
  redirect = redirect || 0;
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": UA, Accept: "application/vnd.github+json" } }, (res) => {
      const loc = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && loc && redirect < 3) {
        res.resume();
        return resolve(getJSON(loc, timeout, redirect + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error("HTTP " + res.statusCode));
      }
      let buf = "";
      res.setEncoding("utf8");
      res.on("data", (d) => (buf += d));
      res.on("end", () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(new Error("返回不是 JSON")); }
      });
    });
    req.setTimeout(timeout, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

// 查最新版本。asset 只认 github.com / objects.githubusercontent.com 的 zip，防止被改包
async function checkLatest(current) {
  const rel = await getJSON("https://api.github.com/repos/" + REPO + "/releases/latest");
  const latest = String(rel.tag_name || "").replace(/^v/i, "");
  const assets = rel.assets || [];
  const pick = assets.find((a) => /\.zip$/i.test(a.name) && /win32/i.test(a.name))
            || assets.find((a) => /\.zip$/i.test(a.name));
  const url = pick ? String(pick.browser_download_url || "") : "";
  const safe = !!url && /^https:\/\/(github\.com|objects\.githubusercontent\.com)\//i.test(url);
  const body = String(rel.body || "");
  const sha = (body.match(/\b([a-f0-9]{64})\b/i) || [])[1] || null;
  return {
    ok: true,
    current: String(current || ""),
    latest,
    hasUpdate: !!latest && compareVersions(latest, current) > 0,
    notes: body,
    htmlUrl: String(rel.html_url || ""),
    publishedAt: rel.published_at || null,
    asset: safe ? { name: pick.name, size: pick.size, url } : null,
    sha256: sha ? sha.toLowerCase() : null,
  };
}

// 下载到本地，onProgress({got,total}) 约每 200ms 回调一次
function download(url, dest, onProgress, redirect) {
  redirect = redirect || 0;
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": UA, Accept: "*/*" } }, (res) => {
      const loc = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && loc && redirect < 6) {
        res.resume();
        return resolve(download(loc, dest, onProgress, redirect + 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error("HTTP " + res.statusCode));
      }
      const total = parseInt(res.headers["content-length"] || "0", 10);
      let got = 0;
      let last = 0;
      const out = fs.createWriteStream(dest);
      res.on("data", (c) => {
        got += c.length;
        const now = Date.now();
        if (onProgress && now - last > 200) { last = now; onProgress({ got, total }); }
      });
      res.on("error", reject);
      out.on("error", reject);
      out.on("finish", () => {
        if (onProgress) onProgress({ got, total });
        out.close(() => resolve({ got, total }));
      });
      res.pipe(out);
    });
    req.setTimeout(30000, () => req.destroy(new Error("timeout")));
    req.on("error", reject);
  });
}

function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

// 解压：Windows 10+ 自带 bsdtar（比 Expand-Archive 快），失败退回 PowerShell
function extractZip(zip, dest, timeout) {
  timeout = timeout || 600000;
  fs.mkdirSync(dest, { recursive: true });
  const q = (s) => String(s).replace(/'/g, "''");
  return new Promise((resolve, reject) => {
    if (process.platform === "win32") {
      execFile("tar", ["-xf", zip, "-C", dest], { windowsHide: true, timeout }, (err) => {
        if (!err) return resolve("tar");
        execFile("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
          "Expand-Archive -LiteralPath '" + q(zip) + "' -DestinationPath '" + q(dest) + "' -Force"],
          { windowsHide: true, timeout }, (e2) => (e2 ? reject(e2) : resolve("powershell")));
      });
    } else {
      execFile("unzip", ["-q", "-o", zip, "-d", dest], { timeout }, (err) =>
        err ? reject(err) : resolve("unzip"));
    }
  });
}

// 压缩包里是 TarkovAtlas/ 一层目录，找到含 exe 的那层
function findAppRoot(stage) {
  if (fs.existsSync(path.join(stage, EXE))) return stage;
  let names = [];
  try { names = fs.readdirSync(stage); } catch (e) { return null; }
  for (const n of names) {
    const p = path.join(stage, n);
    try {
      if (fs.statSync(p).isDirectory() && fs.existsSync(path.join(p, EXE))) return p;
    } catch (e) {}
  }
  return null;
}

// 替换前自检：解压出来的必须同时有主程序和 app.asar，否则宁可不动现有安装
function validatePackage(root) {
  const missing = [];
  if (!fs.existsSync(path.join(root, EXE))) missing.push(EXE);
  if (!fs.existsSync(path.join(root, "resources", "app.asar"))) missing.push("resources/app.asar");
  return { ok: missing.length === 0, missing };
}

// 每次更新都用新的工作目录：Windows 上旧目录里的文件可能被杀软/索引器占用，
// rmSync 会直接抛 ENOTEMPTY —— 一旦清理放在主干流程里，一次失败就把整次更新废掉。
function newWorkDir() {
  const root = path.join(os.tmpdir(), "TarkovAtlas-update");
  fs.mkdirSync(root, { recursive: true });
  const dir = path.join(root, "v" + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// 顺手清掉旧的工作目录；删不掉（文件被占用）就留着，绝不能因此中断更新
// minAgeMs：只清「有一定年纪」的目录——刚启动时那次替换脚本可能还在跑，别把它删了
function sweepOld(root, keep, minAgeMs) {
  let names = [];
  try { names = fs.readdirSync(root); } catch (e) { return []; }
  const gone = [];
  for (const n of names) {
    const p = path.join(root, n);
    if (keep && p === keep) continue;
    if (minAgeMs) {
      try { if (Date.now() - fs.statSync(p).mtimeMs < minAgeMs) continue; } catch (e) { continue; }
    }
    try {
      fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
      gone.push(n);
    } catch (e) { /* 占用中就下次再说 */ }
  }
  return gone;
}

// 生成「等进程退出 → 覆盖 → 重启」的脚本
// 为什么不是 .cmd：主进程是隐藏启动（无控制台），cmd 里 `tasklist | find` 的 find
// 会等 stdin 一直不退出——表现为一个黑框卡住、替换永远不执行（实测踩到过）。
// 改成 PowerShell 负责等待/拷贝，再用 VBS 以「窗口样式 0」拉起，全程无窗口。
function writeApplyScript(opts) {
  const tmp = opts.tmpDir || path.join(os.tmpdir(), "TarkovAtlas-update");
  fs.mkdirSync(tmp, { recursive: true });
  const ps1 = path.join(tmp, "apply-update.ps1");
  const vbs = path.join(tmp, "apply-update.vbs");
  const copyLog = path.join(tmp, "apply.log");
  const procName = EXE.replace(/\.exe$/i, "");
  const q = (x) => "'" + String(x).replace(/'/g, "''") + "'";

  const ps = [
    "$ErrorActionPreference = 'Continue'",
    "Start-Sleep -Milliseconds 600",
    "while (Get-Process -Name " + q(procName) + " -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 400 }",
    "$src = " + q(opts.stageRoot),
    "$dst = " + q(opts.appDir),
    "$work = " + q(tmp),
    // 散装目录 resources\app 的优先级高于 app.asar：存在时 Electron 跑的是它，
    // 只换 asar 等于没换（装完还是旧代码、版本号不变、会一直提示更新）。先清掉。
    "if ((Test-Path (Join-Path $src 'resources\\app.asar')) -and (Test-Path (Join-Path $dst 'resources\\app'))) {",
    "  Remove-Item -LiteralPath (Join-Path $dst 'resources\\app') -Recurse -Force -ErrorAction SilentlyContinue",
    "}",
    "robocopy $src $dst /E /R:2 /W:2 /NFL /NDL /NJH /NJS /NP > " + q(copyLog) + " 2>&1",
    "$rc = $LASTEXITCODE",
    "Add-Content -Path " + q(copyLog) + " -Value ('robocopy exit ' + $rc)",
    "if (Test-Path (Join-Path $dst " + q(EXE) + ")) { Start-Process -FilePath (Join-Path $dst " + q(EXE) + ") }",
    // 装成功（robocopy 0-7 都算成功）就立刻回收磁盘：110MB 压缩包 + 280MB 解压结果没理由留着；
    // 失败的话保留现场，方便下次排查
    "if ($rc -le 7) {",
    "  Start-Sleep -Seconds 3",
    "  Remove-Item -LiteralPath (Join-Path $work 'stage') -Recurse -Force -ErrorAction SilentlyContinue",
    "  Get-ChildItem -Path $work -Filter '*.zip' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue",
    "  $left = @(Get-ChildItem -Path $work -ErrorAction SilentlyContinue).Count",
    "  Add-Content -Path " + q(copyLog) + " -Value ('cleanup done, left ' + $left + ' item(s)')",
    "}",
  ].join("\r\n");
  fs.writeFileSync(ps1, ps, "utf8");

  // 0 = 隐藏窗口；由 wscript 拉起，连一闪而过的控制台都不会有
  const vbsBody =
    'Set sh = CreateObject("WScript.Shell")\r\n' +
    'sh.Run "powershell -NoProfile -ExecutionPolicy Bypass -File ""' + ps1 + '""", 0, False\r\n';
  fs.writeFileSync(vbs, vbsBody, "utf8");
  return vbs;
}

// 分离启动：本进程退不退出都不影响它继续跑
function launchApply(vbs) {
  const child = spawn("wscript.exe", [vbs], { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return true;
}

module.exports = {
  REPO, EXE, compareVersions, checkLatest, download, sha256File,
  extractZip, findAppRoot, validatePackage, newWorkDir, sweepOld,
  writeApplyScript, launchApply,
};
