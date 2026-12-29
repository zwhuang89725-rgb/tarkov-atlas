/* 小地图浮窗（画中画）渲染层
 * 独立窗口，只显示三样东西：底图 + 自己（含朝向、短轨迹）+ 撤离点。
 * 坐标数学与 web/app.js 完全一致：
 *   transform → L.Transformation(t0, t1, t2*-1, t3)
 *   projection 先按 coordinateRotation 绕原点旋转
 *   游戏坐标 → Leaflet：L.latLng(z, x)（z 当 lat）
 * 定位来自主进程的 position 事件（游戏截图文件名），本页不读游戏、不注入。
 */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const LS_ZOOM = "atlas_mini_zoom_v1";
  const LS_OP = "atlas_mini_opacity_v1";     // 整窗透明度（30~100）
  const LS_NAMES = "atlas_mini_names_v1";    // 是否常显任务名

  const S = {
    maps: [], cur: null, map: null,
    base: null, pinLayer: null, playerLayer: null, labelLayer: null,
    mk: null, trailLine: null, trail: [],
    lastPos: null, follow: true, zoomMemo: {}, tipTimer: 0,
    opacity: 1, showNames: false, taskPts: [], hoverPts: [], hoverEl: null,
  };

  /* ---------------- 坐标系统（与 app.js 一致） ---------------- */
  function applyRotation(latLng, rotation) {
    if (!latLng.lat && !latLng.lng) return L.latLng(0, 0);
    if (!rotation) return latLng;
    const a = (rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    const x = latLng.lng, y = latLng.lat;
    return L.latLng(x * s + y * c, x * c - y * s);
  }
  function makeCRS(cfg) {
    const t = cfg.transform || [1, 0, 1, 0], rot = cfg.rotation || 0;
    return L.extend({}, L.CRS.Simple, {
      transformation: new L.Transformation(t[0], t[1], t[2] * -1, t[3]),
      projection: L.extend({}, L.Projection.LonLat, {
        project: (l) => L.Projection.LonLat.project(applyRotation(l, rot)),
        unproject: (p) => applyRotation(L.Projection.LonLat.unproject(p), -rot),
      }),
    });
  }
  const ll = (x, z) => L.latLng(z, x);
  const toBounds = (b) => L.latLngBounds([b[0][1], b[0][0]], [b[1][1], b[1][0]]);

  /* ---------------- 朝向：四元数 → 屏幕角度（与 desktop.js 一致） ---------------- */
  function headingDeg(q, rotation) {
    if (!q || q.length < 4) return null;
    const [qx, qy, qz, qw] = q;
    const fx = 2 * (qx * qz + qw * qy);
    const fz = 1 - 2 * (qx * qx + qy * qy);
    const a = ((rotation || 0) * Math.PI) / 180;
    const c = Math.cos(a), s = Math.sin(a);
    const rlng = fx * c - fz * s;
    const rlat = fx * s + fz * c;
    const screenX = rlng, screenY = -rlat;   // Leaflet：lng 右正、lat 上正 → 屏幕 y 取反
    return (Math.atan2(screenX, -screenY) * 180) / Math.PI;
  }

  function playerIcon(deg) {
    const rot = deg == null ? "" : `transform:rotate(${deg}deg)`;
    return L.divIcon({
      className: "player-icon",
      html: `<div class="pm"><img src="./icons/player-position.png" style="${rot}"></div>`,
      iconSize: [26, 26], iconAnchor: [13, 13],
    });
  }

  function tip(msg, ms) {
    const el = $("tip");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(S.tipTimer);
    S.tipTimer = setTimeout(() => el.classList.remove("show"), ms || 1400);
  }

  // 坐标是否落在这张图的范围内（海关/立交桥/街区这些世界坐标互相包含，光靠它判图会错，
  // 但用来挡「上一局的坐标」刚好）
  function insideMap(x, z, cfg) {
    const b = cfg && cfg.bounds;
    if (!b) return true;
    const x1 = Math.min(b[0][0], b[1][0]), x2 = Math.max(b[0][0], b[1][0]);
    const z1 = Math.min(b[0][1], b[1][1]), z2 = Math.max(b[0][1], b[1][1]);
    return x >= x1 && x <= x2 && z >= z1 && z <= z2;
  }

  /* ---------------- 楼层：只显示地面层（小窗不给切层，保持安静） ---------------- */
  const FALLBACK_MAIN = /^(ground_level|ground_floor|first_floor|second_floor|third_floor|fourth_floor|fifth_floor|sixth_floor|roof|underground_level|underground|basement|bunkers)$/i;
  const ALWAYS_RE = /^(ground|trees|river|border|outdoors|limit|limits|water|streams|terrain|terrains|gravel|rocks|roads|dirt_roads|normal_roads|main_roads|high_roads|highways|pavement|railway|train_tracks|fence|powerlines|powerline_towers|base_terrain|structure|garage|ramps|big_ramps|buildings|danger)$/i;

  function pickGround(svg) {
    // 返回 { groups: Map<层id, [g...]>, groundId }
    const layerNodes = [...svg.querySelectorAll("g[data-layer]")];
    const buckets = new Map();
    if (layerNodes.length) {
      layerNodes.forEach((g) => {
        const id = g.getAttribute("data-layer");
        if (!id) return;
        if (!buckets.has(id)) buckets.set(id, []);
        buckets.get(id).push(g);
      });
    } else {
      let cur = null;
      [...svg.children].forEach((g) => {
        if (g.tagName.toLowerCase() !== "g" || !g.id) return;
        const k = g.id.toLowerCase();
        if (ALWAYS_RE.test(k)) return;
        if (FALLBACK_MAIN.test(k)) { cur = g.id; if (!buckets.has(cur)) buckets.set(cur, []); buckets.get(cur).push(g); }
        else if (cur) buckets.get(cur).push(g);
      });
    }
    const keys = [...buckets.keys()];
    const groundId = keys.find((k) => /ground/i.test(k) && !/underground|basement|bunker/i.test(k)) || keys[0] || null;
    return { buckets, groundId };
  }

  /* ---------------- 打开一张图 ---------------- */
  async function openMap(norm) {
    if (!norm || !S.maps.length) return;
    if (S.cur && S.cur.norm === norm && S.map) return;       // 同图不重建
    const cfg = S.maps.find((m) => m.norm === norm) || S.maps.find((m) => m.key === norm);
    if (!cfg) return;

    if (S.map) { S.map.remove(); S.map = null; }             // 切图 = 销毁重建
    S.cur = cfg;
    S.mk = null; S.trail = []; S.trailLine = null;
    const bounds = cfg.bounds ? toBounds(cfg.bounds) : null;
    const isTile = !cfg.svg && !!cfg.tilePath;
    const maxZ = Math.max(7, (cfg.maxZoom || 5) + 2);

    const map = L.map("m", {
      // 小窗可以比主窗再退一档：数据里的 minZoom 是按 1500px 主窗定的，
      // 420px 的小窗按同样的 minZoom 看，视野只剩一两条街，想退全景都退不了
      crs: makeCRS(cfg), minZoom: Math.max(0, (cfg.minZoom || 1) - 1), maxZoom: maxZ,
      zoomSnap: isTile ? 1 : 0.2, zoomDelta: isTile ? 1 : 0.5,
      preferCanvas: true, attributionControl: false, zoomControl: false,
      scrollWheelZoom: true,
      // 左键留给地图平移：拖地图 = 看别处（会取消跟随），拖窗用顶栏
      // 小窗不做缩放/淡入动画：盖在游戏上的窗口要立刻响应，
      // 而且窗口被系统降频时 rAF 不跑，动画式缩放会「点了没反应」（实测踩过）
      zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false,
    });
    S.map = map;

    // 默认视野：按地图尺寸自适应，一屏大约看到 1/6 张图（街区级分辨率）。
    // 别用 fitBounds 的 zoom 再加大——小窗只有 420px，fit 出来的 zoom 会被 minZoom 夹住，
    // 一加 3 档就成了「一屏十几个世界单位」，整张图看着纯黑（实测踩过）。
    const defaultZoom = (cfg2, side) => {
      const b = cfg2.bounds;
      const w = b ? Math.abs(b[1][0] - b[0][0]) : 0;
      const h = b ? Math.abs(b[1][1] - b[0][1]) : 0;
      const full = Math.max(w, h) || 500;
      const span = Math.max(60, Math.min(320, full / 6));      // 视野里大约这么多世界单位
      const z = Math.log2(side / span);
      const q = Math.round(z * 2) / 2;                          // 0.5 一档
      return Math.max(Math.max(0, (cfg2.minZoom || 1) - 1), Math.min(maxZ, q));
    };
    if (bounds) {
      map.setMaxBounds(bounds.pad(0.6));
      const saved = S.zoomMemo[cfg.norm];
      const side = Math.max(160, (map.getSize().x || 420));
      const z = typeof saved === "number" ? saved : defaultZoom(cfg, side);
      const center = S.lastPos ? ll(S.lastPos.x, S.lastPos.z) : bounds.getCenter();
      map.setView(center, z, { animate: false });
    } else {
      map.setView([0, 0], 2);
    }

    if (cfg.svg) {
      try {
        const txt = await fetch("./maps/" + cfg.svg).then((r) => r.text());
        if (!S.map || S.cur !== cfg) return;                  // 等图期间切走了
        const doc = new DOMParser().parseFromString(txt, "image/svg+xml");
        const svg = doc.documentElement;
        svg.removeAttribute("width"); svg.removeAttribute("height");
        svg.style.width = "100%"; svg.style.height = "100%";
        const { buckets, groundId } = pickGround(svg);
        S.floorCount = buckets.size;
        buckets.forEach((els, k) => {
          const on = k === groundId;
          els.forEach((g) => { g.style.display = on ? "" : "none"; g.style.opacity = on ? "1" : ""; });
        });
        S.base = L.svgOverlay(svg, toBounds(cfg.bounds), { interactive: false }).addTo(map);
      } catch (e) {
        tip("底图载入失败：" + cfg.svg, 3000);
      }
    } else if (cfg.tilePath) {
      S.base = L.tileLayer(cfg.tilePath, {
        tileSize: cfg.tileSize || 256, bounds, noWrap: true,
        maxNativeZoom: cfg.maxZoom || 5, maxZoom: maxZ,
      }).addTo(map);
    }

    S.pinLayer = L.layerGroup().addTo(map);
    S.playerLayer = L.layerGroup().addTo(map);
    S.labelLayer = L.layerGroup().addTo(map);
    S.taskPts = [];
    S.hoverPts = [];
    bindHover(map);

    // 顶栏图名 + 缩放记忆
    if ($("mname")) $("mname").textContent = cfg.name + (cfg.svg ? "" : " · 在线瓦片");
    map.on("zoomend", () => {
      S.zoomMemo[cfg.norm] = map.getZoom();
      try { localStorage.setItem(LS_ZOOM, JSON.stringify(S.zoomMemo)); } catch (e) {}
      tip("缩放 " + map.getZoom().toFixed(1) + "×");
    });

    drawPins();
    if (S.lastPos && insideMap(S.lastPos.x, S.lastPos.z, cfg)) {
      drawPlayer(S.lastPos, cfg);
      if (S.follow) map.panTo(ll(S.lastPos.x, S.lastPos.z), { animate: false });
    }
    // 拖动地图 = 平移看别处，同时取消跟随（按 ◎ 恢复跟随）
    map.on("dragstart", () => setFollow(false));
    map.invalidateSize();
  }

  /* ---------------- 标点：跟主软件勾选一致 ----------------
   * 不在小窗里重算图层：主窗每次重绘把「实际画出来的点」整份推过来（mini-sync），
   * 这里只负责照着摆。这样图层勾选、任务只画进行中、去重规则天然一致。
   */
  /* 主窗推来的 label 是富文本 tooltip（撤离点条件带 <br><span class="ex-cond">…）。
   * 小窗气泡用 textContent 写，必须先把标签剥掉，否则会把源码原样显示出来。 */
  function plainLabel(s) {
    return String(s || "")
      .replace(/<br\s*\/?>/gi, " · ")
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'")
      .replace(/&amp;/gi, "&")
      .replace(/\s+/g, " ")
      .replace(/(\s*·\s*)+$/, "")
      .trim();
  }

  function pinCounts(list) {
    const c = { marker: 0, task: 0 };
    (list || []).forEach((p) => { if (p.k === "t") c.task++; else c.marker++; });
    return c;
  }

  function drawPins() {
    if (!S.pinLayer) return;
    S.pinLayer.clearLayers();
    if (S.labelLayer) S.labelLayer.clearLayers();
    S.taskPts = [];
    S.hoverPts = [];
    hideHover();
    const d = S.sync;
    if (!d || !S.cur || d.norm !== S.cur.norm) { S.pinCounts = { marker: 0, task: 0 }; return; }
    (d.pins || []).forEach((p) => {
      if (p.k === "t") {
        // 任务点：跟主窗同款指南针（小一号），颜色/已完成沿用主窗算好的
        const size = p.g ? 15 : 18;
        const html = `<div class="mp${p.d ? " done" : ""}" style="--c:${p.c || "#4ec9e0"}">
          <svg viewBox="0 0 40 40">
            <circle cx="20" cy="20" r="15.5" fill="${p.g ? "#eef6ff" : "#f7fbff"}" stroke="var(--c)" stroke-width="${p.g ? 3.6 : 4.5}"${p.g ? ' stroke-dasharray="4.5 3.6"' : ""}/>
            <path d="M20 8.8 L23.8 21.4 L20 19 L16.2 21.4 Z" fill="${p.d ? "#8b949e" : "#e0433a"}"/>
            <path d="M20 31.2 L16.2 18.6 L20 21 L23.8 18.6 Z" fill="#95a0b0"/>
          </svg></div>`;
        const m = L.marker(ll(p.x, p.z), {
          icon: L.divIcon({ className: "task-pin", html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] }),
          interactive: false, keyboard: false,   // 保持不抢鼠标：拖地图照常，任务名走就近命中
        }).addTo(S.pinLayer);
        void m;
        const nm = plainLabel(p.l);
        S.taskPts.push({ x: p.x, z: p.z, name: nm, done: !!p.d });
        S.hoverPts.push({ x: p.x, z: p.z, name: nm, done: !!p.d, kind: "t", r: 14 });
      } else {
        const s = Math.max(10, Math.min(26, p.s || 16));
        const ic = L.icon({
          iconUrl: "./icons/" + p.f, iconSize: [s, s], iconAnchor: [s / 2, s / 2], className: "pin",
        });
        const m = L.marker(ll(p.x, p.z), { icon: ic, interactive: false, keyboard: false }).addTo(S.pinLayer);
        if (p.l) m.bindTooltip(p.l, { direction: "top", opacity: 0.85 });
        // 图层标点（撤离点 / 上锁的门 / 容器…）同样能悬停看名字；命中半径跟着图标大小走
        S.hoverPts.push({
          x: p.x, z: p.z, name: plainLabel(p.l), done: false, kind: "m",
          r: Math.max(12, s / 2 + 4),
        });
      }
    });
    drawLabels();
    S.pinCounts = pinCounts(d.pins);
  }

  /* 任务名常显：L.tooltip 常驻标签（只给任务点，图层标点不挂牌） */
  function drawLabels() {
    const box = S.labelLayer;
    if (!box) return;
    box.clearLayers();
    if (!S.showNames) return;
    S.taskPts.forEach((t) => {
      if (!t.name) return;
      L.tooltip({
        permanent: true, direction: "top", offset: [0, -8], opacity: 1,
        className: "mlab" + (t.done ? " done" : ""),
      }).setLatLng(ll(t.x, t.z)).setContent(t.name).addTo(box);
    });
  }

  /* 名字悬停：marker 全是 interactive:false（不抢地图拖动），所以自己做就近命中——
     鼠标命中半径内最近的那个点浮出名字（任务点 / 撤离点 / 上锁的门 / 容器一视同仁）；
     开了「常显任务名」时任务点不再弹（标签已经在那了），图层标点照弹。 */
  function nearestPin(pt, allowTask) {
    const map = S.map;
    if (!map) return null;
    let best = null, bd = Infinity;
    S.hoverPts.forEach((t) => {
      if (!t.name) return;
      if (!allowTask && t.kind === "t") return;
      const q = map.latLngToContainerPoint(ll(t.x, t.z));
      const d = Math.hypot(q.x - pt.x, q.y - pt.y);
      if (d <= (t.r || 14) && d < bd) { bd = d; best = t; }
    });
    return best;
  }

  function hideHover() {
    if (S.hoverEl) S.hoverEl.classList.remove("on");
  }

  function bindHover(map) {
    if (!S.hoverEl) {
      const host = $("m");
      if (!host) return;
      const el = document.createElement("div");
      el.id = "hp";
      host.appendChild(el);
      S.hoverEl = el;
    }
    map.on("mousemove", (e) => {
      if (S.dragging) { hideHover(); return; }   // 拖着地图找位置时别一路跟着弹名字
      const t = nearestPin(e.containerPoint, !S.showNames);
      if (!t) { hideHover(); return; }
      const el = S.hoverEl;
      el.textContent = t.name + (t.done ? " ✓" : "");
      el.classList.add("on");
      // 夹在窗口内：撤离点条件这种长文本会换行，贴边时别被裁掉
      const host = $("m");
      const ew = el.offsetWidth, eh = el.offsetHeight;
      const hw = (host && host.clientWidth) || 420;
      const hh = (host && host.clientHeight) || 420;
      const cx = Math.min(Math.max(e.containerPoint.x, ew / 2 + 4), Math.max(ew / 2 + 4, hw - ew / 2 - 4));
      const cy = Math.max(e.containerPoint.y - 12, eh + 2);
      el.style.left = Math.round(cx) + "px";
      el.style.top = Math.round(Math.min(cy, hh)) + "px";
    });
    map.on("mouseout", hideHover);
    map.on("zoomstart", hideHover);
    map.on("dragstart", () => { S.dragging = true; hideHover(); });
    map.on("dragend", () => { S.dragging = false; });
  }

  /* ---------------- 顶栏两个新开关：透明度 / 常显任务名 ---------------- */
  function setOpacity(v) {
    const n = Math.max(30, Math.min(100, Math.round(+v || 100)));
    S.opacity = n / 100;
    const w = $("wrap");
    if (w) w.style.opacity = String(S.opacity);
    const sl = $("op");
    if (sl) { if (+sl.value !== n) sl.value = n; sl.title = "小地图透明度 " + n + "%"; }
    try { localStorage.setItem(LS_OP, String(n)); } catch (e) {}
  }

  function setShowNames(on) {
    S.showNames = !!on;
    const b = $("btn-names");
    if (b) b.classList.toggle("on", S.showNames);
    try { localStorage.setItem(LS_NAMES, S.showNames ? "1" : "0"); } catch (e) {}
    hideHover();
    drawLabels();
  }

  /* 主窗推来的图层/标点快照 */
  function onSync(d) {
    if (!d || !d.pins) return;
    S.sync = d;
    drawPins();
  }

  /* ---------------- 玩家位置 ---------------- */
  function drawPlayer(pos, cfg) {
    const map = S.map;
    if (!map || !cfg) return;
    const latlng = ll(pos.x, pos.z);
    const deg = headingDeg(pos.quat, cfg.rotation);

    if (S.mk && S.mk._map && S.mk._map !== map) S.mk = null;
    if (S.mk && S.mk._map) {
      S.mk.setLatLng(latlng).setIcon(playerIcon(deg));
    } else {
      S.mk = L.marker(latlng, { icon: playerIcon(deg), interactive: false, keyboard: false, zIndexOffset: 1000 })
        .addTo(S.playerLayer || map);
    }

    S.trail.push(latlng);
    if (S.trail.length > 30) S.trail.shift();
    if (S.trailLine) S.playerLayer.removeLayer(S.trailLine);
    S.trailLine = L.polyline(S.trail, {
      color: "#ffcc55", weight: 2, opacity: 0.5, dashArray: "4 4", interactive: false,
    }).addTo(S.playerLayer);
  }

  function onPosition(p) {
    if (!p || typeof p.x !== "number") return;
    S.lastPos = p;
    if (!S.map || !S.cur) return;
    // 日志说的图和当前画的图不一致 → 等 current-map 切过去，别画在错图上
    if (p.logMap && p.logMap !== S.cur.norm) return;
    // 坐标落在图外（切图间隙/上一局的坐标）就丢弃：硬画会把视角拖到图外，界面一片空
    if (!insideMap(p.x, p.z, S.cur)) return;
    drawPlayer(p, S.cur);
    if (S.follow) S.map.panTo(ll(p.x, p.z), { animate: false });
  }

  function setFollow(on) {
    S.follow = !!on;
    const b = $("btn-follow");
    if (b) b.classList.toggle("on", S.follow);
    if (S.follow && S.lastPos && S.map) S.map.panTo(ll(S.lastPos.x, S.lastPos.z), { animate: false });
  }

  /* ---------------- 启动 ---------------- */
  async function boot() {
    try { S.zoomMemo = JSON.parse(localStorage.getItem(LS_ZOOM) || "{}") || {}; } catch (e) { S.zoomMemo = {}; }

    // 顶栏两个开关：透明度（整窗 opacity）+ 常显任务名，都记本地
    let savedOp = "100", savedNames = false;
    try {
      savedOp = localStorage.getItem(LS_OP) || "100";
      savedNames = localStorage.getItem(LS_NAMES) === "1";
    } catch (e) {}
    setOpacity(savedOp);
    setShowNames(savedNames);
    const bo = $("op"), bn = $("btn-names");
    if (bo) bo.oninput = () => setOpacity(bo.value);
    if (bn) bn.onclick = () => setShowNames(!S.showNames);

    S.maps = await fetch("./data/maps.json").then((r) => r.json());

    const bf = $("btn-follow"), bc = $("btn-close");
    if (bf) bf.onclick = () => setFollow(!S.follow);
    if (bc) bc.onclick = () => { if (window.atlas && window.atlas.closeMini) window.atlas.closeMini(); };

    const A = window.atlas;
    if (A && A.isDesktop) {
      if (A.onPosition) A.onPosition(onPosition);
      if (A.onCurrentMap) A.onCurrentMap((m) => { if (m && m.norm) openMap(m.norm); });
      if (A.onMiniSync) A.onMiniSync(onSync);
      if (A.getMiniSync) A.getMiniSync().then(onSync).catch(() => {});
      if (A.getMiniState) {
        try {
          const st = await A.getMiniState();
          if (st && st.mapNorm) await openMap(st.mapNorm);
        } catch (e) {}
      }
    }
    bindResizeGrip();          // 左下角拖拽缩放
  }

  /* ---------------- 整窗拖动 ----------------
   * 拖窗只走顶栏（CSS -webkit-app-region:drag，系统原生、最跟手）。
   * 地图区域留给 Leaflet 平移：拖地图 = 看别处，同时取消跟随（◎ 恢复）。
   */
  let resizeState = null;

  /* 左下角拖拽缩放：以「右下角固定」为准（窗口往左上长），松手才落盘 */
  function bindResizeGrip() {
    const g = $("grip");
    if (!g || g.dataset.bound) return;
    g.dataset.bound = "1";
    g.addEventListener("pointerdown", async (e) => {
      if (e.button !== 0) return;
      e.preventDefault(); e.stopPropagation();
      resizeState = { sx: e.screenX, sy: e.screenY };
      try { g.setPointerCapture(e.pointerId); } catch (err) {}
      if (window.atlas && window.atlas.miniResizeStart) window.atlas.miniResizeStart();
    });
    g.addEventListener("pointermove", (e) => {
      if (!resizeState) return;
      const dx = e.screenX - resizeState.sx;
      const dy = e.screenY - resizeState.sy;
      // 别用 requestAnimationFrame：小窗被系统降频/在后台时 rAF 不跑，
      // 缩放会「按下没反应」。改成时间节流直接发（12ms ≈ 80Hz，够顺）
      const now = performance.now();
      if (now - (resizeState.last || 0) < 12) return;
      resizeState.last = now;
      if (window.atlas && window.atlas.miniResizeMove) window.atlas.miniResizeMove(dx, dy);
    });
    const end = () => {
      if (!resizeState) return;
      resizeState = null;
      if (window.atlas && window.atlas.miniResizeEnd) window.atlas.miniResizeEnd();
    };
    g.addEventListener("pointerup", end);
    g.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
  }

  /* 主进程自检用的小钩子（远程验证：截图前先切图 / 伪造一次定位 / 改窗口大小后重算尺寸） */
  window.ATLAS_MINI_OPEN = (norm) => openMap(norm);
  window.ATLAS_MINI_POS = (x, z, logMap) => onPosition({ x, z, quat: [0, 0, 0, 1], logMap: logMap || (S.cur ? S.cur.norm : null) });
  window.ATLAS_MINI_RESIZE = () => { if (S.map) S.map.invalidateSize(); };
  window.ATLAS_MINI_SYNC = (d) => { onSync(d); return S.pinCounts || null; };
  window.ATLAS_MINI_SIZER = (dx) => {
    // 模拟左下角拖拽：走与界面完全相同的 IPC 路径
    if (!window.atlas || !window.atlas.miniResizeStart) return "noipc";
    return window.atlas.miniResizeStart().then(() => {
      window.atlas.miniResizeMove(dx, 0);
      return new Promise((r) => setTimeout(() => { window.atlas.miniResizeEnd(); r("ok"); }, 200));
    });
  };
  window.ATLAS_MINI_SETZOOM = (z) => {
    try {
      if (!S.map) return "nomap";
      const ret = S.map.setZoom(+z || 2);
      return { z: S.map.getZoom(), ret: !!(ret && ret.getZoom), anim: !!S.map._animatingZoom,
        optMin: S.map.options.minZoom, layersMin: S.map._layersMinZoom,
        locked: !!S.map._locked };
    } catch (e) { return "ERR " + e.message; }
  };
  window.ATLAS_MINI_STATE = () => ({
    map: S.cur ? S.cur.norm : null,
    name: S.cur ? S.cur.name : null,
    zoom: S.map ? S.map.getZoom() : null,
    center: S.map ? [Math.round(S.map.getCenter().lat * 10) / 10, Math.round(S.map.getCenter().lng * 10) / 10] : null,
    follow: S.follow,
    hasPlayer: !!S.mk,
    trail: S.trail.length,
    floorGroups: S.floorCount || 0,
    minZoom: S.map ? S.map.getMinZoom() : null,
    maxZoom: S.map ? S.map.getMaxZoom() : null,
    mapW: S.map ? S.map.getSize().x : null,
    mapH: S.map ? S.map.getSize().y : null,
    dragging: S.map ? !!S.map.dragging._enabled : null,
    pins: S.pinCounts || null,
    syncNorm: S.sync ? S.sync.norm : null,
    opacity: S.opacity,
    showNames: S.showNames,
    taskPts: S.taskPts.length,
    hoverPts: S.hoverPts.length,
    labels: S.labelLayer ? S.labelLayer.getLayers().length : 0,
  });
  window.ATLAS_MINI_OP = (v) => { setOpacity(v); return S.opacity; };
  window.ATLAS_MINI_NAMES = (on) => { setShowNames(on == null ? !S.showNames : on); return S.showNames; };
  window.ATLAS_MINI_HOVER = (x, y) => {
    const t = nearestPin(L.point(+x, +y), true);
    return t ? t.name : null;
  };

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
