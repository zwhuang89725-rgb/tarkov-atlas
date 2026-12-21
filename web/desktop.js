/* 桌面版专属：截图自动定位
 * 由 Electron 的 preload 暴露 window.atlas，浏览器里不存在，所以这里全程判空。
 * 坐标来源：塔科夫每张游戏内截图的文件名都带玩家坐标与四元数朝向。
 */
(function () {
  if (!window.atlas || !window.atlas.isDesktop) return;

  const LAYER_KEY = "atlas_player_layer";
  let playerMarker = null;
  let trail = [];
  let trailLine = null;
  let follow = true;
  let last = null;
  let playerMap = null;   // 这条定位属于哪张地图（海关/立交桥世界坐标重叠，只认收到定位时的那张）
  let liveMap = null;     // 游戏日志里读到的当前地图 norm（最可靠，坐标反推会认错图）

  const $ = (id) => document.getElementById(id);

  function panel() { return $("locate-panel"); }

  function setStatus(html) {
    const el = $("locate-status");
    if (el) el.innerHTML = html;
  }

  function fmt(n) { return (Math.round(n * 10) / 10).toFixed(1); }

  // 目录太长就只显示最后两段，完整路径放 title
  function shortPath(p) {
    if (!p) return "";
    const parts = String(p).replace(/\\/g, "/").split("/").filter(Boolean);
    return parts.length <= 2 ? p : "…/" + parts.slice(-2).join("/");
  }

  /* ---------- 地图推断：用坐标反查哪张图的 bounds 装得下 ---------- */
  function inferMap(x, z, hint) {
    const S = window.ATLAS;
    if (!S) return null;
    const inside = (m) => {
      const b = m.bounds;
      if (!b) return false;
      const x1 = Math.min(b[0][0], b[1][0]), x2 = Math.max(b[0][0], b[1][0]);
      const z1 = Math.min(b[0][1], b[1][1]), z2 = Math.max(b[0][1], b[1][1]);
      return x >= x1 && x <= x2 && z >= z1 && z <= z2;
    };
    const area = (m) => {
      const b = m.bounds;
      return Math.abs((b[1][0] - b[0][0]) * (b[1][1] - b[0][1]));
    };
    // 0) 游戏日志里的地图名最可靠：中心区/工厂/迷宫这些图的世界坐标几乎完全重叠，
    //    光靠坐标反推会把中心区认成迷宫。日志只要给得出图，就以它为准——
    //    有些图的 bounds 数据本身不全，坐标落不进去也不该反过来推翻日志。
    const prefer = hint || liveMap;
    if (prefer) {
      const hit = S.maps.find((m) => m.norm === prefer);
      if (hit) return hit;
    }
    // 按包围盒面积升序：越小越具体，优先选（森林/海关这种超大图排后面）
    const cands = S.maps.filter(inside).sort((a, b) => area(a) - area(b));
    if (!cands.length) return null;
    // 已经在这张图上就保持不动，避免同 bounds 的变体来回跳
    if (S.current && cands.some((m) => m.norm === S.current.norm)) return S.current;
    // 有文件名提示的地图名优先
    if (last && last.mapHint) {
      const hit = cands.find((m) => m.norm === last.mapHint || m.key === last.mapHint);
      if (hit) return hit;
    }
    // 同 bounds 的变体（工厂/夜间工厂/感染工厂）里优先基础版
    return cands.find((m) => !/night|infected|dark|21|tutorial/.test(m.norm)) || cands[0];
  }

  /* ---------- 四元数 → 屏幕朝向（Unity: 前向 = q * (0,0,1)） ---------- */
  function headingDeg(q, rotation) {
    if (!q || q.length < 4) return null;
    const [qx, qy, qz, qw] = q;
    // 世界前向（XZ 平面）
    const fx = 2 * (qx * qz + qw * qy);
    const fz = 1 - 2 * (qx * qx + qy * qy);
    // 地图 CRS 会按 rotation 旋转坐标，方向向量要跟着转
    const a = ((rotation || 0) * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a);
    const rlng = fx * c - fz * s;   // 旋转后的 lng 分量（对应屏幕 x）
    const rlat = fx * s + fz * c;   // 旋转后的 lat 分量
    // Leaflet：lng 向右为正，lat 向上为正 → 屏幕 y 取反
    const screenX = rlng, screenY = -rlat;
    return (Math.atan2(screenX, -screenY) * 180) / Math.PI; // 0° = 屏幕正上方
  }

  function playerIcon(deg) {
    const rot = deg == null ? "" : `transform:rotate(${deg}deg)`;
    return L.divIcon({
      className: "player-icon",
      html: `<div class="pm"><img src="./icons/player-position.png" style="${rot}"></div>`,
      iconSize: [36, 36],
      iconAnchor: [18, 18],
    });
  }

  // 坐标是否落在这张图的范围内（不是这张图就别画玩家标记）
  function insideMap(x, z, cfg) {
    const b = cfg && cfg.bounds;
    if (!b) return true;
    const x1 = Math.min(b[0][0], b[1][0]), x2 = Math.max(b[0][0], b[1][0]);
    const z1 = Math.min(b[0][1], b[1][1]), z2 = Math.max(b[0][1], b[1][1]);
    return x >= x1 && x <= x2 && z >= z1 && z <= z2;
  }

  function clearPlayer() {
    const S = window.ATLAS;
    if (playerMarker && playerMarker._map) { S.map.removeLayer(playerMarker); }
    playerMarker = null;
    if (S.hlPlayerTrail && S.hlPlayerTrail._map) { S.map.removeLayer(S.hlPlayerTrail); }
    S.hlPlayerTrail = null;
    trail = [];
  }

  function drawPlayer(pos, cfg) {
    const S = window.ATLAS;
    if (!S || !S.map) return;
    // 只有收到定位时的那张地图才画，切到别的地图就隐藏
    if (!insideMap(pos.x, pos.z, cfg) || (playerMap && cfg && cfg.norm !== playerMap)) {
      clearPlayer();
      return;
    }
    if (!S.panePlayer) {
      S.map.createPane("player");
      S.map.getPane("player").style.zIndex = 650;
    }
    const latlng = L.latLng(pos.z, pos.x);
    const deg = headingDeg(pos.quat, cfg ? cfg.rotation : 0);

    if (playerMarker && playerMarker._map && playerMarker._map !== S.map) playerMarker = null;
    if (playerMarker && playerMarker._map) {
      playerMarker.setLatLng(latlng).setIcon(playerIcon(deg));
    } else {
      playerMarker = L.marker(latlng, {
        icon: playerIcon(deg), pane: "player", interactive: false, zIndexOffset: 1000,
      }).addTo(S.map);
      playerMarker.bindTooltip("你的位置 · 来自最近一张截图");
    }

    // 轨迹
    trail.push(latlng);
    if (trail.length > 40) trail.shift();
    if (S.hlPlayerTrail) { S.map.removeLayer(S.hlPlayerTrail); }
    S.hlPlayerTrail = L.polyline(trail, {
      color: "#ffcc55", weight: 2, opacity: 0.55, dashArray: "4 4", interactive: false,
    }).addTo(S.map);

    // 跟随只平移，不改缩放：保持在主公当前的显示比例上
    if (follow) S.map.panTo(latlng, { animate: true, duration: 0.35 });
  }

  async function handlePosition(pos) {
    console.log("[atlas] position event", pos && pos.file, pos && pos.x, pos && pos.z);
    last = pos;
    setStatus(`<div class="loc-line dim">收到截图：${pos.file.slice(0, 40)}…</div>
      <div class="loc-line"><b>${fmt(pos.x)}, ${fmt(pos.y)}, ${fmt(pos.z)}</b></div>`);
    try {
      await applyPosition(pos);
    } catch (e) {
      setStatus(`<div class="loc-line" style="color:#d9534f">定位失败：${e && e.message}</div>`);
    }
  }

  async function applyPosition(pos) {
    const S = window.ATLAS;
    if (!S || !S.maps.length) {
      // 地图数据还没加载完，稍后重试（否则这条定位会丢失归属）
      setStatus('<div class="loc-line dim">地图数据加载中…</div>');
      clearTimeout(applyPosition._t);
      applyPosition._t = setTimeout(() => handlePosition(pos), 400);
      return;
    }
    let cfg = S.current;
    const guess = inferMap(pos.x, pos.z, pos.logMap);
    if (guess && (!S.current || guess.norm !== S.current.norm)) {
      await window.openMap(guess);
      cfg = guess;
      // 换图后旧标记属于已销毁的地图实例，必须重建
      clearPlayer();
      window.ATLAS.panePlayer = null;
    }
    cfg = S.current;
    if (cfg) playerMap = cfg.norm;   // 记住这条定位归属的地图
    window.__atlasPlayerMap = playerMap;
    console.log("[atlas] draw on map", cfg && cfg.norm, "zoom", S.map.getZoom());
    drawPlayer(pos, cfg);
    if (window.atlasTip && cfg) {
      window.atlasTip(`已定位：${cfg.name} · ${fmt(pos.x)}, ${fmt(pos.z)}`, 2000);
    }
    setStatus(`
      <div class="loc-line"><b>${fmt(pos.x)}, ${fmt(pos.y)}, ${fmt(pos.z)}</b></div>
      <div class="loc-line dim">地图：${cfg ? cfg.name : "未知"}${
        pos.mtime ? " · " + new Date(pos.mtime).toLocaleTimeString("zh-CN") : ""}</div>
      <div class="loc-line dim file">${pos.file}</div>`);
  }

  /* ---------- 面板 ---------- */
  /* ---------- 小地图热键自定义 ----------
   * 点一下键帽 → 按下想要的键 → 主进程试注册，注册不上就回滚（被别的程序占用 / 与 F2~F6 冲突） */
  const KEYMAP = {
    " ": "Space", ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right",
    Enter: "Return", Backspace: "Backspace", Tab: "Tab", Delete: "Delete", Insert: "Insert",
    Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown",
  };
  const MINI_DEFAULTS = { toggle: "`", up: "=", down: "-" };

  function accelFromEvent(e) {
    if (["Control", "Alt", "Shift", "Meta"].includes(e.key)) return null;   // 只按住修饰键，继续等
    const mods = [];
    if (e.ctrlKey) mods.push("Ctrl");
    if (e.altKey) mods.push("Alt");
    if (e.shiftKey) mods.push("Shift");
    if (e.metaKey) mods.push("Super");
    let k = KEYMAP[e.key];
    if (!k) {
      if (/^F\d{1,2}$/.test(e.key)) k = e.key.toUpperCase();
      else if (e.key.length === 1) k = e.key.toUpperCase();   // Electron 加速键的规范写法是大写
      else return null;                    // 媒体键等不认识的不收
    }
    return mods.concat(k).join("+");
  }

  function bindMiniKeys() {
    const box = $("mk-keys");
    if (!box || box.dataset.bound) return;
    box.dataset.bound = "1";
    const A = window.atlas;
    if (!A || !A.getMiniKeys) { box.style.display = "none"; return; }

    const caps = [...box.querySelectorAll(".keycap")];
    const reset = $("mk-reset");
    const paint = (keys) => caps.forEach((b) => { b.textContent = (keys && keys[b.dataset.k]) || "—"; });
    A.getMiniKeys().then(paint).catch(() => {});

    let capturing = null;
    caps.forEach((b) => {
      b.onclick = (e) => {
        e.preventDefault(); e.stopPropagation();
        if (capturing && capturing !== b) capturing.classList.remove("cap");
        capturing = b;
        b.classList.add("cap");
        b.textContent = "按键…";
      };
    });

    document.addEventListener("keydown", async (e) => {
      if (!capturing) return;
      e.preventDefault(); e.stopPropagation();
      const btn = capturing;
      const slot = btn.dataset.k;
      if (e.key === "Escape") {                       // Esc 取消
        btn.classList.remove("cap"); capturing = null;
        A.getMiniKeys().then(paint).catch(() => {});
        return;
      }
      const acc = accelFromEvent(e);
      if (!acc) return;                               // 只按了修饰键，继续等下一个键
      capturing = null;
      btn.classList.remove("cap");
      const r = await A.setMiniKeys({ [slot]: acc });
      paint(r && r.keys);
      const failed = (r && r.failed) || [];
      if (r && r.ok && !failed.length) {
        if (window.atlasTip) window.atlasTip(`小地图热键已设为 ${acc}`, 2200);
      } else if (r && r.ok) {
        if (window.atlasTip) window.atlasTip(`已保存 ${acc}，但被占用：${failed.join(" ")}`, 3200);
      } else if (r && r.reason === "dup") {
        if (window.atlasTip) window.atlasTip("开关 / 放大 / 缩小 不能设成同一个键", 3000);
      } else {
        if (window.atlasTip) window.atlasTip(`「${acc}」注册失败（被占用或与 F2~F6 冲突），已回退`, 3200);
      }
    }, true);

    if (reset) {
      reset.onclick = async (e) => {
        e.preventDefault(); e.stopPropagation();
        const r = await A.setMiniKeys(MINI_DEFAULTS);
        paint(r && r.keys);
        if (window.atlasTip) window.atlasTip("小地图热键已恢复默认", 1800);
      };
    }
  }

  function injectPanel() {
    const host = document.getElementById("pane-locate");
    if (!host || $("locate-panel")) return;
    const sec = document.createElement("section");
    sec.className = "loc-panel";
    sec.id = "locate-panel";
    sec.innerHTML = `
      <div class="panel-h"><span>截图定位</span><span class="muted" id="locate-dot">●</span></div>
      <div id="locate-status" class="loc-status">等待截图…</div>
      <div class="loc-btns">
        <button id="loc-follow" class="chip on">跟随</button>
        <button id="loc-top" class="chip">置顶</button>
        <button id="loc-rescan" class="chip">重扫</button>
        <button id="loc-pick" class="chip">换目录</button>
      </div>
      <div class="mk-keys" id="mk-keys">
        <span>小地图</span>
        <button class="keycap" data-k="toggle" title="点一下，再按下想用的键">—</button>
        <span>放大</span>
        <button class="keycap" data-k="up" title="点一下，再按下想用的键">—</button>
        <span>缩小</span>
        <button class="keycap" data-k="down" title="点一下，再按下想用的键">—</button>
        <button class="chip mk-reset" id="mk-reset">默认</button>
      </div>`;
    host.appendChild(sec);
    bindMiniKeys();

    $("loc-follow").onclick = (e) => {
      follow = !follow;
      e.target.classList.toggle("on", follow);
    };
    $("loc-top").onclick = async (e) => {
      const on = await window.atlas.toggleTop();
      e.target.classList.toggle("on", on);
      e.target.textContent = on ? "已置顶" : "置顶";
    };
    $("loc-rescan").onclick = async () => {
      const p = await window.atlas.rescan();
      if (p) handlePosition(p);
    };
    $("loc-pick").onclick = async () => {
      const r = await window.atlas.pickDir();
      if (!r) return;
      setStatus(`目录已切换：<span class="file">${r.dir}</span>`);
      if (r.firstShot) handlePosition(r.firstShot);
    };
  }

  window.atlas.onEnv((env) => {
    injectPanel();
    if (env.currentMap) liveMap = env.currentMap;
    // 窗口偏矮时折叠地图面板，把空间让给任务列表
    if (innerHeight <= 800) {
      const mp = document.getElementById("panel-maps");
      if (mp) mp.open = false;
    }
    const dot = $("locate-dot");
    if (dot) dot.style.color = env.dirExists ? "#5cb85c" : "#d9534f";
    setStatus(env.dirExists
      ? `<div class="loc-line dim">监听中：<span class="file" title="${env.shotDir}">${shortPath(env.shotDir)}</span></div>
         <div class="loc-line dim">游戏里按截图键，这里自动跳位置</div>`
      : `<div class="loc-line" style="color:#d9534f">没找到截图目录，点「换目录」手动选</div>`);
    if (env.firstShot) handlePosition(env.firstShot);
  });

  window.atlas.onWatchError((msg) => setStatus(`<div class="loc-line" style="color:#d9534f">监听失败：${msg}</div>`));
  // 地图（重新）载入完成后重放最后一次定位，避免事件早于地图就绪而丢失
  window.__atlasMapReady = () => {
    if (!last) return;
    const S = window.ATLAS;
    // 归属地图未知时不画，宁可等下一次定位
    if (!playerMap) { clearPlayer(); return; }
    clearPlayer();
    window.ATLAS.panePlayer = null;
    drawPlayer(last, S.current);
  };

  window.atlas.onPosition(handlePosition);

  /* 小地图浮窗的标点快照：app.js 每次重绘后把「实际画出来的点」交过来，
   * 主进程转发给小窗，图层勾选/任务过滤天生一致（不用在小窗里重写一套图层逻辑）。 */
  window.atlasSyncMini = (payload) => {
    try { if (window.atlas && window.atlas.sendMiniSync) window.atlas.sendMiniSync(payload); } catch (e) {}
  };

  /* ---------- 小地图浮窗（画中画） ----------
   * 顶栏 ▣ 按钮；热键 ` 也能开关，所以状态用轮询同步（1 秒一次，成本可忽略） */
  (function bindMini() {
    const btn = $("btn-mini");
    if (!btn || !window.atlas.toggleMini) return;
    btn.classList.remove("hidden");
    btn.onclick = async () => {
      const r = await window.atlas.toggleMini();
      btn.classList.toggle("on", !!(r && r.on));
      btn.title = r && r.on
        ? `小地图已开（${r.size}px）· 点这里关闭 · 右键改热键`
        : "小地图浮窗（画中画，` 键开关，右键改热键）";
      if (window.atlasTip) window.atlasTip(r && r.on ? "小地图浮窗已开" : "小地图浮窗已关", 1600);
    };
    // 右键直接跳到「定位」页签里的热键设置
    btn.oncontextmenu = (e) => {
      e.preventDefault();
      if (window.openDrawer) window.openDrawer("locate");
    };
    setInterval(async () => {
      try {
        const st = await window.atlas.getMiniState();
        btn.classList.toggle("on", !!(st && st.on));
      } catch (e) {}
    }, 1500);
  })();

  // 游戏日志里进图/切图时推来的当前地图名（比截图坐标可靠，坐标区间会重叠）
  if (window.atlas.onCurrentMap) {
    window.atlas.onCurrentMap((m) => {
      if (m && m.norm) liveMap = m.norm;
      console.log("[atlas] current-map", m && m.raw, m && m.norm);
      // 启动时定位事件可能早于日志就绪，那张截图没有 logMap、只能按坐标猜图。
      // 日志一到就纠正一次，否则界面会一直停在猜错的那张图上（文字已改正、标记没跟着走）。
      if (last && !last.logMap && m && m.norm) {
        last.logMap = m.norm;
        applyPosition(last).catch(() => {});
      }
    });
  }

  /* ================= 任务进度：来自游戏日志 ================= */
  if (window.atlas.onTaskEvents) {
    const APPLIED_KEY = "atlas_tasksync_applied_v1";
    const ADDED_KEY = "atlas_tasksync_added_v1";
    const AUTO_KEY = "atlas_tasksync_auto_v1";
    const TS_ZH = { started: "开始", failed: "失败", done: "完成" };

    let auto = localStorage.getItem(AUTO_KEY) !== "0";
    let applied = new Set(JSON.parse(localStorage.getItem(APPLIED_KEY) || "[]"));
    let autoAdded = new Set(JSON.parse(localStorage.getItem(ADDED_KEY) || "[]"));
    let queue = [];        // 任务数据未就绪时暂存
    let deferred = [];     // 自动勾选关着时暂存的事件
    let feed = [];         // 面板展示用（最近 8 条）
    let logEnv = null;
    let autoCount = 0;     // 本次运行自动勾了多少

    const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const tasksReady = () => {
      const S = window.ATLAS;
      return !!(S && S.tasks && S.tasks.length);
    };
    const tipStatus = (msg) => {
      const el = $("ts-status");
      if (!el) return;
      const d = document.createElement("div");
      d.className = "loc-line";
      d.style.color = "#c8aa64";
      d.textContent = msg;
      el.appendChild(d);
      setTimeout(() => d.remove(), 4000);
    };
    const taskName = (id) => {
      const S = window.ATLAS;
      const t = S && S.taskById ? S.taskById.get(id) : null;
      return t ? t.n : "未知任务 " + id.slice(0, 6);
    };

    function renderStatus() {
      const el = $("ts-status");
      if (!el) return;
      if (!logEnv || !logEnv.logDir) {
        el.innerHTML = '<div class="loc-line" style="color:#d9534f">没找到游戏日志目录</div>' +
          '<div class="loc-line dim">点「换目录」选 &lt;游戏安装目录&gt;\\Logs</div>';
        return;
      }
      if (!logEnv.exists) {
        el.innerHTML = `<div class="loc-line" style="color:#d9534f">日志目录不存在</div>
          <div class="loc-line file">${esc(logEnv.logDir)}</div>`;
        return;
      }
      el.innerHTML = `<div class="loc-line dim">监听中：<span class="file" title="${esc(logEnv.logDir)}">${esc(shortPath(logEnv.logDir))}</span></div>
        <div class="loc-line dim">${logEnv.sessions} 场会话 · 识别 ${logEnv.events} 条任务事件${
          autoCount ? ` · 本次自动勾选 ${autoCount}` : ""}</div>`;
    }

    function renderFeed() {
      const el = $("ts-feed");
      if (!el) return;
      if (!feed.length) { el.innerHTML = '<div class="loc-line dim">还没有任务事件</div>'; return; }
      el.innerHTML = feed.slice(-8).reverse().map((ev) => {
        const color = ev.status === "done" ? "#5cb85c" : ev.status === "failed" ? "#d9534f" : "#a9b4be";
        const when = ev.ts ? String(ev.ts).slice(5, 16) : "";
        return `<div class="loc-line"><span style="color:${color}">${TS_ZH[ev.status] || ev.status}</span> · ${
          esc(taskName(ev.taskId))} <span class="dim">${when}</span></div>`;
      }).join("");
    }

    // 从日志事件重建「进行中」集合：开始→加入，完成/失败→移出
    function syncActive(list2, reset) {
      const S = window.ATLAS;
      if (!S) return;
      const set = new Set(reset ? [] : (S.active || []));
      for (const ev of list2) {
        if (!ev || !ev.taskId) continue;
        if (ev.status === "started") set.add(ev.taskId);
        else if (ev.status === "done" || ev.status === "failed") set.delete(ev.taskId);
      }
      if (window.atlasSetActive) window.atlasSetActive([...set]);
    }

    // 只加不减地批量勾选（写一次 localStorage，重绘一次）
    function applyEvents(list) {
      if (!tasksReady()) { queue.push(...list); return; }
      if (!auto) {
        // 关着就先攒着，等打开时补勾（同一个事件只留一条）
        const have = new Set(deferred.map((e) => e.id));
        for (const ev of list) if (ev && ev.id && !applied.has(ev.id) && !have.has(ev.id)) deferred.push(ev);
        if (deferred.length > 800) deferred = deferred.slice(-800);
        return;
      }
      const fresh = [];
      for (const ev of list) {
        if (!ev || !ev.id || applied.has(ev.id)) continue;
        applied.add(ev.id);
        if (ev.status === "done") fresh.push(ev.taskId);
      }
      localStorage.setItem(APPLIED_KEY, JSON.stringify([...applied].slice(-5000)));
      if (!fresh.length) return;
      const added = window.atlasMarkDone ? window.atlasMarkDone([...new Set(fresh)]) : [];
      const list0 = Array.isArray(added) ? added : [];
      if (list0.length) {
        list0.forEach((id) => autoAdded.add(id));
        localStorage.setItem(ADDED_KEY, JSON.stringify([...autoAdded].slice(-5000)));
        autoCount += list0.length;
        renderStatus();
      }
    }

    function onEvents(payload) {
      const list = (payload && payload.events) || [];
      if (!list.length) return;
      // 回填时按全量事件重算进行中；日常增量直接合并
      syncActive(list, !!(payload && payload.backfill));
      feed.push(...list);
      if (feed.length > 60) feed = feed.slice(-60);
      renderFeed();
      applyEvents(list);
    }

    function flushQueue() {
      if (!queue.length || !tasksReady()) return;
      const batch = queue; queue = [];
      applyEvents(batch);
    }

    function injectSyncPanel() {
      const host = document.getElementById("pane-sync");
      if (!host || $("tasksync-panel")) return;
      const sec = document.createElement("section");
      sec.className = "sync-panel";
      sec.id = "tasksync-panel";
      sec.innerHTML = `
        <div class="panel-h"><span>任务进度</span><span class="muted" id="ts-dot">●</span></div>
        <div id="ts-epoch"></div>
        <div id="ts-status" class="loc-status">等待日志…</div>
        <div id="ts-feed" class="loc-status"></div>
        <div class="loc-btns">
          <button id="ts-auto" class="chip ${auto ? "on" : ""}">自动勾选</button>
          <button id="ts-reset" class="chip">重置任务进度</button>
          <button id="ts-reset-all" class="chip">转生全清</button>
          <button id="ts-undo" class="chip">撤销自动勾选</button>
          <button id="ts-rescan" class="chip">重扫</button>
          <button id="ts-pick" class="chip">换目录</button>
        </div>`;
      host.appendChild(sec);

      $("ts-auto").onclick = (e) => {
        auto = !auto;
        e.target.classList.toggle("on", auto);
        localStorage.setItem(AUTO_KEY, auto ? "1" : "0");
        if (auto) {
          flushQueue();
          if (deferred.length) { const d = deferred; deferred = []; applyEvents(d); }
        }
      };
      const doReset = async (all) => {
        if (!confirm(all
          ? "转生全清：清空本地的任务进度（完成 / 进行中）、剧情勾选、藏身处建造进度？\n只清 Atlas 本地记录，游戏数据不受影响；重置后只统计此刻之后的任务事件。"
          : "清空本地的任务进度（完成 / 进行中）？\n只清 Atlas 本地任务记录，游戏数据不受影响；重置后只统计此刻之后的任务事件。")) return;
        const r = await window.atlas.resetTaskProgress();
        // 清掉去重集合，避免回填又把旧事件算回来
        applied = new Set();
        autoAdded = new Set();
        deferred = [];
        queue = [];
        localStorage.setItem(APPLIED_KEY, "[]");
        localStorage.setItem(ADDED_KEY, "[]");
        if (all && window.atlasResetAll) window.atlasResetAll();
        else if (window.atlasResetTasks) window.atlasResetTasks();
        autoCount = 0;
        renderStatus();
        tipStatus(`已重置，从 ${(r && r.since) || "现在"} 之后重新统计`);
      };
      $("ts-reset").onclick = () => doReset(false);
      $("ts-reset-all").onclick = () => doReset(true);

      $("ts-undo").onclick = () => {
        const ids = [...autoAdded];
        if (!ids.length) { tipStatus("没有可撤销的自动勾选"); return; }
        const n = window.atlasUnmarkDone ? window.atlasUnmarkDone(ids) : 0;
        autoAdded = new Set();
        localStorage.setItem(ADDED_KEY, "[]");
        autoCount = 0;
        renderStatus();
        tipStatus(`已撤销 ${n} 个自动勾选`);
      };
      $("ts-rescan").onclick = async () => {
        logEnv = await window.atlas.rescanLogs();
        renderStatus();
      };
      $("ts-pick").onclick = async () => {
        const env = await window.atlas.pickLogDir();
        if (env) { logEnv = env; renderStatus(); }
      };
      renderStatus();
      renderFeed();
    }

    window.atlas.onLogEnv((env) => {
      logEnv = env;
      const dot = $("ts-dot");
      if (dot) dot.style.color = env && env.exists ? "#5cb85c" : "#d9534f";
      renderStatus();
    });

    window.addEventListener("atlas-tasks-reset", () => {
      applied = new Set();
      autoAdded = new Set();
      deferred = [];
      queue = [];
      localStorage.setItem(APPLIED_KEY, "[]");
      localStorage.setItem(ADDED_KEY, "[]");
      autoCount = 0;
      renderStatus();
    });

    // 检测到新档（wipe / 转生）时给一条提示，点一下就切起点
    if (window.atlas.onNewEpoch) {
      window.atlas.onNewEpoch(async (info) => {
        const slot = $("ts-epoch");
        if (!slot) return;
        slot.innerHTML = `<div class="loc-line" style="color:#c8aa64">
          检测到新档：<b>${String(info.ts).slice(0, 16)}</b><br>
          <button class="chip" id="ts-epoch-btn" style="margin-top:4px">以这一刻为统计起点</button>
        </div>`;
        const btn = slot.querySelector("#ts-epoch-btn");
        btn.onclick = async () => {
          btn.disabled = true;
          window.atlasResetTasks && window.atlasResetTasks();     // 先清本地
          const r = await window.atlas.setEpoch(info.ts);          // 写断点
          if (r && r.ok) {
            await window.atlas.rescanLogs();                       // 重扫并回填
            tipStatus(`统计起点已设为 ${String(info.ts).slice(0, 16)}`);
            slot.innerHTML = "";
          } else {
            btn.disabled = false;
            tipStatus("设置失败：" + ((r && r.error) || "未知"));
          }
        };
      });
    }

    window.atlas.onTaskEvents(onEvents);

    // 面板在 env 到达后建；任务数据可能晚于事件到达，靠定时器冲刷队列
    window.atlas.onEnv(() => { injectSyncPanel(); });
    document.addEventListener("DOMContentLoaded", () => setTimeout(injectSyncPanel, 200));
    setInterval(() => { if (!$("tasksync-panel")) injectSyncPanel(); flushQueue(); }, 700);
    window.atlas.getLogEnv().then((env) => { logEnv = env; renderStatus(); }).catch(() => {});
  }
})();