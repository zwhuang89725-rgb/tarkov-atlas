/* TarkovAtlas · 前端主逻辑
 * 坐标数学与 tarkov.dev 一致（MIT）：
 *   CRS = L.CRS.Simple + L.Transformation(t[0], t[1], t[2]*-1, t[3])
 *   projection 先按 coordinateRotation 绕原点旋转再投影；点位 latLng=(z,x)
 */

const STORE_KEY = "atlas_tarkov_progress_v1";
const ACTIVE_KEY = "atlas_tasksync_active_v1";    // 进行中任务（来自游戏日志的「开始」事件）
const PIN_SCOPE_KEY = "atlas_pin_scope_v1";       // active=只画进行中，all=全画
const HZ_KEY = "atlas_hideout_v1";                // 藏身处建造进度
const ICON = (f, s = 22) => L.icon({
  iconUrl: "./icons/" + f, iconSize: [s, s], iconAnchor: [s / 2, s / 2], className: "mk",
});

const S = {
  maps: [], tasks: [], traders: {}, taskById: new Map(),
  current: null, map: null,
  base: null, svg: null, floors: {},
  markerLayer: null, zoneLayer: null, hlLayer: null,
  done: new Set(JSON.parse(localStorage.getItem(STORE_KEY) || "[]")),
  active: new Set(JSON.parse(localStorage.getItem(ACTIVE_KEY) || "[]")),
  pinScope: localStorage.getItem(PIN_SCOPE_KEY) || "active",
  view: "map",                       // map | hideout
  hideout: [],                       // 藏身处设施（build.py 编译）
  landmarks: {},                     // 中文地名：{ 地图norm: [{n,x,z,r}] }
  hz: JSON.parse(localStorage.getItem(HZ_KEY) || "{}"),   // { stationId: {lv, got:{}} }
  hzSort: "ready",
  tvOnlyMap: false,        // 任务页默认看全部任务，不跟地图筛选联动
  tvShowDone: false,       // 已完成分组默认收起
  tvTree: localStorage.getItem("atlas_tv_tree") === "1",   // 任务页用任务树展示
  ttFold: new Set(JSON.parse(localStorage.getItem("atlas_tt_fold") || "[]")),   // 折叠的商人组
  ttClosed: new Set(),     // 折叠的任务节点（默认全展开）
  filter: { q: "", trader: "", kappa: false, onlyMap: true, hideDone: false },
  layers: {
    extractPmc: true, extractScav: true, extractShared: true, extractTransit: true,
    spawnPmc: false, spawnScav: false, spawnBoss: false,
    taskPins: true, containers: false, locks: true, hazards: true,
    landmarks: true,
  },
  counts: {},
  floor: 0,
  floorList: [],          // 从 SVG 推断出的楼层组 [{id,label}]
};

/* ---------------- 坐标系统 ---------------- */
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
const esc = (s) => String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/* ---------------- 图层定义 ---------------- */
const LAYERS = [
  { g: "撤离点", items: [
    { k: "extractPmc", label: "PMC 撤离", icon: "extract_pmc.png" },
    { k: "extractScav", label: "Scav 撤离", icon: "extract_scav.png" },
    { k: "extractShared", label: "共享撤离", icon: "extract_shared.png" },
    { k: "extractTransit", label: "转移点", icon: "extract_transit.png" },
  ]},
  { g: "刷新点", items: [
    { k: "spawnPmc", label: "PMC 出生点", icon: "spawn_pmc.png" },
    { k: "spawnScav", label: "Scav 出生点", icon: "spawn_scav.png" },
    { k: "spawnBoss", label: "Boss 出生点", icon: "spawn_boss.png" },
  ]},
  { g: "任务", items: [
    { k: "taskPins", label: "任务标点", icon: "quest_objective.png" },
    { k: "landmarks", label: "中文地名", icon: null },
  ]},
  { g: "物资与环境", items: [
    { k: "containers", label: "战利品容器", icon: "container_crate.png" },
    { k: "locks", label: "上锁的门", icon: "lock.png" },
    { k: "hazards", label: "危险区 / 雷区", icon: "hazard.png" },
  ]},
];

/* ---------------- 启动 ---------------- */
async function boot() {
  let landmarks;
  const [maps, tasks, traders, hideout, lm] = await Promise.all([
    fetch("./data/maps.json").then((r) => r.json()),
    fetch("./data/tasks.json").then((r) => r.json()),
    fetch("./data/traders.json").then((r) => r.json()),
    fetch("./data/hideout.json").then((r) => r.json()).catch(() => []),
    fetch("./data/landmarks.json").then((r) => r.json()).catch(() => ({})),
  ]);
  landmarks = lm || {};
  S.maps = maps; S.tasks = tasks; S.traders = traders; S.hideout = hideout || []; S.landmarks = landmarks;
  tasks.forEach((t) => S.taskById.set(t.id, t));

  renderMapList();
  renderLayerPanel();
  renderTraderFilter();
  updatePinScopeUI();
  bindUI();
  syncFilterChips();
  renderLegend();
  updateProgress();

  // 网页版没有截图定位/日志同步，隐藏对应页签
  if (!(window.atlas && window.atlas.isDesktop)) {
    document.querySelectorAll('.drawer-tabs button[data-tab="locate"], .drawer-tabs button[data-tab="sync"]')
      .forEach((b) => b.classList.add("hidden"));
  }

  document.body.dataset.view = "map";
  openMap(S.maps.find((m) => m.key === "customs") || S.maps[0]);
}

function tip(msg, ms = 2400) {
  const el = document.getElementById("tip");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(tip._t);
  tip._t = setTimeout(() => el.classList.add("hidden"), ms);
}

/* ---------------- 侧栏：地图 ---------------- */
function renderMapList() {
  const box = document.getElementById("map-list");
  box.innerHTML = "";
  S.maps.forEach((m) => {
    const b = document.createElement("button");
    b.textContent = m.name;
    b.title = m.name;
    b.dataset.key = m.key + "|" + m.norm;
    b.onclick = () => openMap(m);
    box.appendChild(b);
  });
  document.getElementById("maps-count").textContent = S.maps.length + " 张";
}

/* ---------------- 左上：本图进行中 ---------------- */
function renderLiveCard() {
  const box = document.getElementById("live-list");
  const cnt = document.getElementById("live-count");
  const more = document.getElementById("live-more");
  if (!box || !S.current) return;
  const cur = S.current.norm;
  const list = S.tasks
    .filter((t) => S.active.has(t.id) && !S.done.has(t.id) && onMap(t, cur))
    .sort((a, b) => (b.k - a.k) || (a.lv - b.lv) || a.n.localeCompare(b.n, "zh"));
  if (cnt) cnt.textContent = list.length ? list.length : "";
  if (!list.length) {
    box.innerHTML = '<div class="empty">本图没有进行中的任务<br><span style="font-size:11px">去「任务」里挑要做的</span></div>';
  } else {
    box.innerHTML = list.slice(0, 3).map((t) => {
      const n = taskPts(t, cur).length;
      // 有归属但没坐标：照常列出（用户要能看到「本图有这个任务」），只标注没点位
      return `
      <div class="lv-item" data-id="${t.id}" data-pts="${n}">
        <div class="r1">${esc(t.n)}${t.k ? '<span class="k">KAPPA</span>' : ""}</div>
        <div class="r2"><i>${esc(S.traders[t.tr] || "?")}</i><i${n ? "" : ' class="nopts"'}>${n ? n + " 个点位" : "无坐标点位"}</i><i>Lv.${t.lv}</i></div>
      </div>`;
    }).join("");
    box.querySelectorAll(".lv-item").forEach((el) => {
      el.onclick = () => {
        openDetail(el.dataset.id);
        if (+el.dataset.pts) focusTask(el.dataset.id);
        else tip("这个任务的坐标点位数据缺失，详情里看目标文案");
      };
    });
  }
  if (more) more.textContent = list.length > 3 ? `+ 本图还有 ${list.length - 3} 个进行中` : "";
}

/* ---------------- 地图弹层 / 抽屉 ---------------- */
function toggleMapPop(on) {
  const pop = document.getElementById("map-pop");
  const btn = document.getElementById("btn-maps");
  if (!pop) return;
  const show = on === undefined ? pop.classList.contains("hidden") : on;
  pop.classList.toggle("hidden", !show);
  if (btn) btn.classList.toggle("on", show);
}

function setDrawerTab(tab) {
  document.querySelectorAll(".drawer-tabs button").forEach((b) =>
    b.classList.toggle("on", b.dataset.tab === tab));
  document.querySelectorAll(".pane").forEach((p) =>
    p.classList.toggle("hidden", p.dataset.pane !== tab));
  saveDrawerState();
}

const DRAWER_KEY = "atlas_drawer_state_v1";

function saveDrawerState() {
  const d = document.getElementById("drawer");
  if (!d) return;
  const on = d.classList.contains("open") ? 1 : 0;
  const tab = (document.querySelector(".drawer-tabs button.on") || {}).dataset;
  try { localStorage.setItem(DRAWER_KEY, JSON.stringify({ on, tab: tab ? tab.tab : "tasks" })); } catch {}
}

function openDrawer(tab) {
  const d = document.getElementById("drawer");
  if (!d) return;
  if (tab) setDrawerTab(tab);
  d.classList.add("open");
  const scrim = document.getElementById("scrim");
  if (scrim) scrim.classList.remove("hidden");
  const btn = document.getElementById("btn-tasks");
  if (btn) btn.classList.add("on");
  saveDrawerState();
}

function closeDrawer() {
  const d = document.getElementById("drawer");
  if (!d) return;
  d.classList.remove("open");
  const scrim = document.getElementById("scrim");
  if (scrim) scrim.classList.add("hidden");
  const btn = document.getElementById("btn-tasks");
  if (btn) btn.classList.remove("on");
  saveDrawerState();
}

/* ---------------- 侧栏：图层 ---------------- */
const CORE_LAYERS = ["extractPmc", "extractScav", "extractShared", "taskPins", "landmarks", "locks", "hazards"];

function renderLayerPanel() {
  const box = document.getElementById("layer-panel");
  if (!box) return;
  const all = [];
  LAYERS.forEach((grp) => grp.items.forEach((it) => all.push(it)));
  const core = CORE_LAYERS.map((k) => all.find((i) => i.k === k)).filter(Boolean);
  const rest = all.filter((i) => !CORE_LAYERS.includes(i.k));

  const mkRow = (it) => {
    const row = document.createElement("div");
    row.className = "layer-row" + (S.layers[it.k] ? "" : " off");
    row.dataset.k = it.k;
    row.title = it.label;
    row.innerHTML = `<span class="cb"></span>${it.icon
      ? `<img src="./icons/${it.icon}" alt="">`
      : '<span class="layer-glyph">名</span>'}
      <span class="lbl">${it.label}</span><span class="cnt" data-cnt="${it.k}"></span>`;
    if (it.k === "taskPins") row.querySelector(".lbl").id = "pin-label";
    row.onclick = () => {
      S.layers[it.k] = !S.layers[it.k];
      row.classList.toggle("off", !S.layers[it.k]);
      drawAll();
    };
    return row;
  };

  box.innerHTML = "";
  core.forEach((it) => box.appendChild(mkRow(it)));

  if (rest.length) {
    const more = document.createElement("div");
    more.className = "layer-more hidden";
    rest.forEach((it) => more.appendChild(mkRow(it)));
    box.appendChild(more);

    const btn = document.createElement("div");
    btn.className = "layer-more-btn";
    btn.innerHTML = '<span>更多图层</span><span class="ar">▾</span>';
    btn.onclick = () => {
      const closed = more.classList.toggle("hidden");
      btn.querySelector(".ar").textContent = closed ? "▾" : "▴";
      btn.querySelector("span").textContent = closed ? "更多图层" : "收起图层";
    };
    box.appendChild(btn);
  }
}

function updateCounts() {
  Object.entries(S.counts).forEach(([k, v]) => {
    const el = document.querySelector(`[data-cnt="${k}"]`);
    if (el) el.textContent = v ? v : "";
  });
  const el = document.getElementById("marker-count");
  if (el) {
    const total = Object.entries(S.counts)
      .filter(([k]) => k !== "taskPins")
      .reduce((a, [, v]) => a + v, 0);
    el.textContent = total ? "可见 " + total : "全部隐藏";
  }
}

/* ---------------- 地图 ---------------- */
async function openMap(cfg) {
  S.current = cfg;
  S.floor = 0;
  document.querySelectorAll("#map-list button").forEach((b) => {
    b.classList.toggle("on", b.dataset.key === cfg.key + "|" + cfg.norm);
  });
  const nm = document.getElementById("cur-map-name");
  if (nm) nm.textContent = cfg.name + (cfg.hasSvg ? "" : " · 在线瓦片");

  if (S.map) { S.map.remove(); S.map = null; }
  const bounds = cfg.bounds ? toBounds(cfg.bounds) : null;
  // 瓦片图必须整数缩放：小数 zoom 会拼出 /2.75/ 这种非法瓦片路径（实验室全 404 的根因）
  const isTileMap = !cfg.svg && !!cfg.tilePath;
  const map = L.map("map", {
    crs: makeCRS(cfg), minZoom: cfg.minZoom || 1,
    maxZoom: Math.max(7, (cfg.maxZoom || 5) + 2),
    zoomSnap: isTileMap ? 1 : 0.25,
    zoomDelta: isTileMap ? 1 : 0.5,
    preferCanvas: true,
    attributionControl: false, zoomControl: false,
  });
  L.control.zoom({ position: "topright" }).addTo(map);
  S.map = map;
  S.floors = {};

  if (bounds) { map.setMaxBounds(bounds.pad(0.35)); map.fitBounds(bounds); }
  else map.setView([0, 0], 2);

  if (cfg.svg) {
    try {
      const txt = await fetch("./maps/" + cfg.svg).then((r) => r.text());
      const doc = new DOMParser().parseFromString(txt, "image/svg+xml");
      const svg = doc.documentElement;
      svg.removeAttribute("width"); svg.removeAttribute("height");
      svg.style.width = "100%"; svg.style.height = "100%";
      // 楼层：优先用 SVG 自带的 data-layer 标注（Shebuka 的规范），
      // 没有标注的图（立交桥/终端/森林）再回退到"主组 + 后续兄弟组"结构推断。
      const FALLBACK_MAIN = /^(ground_level|ground_floor|first_floor|second_floor|third_floor|fourth_floor|fifth_floor|sixth_floor|roof|underground_level|underground|basement|bunkers)$/i;
      const ALWAYS_RE = /^(ground|trees|river|border|outdoors|limit|limits|water|streams|terrain|terrains|gravel|rocks|roads|dirt_roads|normal_roads|main_roads|high_roads|highways|pavement|railway|train_tracks|fence|powerlines|powerline_towers|base_terrain|structure|garage|ramps|big_ramps|buildings|danger)$/i;

      const layerNodes = [...svg.querySelectorAll("g[data-layer]")];
      const buckets = new Map();     // layerId -> { els:[g], keep:[layerId] }

      if (layerNodes.length) {
        layerNodes.forEach((g) => {
          const id = g.getAttribute("data-layer");
          if (!id || buckets.has(id)) return;
          const keep = g.getAttribute("data-keep-with-group");
          buckets.set(id, { els: [g], keep: keep ? [keep] : [] });
        });
      } else {
        // 回退：只看 SVG 顶层的 g（嵌套子组不参与分层）
        let cur = null;
        [...svg.children].forEach((g) => {
          if (g.tagName.toLowerCase() !== "g" || !g.id) return;
          const k = g.id.toLowerCase();
          if (ALWAYS_RE.test(k)) return;              // 地形常驻
          if (FALLBACK_MAIN.test(k)) {
            cur = g.id;
            if (!buckets.has(cur)) buckets.set(cur, { els: [], keep: [] });
            buckets.get(cur).els.push(g);
          } else if (cur) {
            buckets.get(cur).els.push(g);             // 附属组跟随当前层
          }
        });
      }

      const ORDER = ["ground_level", "ground_floor", "first_floor", "second_floor", "third_floor",
        "fourth_floor", "fifth_floor", "sixth_floor", "roof", "underground_level", "underground",
        "basement", "bunkers"];
      const keys = [...buckets.keys()].sort((a, b) => {
        const ia = ORDER.indexOf(a.toLowerCase()), ib = ORDER.indexOf(b.toLowerCase());
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });

      S.floors = {};
      S.floorList = [];
      let upCount = 0;
      keys.forEach((k) => {
        const low = k.toLowerCase();
        let label;
        if (/underground|basement|bunker/.test(low)) label = "地下";
        else if (/ground/.test(low)) label = "地面";
        else if (low === "roof") label = "屋顶";
        else { upCount += 1; label = (upCount + 1) + "F"; }
        S.floors[k] = buckets.get(k);
        S.floorList.push({ id: k, label: label });
      });

      if (S.floorList.length) {
        const gi = S.floorList.findIndex((f) => /ground/i.test(f.id));
        S.floor = gi >= 0 ? gi : 0;
        applyFloor();      // 内部会隐藏非当前层
      }
      S.svg = svg;
      S.isTile = false;
      S.base = L.svgOverlay(svg, bounds, { interactive: false }).addTo(map);
    } catch (e) { tip("底图载入失败：" + cfg.svg); }
  } else if (cfg.tilePath) {
    S.base = L.tileLayer(cfg.tilePath, {
      tileSize: cfg.tileSize || 256, bounds, noWrap: true,
      maxNativeZoom: cfg.maxZoom || 5, maxZoom: Math.max(7, (cfg.maxZoom || 5) + 2),
    }).addTo(map);

    // 瓦片图的楼层 = 每层一套独立瓦片（实验室 / 破冰船），切层就是换图片地址
    S.isTile = true;
    S.floors = {};
    S.floorList = [{ id: "__ground__", label: "地面", tile: cfg.tilePath }];
    (cfg.layers || []).forEach((l, i) => {
      if (!l.tile) return;
      const nm = String(l.name || "");
      let label = nm || "L" + (i + 2);
      if (/second level|2nd/i.test(nm)) label = "2F";
      else if (/third level|3rd/i.test(nm)) label = "3F";
      else if (/fourth level|4th/i.test(nm)) label = "4F";
      else if (/technical|basement|underground/i.test(nm)) label = "地下";
      S.floorList.push({ id: nm || "L" + (i + 2), label: label, tile: l.tile });
    });
    S.floor = 0;
  } else {
    S.isTile = false;
  }

  renderFloorBar();

  S.hlLayer = L.layerGroup().addTo(map);
  S.markerLayer = L.layerGroup().addTo(map);
  S.zoneLayer = L.layerGroup().addTo(map);

  await drawAll();
  renderTaskList();
  renderLiveCard();
  closeDetail();
  const t = document.getElementById("tip");
  if (t) t.classList.add("hidden");
  if (window.__atlasMapReady) { try { window.__atlasMapReady(S.current); } catch (e) {} }

  // Alt+点击：把该点的游戏世界坐标打出来（补地名时用来取坐标，不影响普通点击）
  map.on("click", (e) => {
    if (!e.originalEvent || !e.originalEvent.altKey) return;
    const x = Math.round(e.latlng.lng * 10) / 10, z = Math.round(e.latlng.lat * 10) / 10;
    const txt = `{ "n": "这里叫什么？", "x": ${x}, "z": ${z}, "k": "俗称" }`;
    console.log("[地名坐标]", txt);
    tip(`坐标 x=${x} z=${z}（已输出到控制台）`, 6000);
  });

  map.on("zoomend", () => {
    clearTimeout(openMap._t);
    openMap._t = setTimeout(() => drawAll(), 130);
  });
}

function renderFloorBar() {
  const bar = document.getElementById("floor-bar");
  if (!bar) return;
  const list = S.floorList || [];
  bar.innerHTML = "";
  if (list.length <= 1) { bar.classList.add("hidden"); return; }
  bar.classList.remove("hidden");

  // 层数多的图（破冰船 17 层）用下拉，避免顶栏被撑爆
  if (list.length > 8) {
    const sel = document.createElement("select");
    sel.className = "floor-select";
    list.forEach((f, i) => {
      const o = document.createElement("option");
      o.value = i;
      o.textContent = (i + 1) + " · " + f.label;
      if (i === S.floor) o.selected = true;
      sel.appendChild(o);
    });
    sel.onchange = () => {
      S.floor = +sel.value;
      applyFloor();
      drawAll();
    };
    bar.appendChild(sel);
    return;
  }

  list.forEach((f, i) => {
    const b = document.createElement("button");
    b.textContent = f.label;
    if (i === S.floor) b.classList.add("on");
    b.onclick = () => {
      S.floor = i;
      [...bar.children].forEach((c) => c.classList.remove("on"));
      b.classList.add("on");
      applyFloor();
      drawAll();
    };
    bar.appendChild(b);
  });
}

function applyFloor() {
  const list = S.floorList || [];
  if (!list.length) return;
  const idx = Math.max(0, Math.min(S.floor, list.length - 1));
  const active = list[idx];

  // 瓦片图：换瓦片地址即可
  if (S.isTile) {
    if (active && active.tile && S.base && S.base.setUrl) S.base.setUrl(active.tile, false);
    return;
  }
  const show = new Set([active.id]);
  const keep = (S.floors[active.id] || {}).keep || [];
  keep.forEach((k) => show.add(k));          // 有些层要跟地面一起显示（楼轮廓叠地形）

  Object.entries(S.floors).forEach(([key, v]) => {
    const on = show.has(key);
    const isActive = key === active.id;
    (v.els || []).forEach((g) => {
      g.style.display = on ? "" : "none";
      // 保留作参照的层（地面）压暗，当前层正常亮度 → 一眼能看出切了层
      g.style.opacity = on ? (isActive ? "1" : "0.28") : "";
    });
  });
}

/* ---------------- 点位绘制 ---------------- */
async function drawAll() {
  if (!S.map || !S.markerLayer) return;
  S.markerLayer.clearLayers();
  S.zoneLayer.clearLayers();
  S.counts = {};

  const mk = await fetch("./data/markers/" + S.current.norm + ".json")
    .then((r) => r.json()).catch(() => null);
  if (!mk) { updateCounts(); return; }

  const add = (x, z, iconFile, size, label) => {
    const m = L.marker(ll(x, z), { icon: ICON(iconFile, size), keyboard: false });
    if (label) m.bindTooltip(label);
    m.addTo(S.markerLayer);
    return m;
  };

  mk.extracts.forEach((e) => {
    const key = e.f === "pmc" ? "extractPmc" : e.f === "scav" ? "extractScav" : "extractShared";
    if (!S.layers[key]) return;
    S.counts[key] = (S.counts[key] || 0) + 1;
    const file = e.f === "pmc" ? "extract_pmc.png" : e.f === "scav" ? "extract_scav.png" : "extract_shared.png";
    const facZh = e.f === "pmc" ? "PMC撤离点" : e.f === "scav" ? "Scav撤离点" : "合作撤离点";
    add(e.x, e.z, file, 26, `${e.n}（${facZh}）`);
  });

  mk.transits.forEach((t) => {
    if (!S.layers.extractTransit) return;
    S.counts.extractTransit = (S.counts.extractTransit || 0) + 1;
    add(t.x, t.z, "extract_transit.png", 26, "转移 → " + (t.to || ""));
  });

  mk.spawns.forEach((s) => {
    const key = s.k === "boss" ? "spawnBoss" : s.k === "scav" ? "spawnScav" : "spawnPmc";
    if (!S.layers[key]) return;
    S.counts[key] = (S.counts[key] || 0) + 1;
    const file = key === "spawnBoss" ? "spawn_boss.png" : key === "spawnScav" ? "spawn_scav.png" : "spawn_pmc.png";
    add(s.x, s.z, file, 16, null);
  });

  if (S.layers.containers) {
    mk.containers.forEach((c) => {
      c.p.forEach((p) => {
        S.counts.containers = (S.counts.containers || 0) + 1;
        add(p[0], p[1], "container_crate.png", 15, "战利品容器");
      });
    });
  }

  if (S.layers.locks) {
    mk.locks.forEach((l) => {
      S.counts.locks = (S.counts.locks || 0) + 1;
      add(l.x, l.z, "lock.png", 17, l.k ? "钥匙：" + l.k : "上锁" + (l.pw ? "（需供电）" : ""));
    });
  }

  if (S.layers.hazards) {
    const zi = S.current.minZoom || 1;
    const showArea = S.map.getZoom() >= zi + 1.5;
    mk.hazards.forEach((h) => {
      S.counts.hazards = (S.counts.hazards || 0) + 1;
      add(h.x, h.z, h.t === "mortar" ? "hazard_mortar.png" : "hazard.png", 22, h.t || "危险区");
      if (showArea && h.o && h.o.length > 2) {
        L.polygon(h.o.map((p) => ll(p[0], p[1])), {
          color: "#e0574f", weight: 1.5, opacity: .7, fillColor: "#e0574f", fillOpacity: .12,
          interactive: false,
        }).addTo(S.markerLayer);
      }
    });
  }

  renderLandmarks();
  drawTaskPins();
  updateCounts();
}

/* 中文地名：撤离点名自动生成 + 人工校对的建筑名。
   r=1 主要（任何缩放都显示、字大一号），r=2 次要（放大一级后才出现，避免小地图糊成一片） */
function renderLandmarks() {
  if (!S.markerLayer) return;
  if (!S.layers.landmarks) return;
  const list = (S.landmarks && S.landmarks[S.current.norm]) || [];
  if (!list.length) return;
  const placed = [];   // 同一处的多个地名（海岸线那几个攀岩通道）要上下错开，否则叠成一团
  list.forEach((p) => {
    const major = p.r === 1;   // r=1 只是字更大更亮，不再隐藏：地名任何缩放都常显
    S.counts.landmarks = (S.counts.landmarks || 0) + 1;
    const near = placed.filter((q) => Math.hypot(q.x - p.x, q.z - p.z) < 35).length;
    placed.push(p);
    const dy = near ? -7 + near * 16 : 0;
    const alias = p.k === "俗称";      // 玩家口头叫法，跟官方地名区分开
    L.marker(ll(p.x, p.z), {
      icon: L.divIcon({
        className: "lm" + (major ? " major" : "") + (alias ? " alias" : ""),
        html: `<span${dy ? ` style="transform:translate(-50%,-50%) translateY(${dy}px)"` : ""}>${esc(p.n)}</span>`,
        iconSize: null, iconAnchor: [0, 0],
      }),
      keyboard: false,
      interactive: false,   // 文字不挡地图点击
    }).addTo(S.markerLayer);
  });
}

/* ---------------- 任务标点 ---------------- */
/* 同一任务的 zones 会把同一个位置记多遍（例如 mark 与 visit 各一条，坐标只差 0.3~0.6），
   直接画会同一个箱子叠出好几个点、数量也虚高。按距离聚类去重，2 世界单位≈一个箱子的宽度 */
const PTS_MIN = 2.0;
function dedupePts(zs) {
  const out = [];
  (zs || []).forEach((z) => {
    if (typeof z.x !== "number" || typeof z.z !== "number") return;
    const dup = out.some((o) => o.map === z.map && Math.hypot(o.x - z.x, o.z - z.z) < PTS_MIN);
    if (!dup) out.push(z);
  });
  return out;
}
// 某任务在某图（不传=全部图）的去重点位
function taskPts(t, mapNorm) {
  return dedupePts((t.z || []).filter((z) => !mapNorm || z.map === mapNorm));
}

// 任务涉及的地图集合：build.py 出的 ms（含无坐标目标声明的 maps）+ 兜底 zones/主图
function taskMaps(t) {
  if (t._ms) return t._ms;
  const ms = new Set(t.ms || []);
  (t.z || []).forEach((z) => { if (z.map) ms.add(z.map); });
  if (t.m) ms.add(t.m);
  return (t._ms = [...ms]);
}
// 覆盖到这么多张图的目标（如「在任意地图击杀撤离」）不参与本图归属，
// 否则它会在每张图都跳出来占满「本图进行中」
const ANY_MAP_MIN = 8;
function onMap(t, cur) {
  if (!cur) return false;
  const ms = taskMaps(t);
  if (ms.length >= ANY_MAP_MIN) return taskPts(t, cur).length > 0;
  return ms.indexOf(cur) >= 0;
}

function currentTasks() {
  return S.tasks.filter((t) => onMap(t, S.current.norm));
}

// 当前图上要画的任务点位：默认只画「进行中」（接了还没做完的）
// 已完成的任务一律不画（无论是手动勾的完成还是日志同步的），否则地图上会一直挂着做过的任务
function pinTasks() {
  const list = currentTasks().filter((t) => !S.done.has(t.id));
  if (S.pinScope !== "active") return list;
  return list.filter((t) => S.active.has(t.id));
}

function updatePinScopeUI() {
  const lbl = document.getElementById("pin-label");
  if (lbl) lbl.textContent = S.pinScope === "active" ? "任务标点·进行中" : "任务标点·全部";
  const chip = document.getElementById("pin-scope");
  if (chip) {
    chip.classList.toggle("on", S.pinScope === "active");
    chip.textContent = S.pinScope === "active" ? "仅进行中点位" : "显示全部点位";
  }
}

function drawTaskPins() {
  if (!S.zoneLayer) return;
  S.zoneLayer.clearLayers();
  if (!S.layers.taskPins) { S.counts.taskPins = 0; updateCounts(); return; }
  let n = 0;
  pinTasks().forEach((t) => {
    const pts = taskPts(t, S.current.norm);
    if (!pts.length) return;
    const done = S.done.has(t.id);
    const color = done ? "#5a636c" : t.k ? "#c8aa64" : "#4ec9e0";
    pts.forEach((z, i) => {
      const m = L.marker(ll(z.x, z.z), {
        icon: L.divIcon({
          className: "task-pin",
          html: `<div class="tp${done ? " done" : ""}" style="--c:${color}"></div>`,
          iconSize: [18, 18], iconAnchor: [9, 9],
        }),
        keyboard: false,
      });
      m.bindTooltip(t.n + (pts.length > 1 ? ` (${i + 1}/${pts.length})` : "") + (done ? " ✓" : ""));
      m.on("click", () => { openDetail(t.id); focusTask(t.id); });
      m.addTo(S.zoneLayer);
      n++;
    });
  });
  S.counts.taskPins = n;
  updateCounts();
}

/* ---------------- 任务页：商人头像条 ---------------- */
function renderTraderBar() {
  const box = document.getElementById("tv-traders");
  if (!box) return;
  const ids = [...new Set(S.tasks.map((t) => t.tr).filter(Boolean))];
  ids.sort((a, b) => (S.traders[b] || "").localeCompare(S.traders[a] || "", "zh"));   // 常用商人靠前
  // 商人显示名：用社区通行的中文简称（英文全名截断后反而认不出）
  const TRADER_CN = {
    Prapor: "俄商", Therapist: "医生", Skier: "滑雪", Peacekeeper: "美商",
    Mechanic: "机械师", Ragman: "布商", Jaeger: "猎人", Fence: "黑商",
    Lightkeeper: "灯塔", "BTR Driver": "BTR", Ref: "裁判", "竞技场裁判": "竞技场",
  };
  const short = (n) => TRADER_CN[n] || (n || "").replace(/ /g, "").slice(0, 6);
  box.innerHTML = `<button class="td${!S.filter.trader ? " on" : ""}" data-tr="" title="全部商人">
      <span class="td-ph">全</span><i>全部</i></button>`
    + ids.map((id) => `<button class="td${S.filter.trader === id ? " on" : ""}" data-tr="${id}"
        title="${esc(S.traders[id] || "")}">
        <img src="./traders/${id}.webp" alt="" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'td-ph',textContent:'?'}))">
        <i>${esc(short(S.traders[id]))}</i></button>`).join("");
  box.querySelectorAll(".td").forEach((b) => {
    b.onclick = () => {
      S.filter.trader = b.dataset.tr || "";
      const sel = document.getElementById("trader");
      if (sel) sel.value = S.filter.trader;
      renderTraderBar();
      renderTasksView();
      renderTaskList();
    };
  });
}

/* ---------------- 任务树（按前置关系） ---------------- */
/* 任务之间有 taskRequirements 前置关系（503 个任务里 203 个有前置，链最深 18 级）。
   树模式 = 按商人分组，从「在本组里没有前置」的任务开始逐级缩进，一眼看出下一步该做什么。
   一个任务最多 5 个子任务，所以不会炸成一片。 */
function taskChildren() {
  if (S._children) return S._children;
  const ch = new Map();
  S.tasks.forEach((t) => (t.req || []).forEach((r) => {
    if (!S.taskById.has(r)) return;          // 前置不在库里（活动任务等）就断在这里
    if (!ch.has(r)) ch.set(r, []);
    ch.get(r).push(t.id);
  }));
  return (S._children = ch);
}

function taskTreeHtml(list, cur) {
  const inSet = new Set(list.map((t) => t.id));
  const ch = taskChildren();
  const NW = 172, NH = 24;              // 节点尺寸
  const COL = NW + 8;                   // 同层兄弟的水平间距
  const ROW = 62;                       // 每一层的垂直间距
  const byTrader = new Map();
  list.forEach((t) => {
    const k = t.tr || "?";
    if (!byTrader.has(k)) byTrader.set(k, []);
    byTrader.get(k).push(t);
  });
  // 有进行中任务的商人排前面，打开就能看到手上的活
  const actCnt = (k) => byTrader.get(k).filter((t) => S.active.has(t.id) && !S.done.has(t.id)).length;
  const traders = [...byTrader.keys()].sort((a, b) =>
    actCnt(b) - actCnt(a) || (S.traders[a] || "").localeCompare(S.traders[b] || "", "zh"));

  // 布局：每个商人一个横向区块，块内任务链自上而下生长（根在上、后续在下）
  let bx = 0, maxH = 0;
  const blocks = [];
  traders.forEach((tr) => {
    const arr = byTrader.get(tr);
    const ids = new Set(arr.map((t) => t.id));
    const pos = new Map();
    let cursor = 0;
    const walk = (id, depth) => {
      if (pos.has(id)) return pos.get(id).x;
      pos.set(id, null);
      const kids = (ch.get(id) || []).filter((c) => ids.has(c) && !pos.has(c));
      let x;
      if (!kids.length) {
        x = cursor; cursor += COL;
      } else {
        const xs = kids.map((k) => walk(k, depth + 1));
        x = (Math.min(...xs) + Math.max(...xs)) / 2;
      }
      pos.set(id, { x, y: depth * ROW });
      return x;
    };
    arr.filter((t) => !(t.req || []).some((r) => ids.has(r))).forEach((t) => walk(t.id, 0));
    arr.forEach((t) => { if (!pos.get(t.id)) walk(t.id, 0); });
    const w = Math.max(cursor, COL);
    const h = Math.max(0, ...[...pos.values()].filter(Boolean).map((v) => v.y)) + NH;
    blocks.push({ tr, arr, ids, pos, x0: bx, w, h: h + 40 });
    maxH = Math.max(maxH, h + 40);
    bx += w + 80;
  });

  let edgesSvg = "", nodesHtml = "";
  const TOP = 46;                        // 顶部留给商人标题
  blocks.forEach((b) => {
    nodesHtml += `<div class="ttc-band" data-y="${TOP + b.x0 * 0}" data-x="${b.x0}"
      style="left:${b.x0}px;top:8px;width:${b.w}px" title="点击聚焦这个商人">${esc(S.traders[b.tr] || "?")}
      <i>${b.arr.length} 个 · 已完成 ${b.arr.filter((t) => S.done.has(t.id)).length}</i></div>`;
    b.arr.forEach((t) => {
      const p = b.pos.get(t.id);
      if (!p) return;
      const st = S.done.has(t.id) ? "done" : S.active.has(t.id) ? "on" : "";
      const here = cur ? taskPts(t, cur).length : 0;
      const mapTag = here ? `<b>${here}</b>` : (cur && onMap(t, cur) ? '<b class="np">·</b>' : "");
      const L = b.x0 + p.x, T = TOP + p.y;
      nodesHtml += `<div class="ttc-node ${st}" data-id="${t.id}" title="${esc(t.n)} · Lv.${t.lv}"
        style="left:${L}px;top:${T}px">${esc(t.n.length > 14 ? t.n.slice(0, 14) + "…" : t.n)}${mapTag}</div>`;
      (ch.get(t.id) || []).forEach((c) => {
        if (!b.ids.has(c)) return;
        const cp = b.pos.get(c);
        if (!cp) return;
        const x1 = L + NW / 2, y1 = T + NH;
        const x2 = b.x0 + cp.x + NW / 2, y2 = TOP + cp.y;
        const midY = (y1 + y2) / 2;
        const cls = S.done.has(t.id) && S.done.has(c) ? "done" : "";
        edgesSvg += `<path class="${cls}" marker-end="url(#ttc-arrow)" d="M${x1} ${y1} C${x1} ${midY} ${x2} ${midY} ${x2} ${y2}"/>`;
      });
    });
  });

  const W = Math.max(bx, 800), H = TOP + maxH + 40;
  return '<div class="ttc-toolbar">'
    + '<span class="ttc-hint">滚轮缩放 · 拖动平移 · 点节点看详情 · 点商人名聚焦</span>'
    + '<button data-zoom="-">−</button><button data-zoom="+">＋</button>'
    + '<button data-zoom="reset">适应</button><span class="ttc-zoom">100%</span></div>'
    + '<div class="ttc-viewport" id="ttc-vp"><div class="ttc-world" id="ttc-world">'
    + `<div class="ttc-canvas" style="width:${W}px;height:${H}px">`
    + `<svg class="ttc-lines" width="${W}" height="${H}">`
    + `<defs><marker id="ttc-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">`
    + `<path d="M0 0 L8 4 L0 8 z" fill="rgba(200,170,100,.55)"/></marker></defs>`
    + edgesSvg + "</svg>" + nodesHtml + "</div></div></div>";
}

function bindTaskTree(body) {
  const vp = body.querySelector("#ttc-vp");
  const world = body.querySelector("#ttc-world");
  if (vp && world) {
    let scale = 1, ox = 0, oy = 0, drag = null;
    const zoomLbl = body.querySelector(".ttc-zoom");
    const apply = () => {
      world.style.transform = `translate(${ox}px,${oy}px) scale(${scale})`;
      if (zoomLbl) zoomLbl.textContent = Math.round(scale * 100) + "%";
      // 缩得太小就别显示文字了，糊成一片反而看不出结构
      world.classList.toggle("lod", scale < 0.62);
    };
    // 默认 100% 保证可读，直接停在第一个商人那一段
    (function initView() {
      scale = 1; ox = 12; oy = 10;
      apply();
    })();
    vp.onwheel = (e) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const mx = e.clientX - rect.left, my = e.clientY - rect.top;
      const ns = Math.min(1.6, Math.max(0.25, scale * (e.deltaY > 0 ? 0.9 : 1.1)));
      ox = mx - (mx - ox) * (ns / scale);
      oy = my - (my - oy) * (ns / scale);
      scale = ns; apply();
    };
    vp.onmousedown = (e) => {
      if (e.target.closest(".ttc-node")) return;
      drag = { x: e.clientX, y: e.clientY, ox, oy };
      vp.classList.add("dragging");
    };
    window.addEventListener("mousemove", (e) => {
      if (!drag) return;
      ox = drag.ox + (e.clientX - drag.x);
      oy = drag.oy + (e.clientY - drag.y);
      apply();
    });
    window.addEventListener("mouseup", () => {
      drag = null;
      if (vp) vp.classList.remove("dragging");
    });
    body.querySelectorAll(".ttc-band").forEach((band) => {
      band.onclick = () => {
        const x = +band.dataset.x || 0;
        ox = 14 - x * scale;      // 商人是横向并排的，聚焦它的区块
        oy = 10;
        apply();
      };
    });
    body.querySelectorAll("[data-zoom]").forEach((b) => {
      b.onclick = () => {
        const z = b.dataset.zoom;
        if (z === "reset") { scale = 1; ox = 0; oy = 0; }
        else {
          const ns = Math.min(1.6, Math.max(0.25, scale * (z === "+" ? 1.15 : 0.87)));
          const rect = vp.getBoundingClientRect();
          const mx = rect.width / 2, my = rect.height / 2;
          ox = mx - (mx - ox) * (ns / scale);
          oy = my - (my - oy) * (ns / scale);
          scale = ns;
        }
        apply();
      };
    });
  }
  body.querySelectorAll(".ttc-node").forEach((n) => {
    n.onclick = () => showTaskDetail(n.dataset.id);
  });
}

/* 从任务页跳到地图并定位（先切视图，等地图可见后 focusTask 再弹详情） */
function goTaskFromTasks(id) {
  setView("map");
  setTimeout(async () => {
    try { await focusTask(id); } finally { openDetail(id); }
  }, 120);
}

/* ---------------- 任务页（局外） ---------------- */
function renderTasksView() {
  const body = document.getElementById("tv-body");
  if (!body) return;
  const cur = S.current ? S.current.norm : null;
  const q = (S.filter.q || "").trim().toLowerCase();
  const list = S.tasks.filter((t) => {
    if (S.filter.kappa && !t.k) return false;
    if (S.filter.trader && t.tr !== S.filter.trader) return false;
    if (S.filter.hideDone && S.done.has(t.id)) return false;
    if (S.tvOnlyMap && !onMap(t, cur)) return false;
    if (q && !(t.n.toLowerCase().includes(q) || (t.d || "").toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => (b.k - a.k) || (a.lv - b.lv) || a.n.localeCompare(b.n, "zh"));
  const active = list.filter((t) => S.active.has(t.id) && !S.done.has(t.id));
  const todo = list.filter((t) => !S.active.has(t.id) && !S.done.has(t.id));
  const done = list.filter((t) => S.done.has(t.id));

  const total = S.tasks.length;
  const nDone = S.tasks.filter((t) => S.done.has(t.id)).length;
  const kTotal = S.tasks.filter((t) => t.k).length;
  const kDone = S.tasks.filter((t) => t.k && S.done.has(t.id)).length;
  const st = document.getElementById("tv-stats");
  const nActive = S.tasks.filter((t) => S.active.has(t.id) && !S.done.has(t.id)).length;
  if (st) st.innerHTML = `完成 <b>${nDone}</b>/${total} · Kappa <b>${kDone}</b>/${kTotal} · 进行中 <b>${nActive}</b> · 当前筛选 ${list.length} 条`;

  const cardHtml = (t) => {
    const here = cur ? taskPts(t, cur).length : 0;
    const objs = (t.obj || []).filter((o) => o.d).slice(0, 2)
      .map((o) => `<div>· ${esc(o.d)}</div>`).join("");
    return `<div class="tv-card on" data-id="${t.id}">
      <div class="tv-head"><span class="tv-name">${esc(t.n)}</span>${t.k ? '<span class="tv-k">KAPPA</span>' : ""}</div>
      <div class="tv-meta">${esc(S.traders[t.tr] || "?")} · Lv.${t.lv}${here ? ` · <em>本图 ${here} 个点位</em>`
        : (cur && onMap(t, cur) ? ' · <em class="nopts">本图 · 无坐标点位</em>' : "")}</div>
      ${objs ? `<div class="tv-objs">${objs}</div>` : ""}
      <div class="tv-acts">
        <button class="pri" data-act="focus" data-id="${t.id}">定位</button>
        <button data-act="done" data-id="${t.id}">标记完成</button>
      </div>
    </div>`;
  };

  const rowHtml = (t) => {
    const here = cur ? taskPts(t, cur).length : 0;
    return `<div class="tv-row${S.done.has(t.id) ? " done" : ""}" data-id="${t.id}">
      <input type="checkbox" ${S.done.has(t.id) ? "checked" : ""} data-id="${t.id}">
      <span class="n">${esc(t.n)}${t.k ? ' <span class="tv-k">KAPPA</span>' : ""}</span>
      <span class="tag">${esc(S.traders[t.tr] || "")}</span>
      <span class="m">Lv.${t.lv}${here ? " · 本图" + here : (cur && onMap(t, cur) ? " · 本图无坐标" : "")}</span>
    </div>`;
  };

  if (S.tvTree) {
    body.innerHTML = taskTreeHtml(list, cur);
    bindTaskTree(body);
    return;
  }

  let html = "";
  if (active.length) {
    html += `<div class="tv-group-h"><b>进行中</b>${active.length} 个</div>
      <div class="tv-grid">${active.map(cardHtml).join("")}</div>`;
  }
  if (todo.length) {
    html += `<div class="tv-group-h"><b>未完成</b>${todo.length} 个</div>
      ${todo.map(rowHtml).join("")}`;
  }
  if (done.length) {
    html += `<div class="tv-group-h tv-clickable" id="tv-done-toggle"><b>已完成</b>${done.length} 个<span class="tv-toggle">${S.tvShowDone ? "收起 ▴" : "展开 ▾"}</span></div>
      ${S.tvShowDone ? done.map(rowHtml).join("") : ""}`;
  }
  if (!html) html = '<div class="tv-empty">没有符合条件的任务</div>';
  body.innerHTML = html;

  // 交互
  // 跳任务：先开详情＋切回地图视图，等地图真正可见后再定位（focusTask 里可能要先 openMap 换图）
  const goTask = (id) => {
    setView("map");
    setTimeout(async () => {
      try {
        await focusTask(id);       // 可能要换图，openMap 内部会 closeDetail
      } finally {
        openDetail(id);            // 定位完再弹详情，保证不被切图的 closeDetail 关掉
      }
    }, 120);
  };

  body.querySelectorAll("[data-act]").forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      const id = b.dataset.id;
      if (b.dataset.act === "focus") goTask(id);
      if (b.dataset.act === "done") toggleTask(id, true);
    };
  });
  body.querySelectorAll(".tv-card").forEach((c) => {
    c.onclick = () => showTaskDetail(c.dataset.id);
  });
  body.querySelectorAll('.tv-row input[type=checkbox]').forEach((cb) => {
    cb.onclick = (e) => {
      e.stopPropagation();
      toggleTask(cb.dataset.id, cb.checked);
    };
  });
  body.querySelectorAll(".tv-row").forEach((r) => {
    r.onclick = (e) => {
      if (e.target.tagName === "INPUT") return;
      showTaskDetail(r.dataset.id);
    };
  });
  const doneToggle = document.getElementById("tv-done-toggle");
  if (doneToggle) doneToggle.onclick = () => {
    S.tvShowDone = !S.tvShowDone;
    renderTasksView();
  };
}

/* ---------------- 藏身处（局外建造） ---------------- */
function hzSave() {
  localStorage.setItem(HZ_KEY, JSON.stringify(S.hz));
}

function hzOf(id) {
  if (!S.hz[id]) S.hz[id] = { lv: 0, got: {} };
  if (!S.hz[id].got) S.hz[id].got = {};
  return S.hz[id];
}

// 算某设施「下一级」的需求与完成情况
function hzNeed(st) {
  const state = S.hz[st.id] || { lv: 0, got: {} };
  const cur = state.lv || 0;
  if (cur >= st.lv.length) return null;
  const level = st.lv[cur];
  const got = state.got || {};
  const items = (level.items || []).map((it, i) => {
    const key = level.l + "-" + i;
    return { ...it, key, have: got[key] || 0 };
  });
  const stations = (level.st || []).map((d) => {
    const dep = S.hideout.find((x) => x.n === d.n);
    const have = dep ? ((S.hz[dep.id] || {}).lv || 0) : 0;
    return { ...d, have, ok: have >= d.l };
  });
  const itemsOk = items.every((it) => it.have >= it.c);
  const depsOk = stations.every((d) => d.ok);
  return { cur, level, items, stations, traders: level.tr || [], skills: level.sk || [], itemsOk, depsOk, ok: itemsOk && depsOk };
}

function hzStats() {
  let built = 0, total = 0, ready = 0;
  S.hideout.forEach((st) => {
    total += st.lv.length;
    built += (S.hz[st.id] || {}).lv || 0;
    const need = hzNeed(st);
    if (need && need.ok) ready++;
  });
  return { built, total, ready };
}

function hzBump(stId, key, delta, needCount) {
  const state = hzOf(stId);
  const v = Math.max(0, Math.min(needCount, (state.got[key] || 0) + delta));
  state.got[key] = v;
  hzSave();
  renderHideout();
}

// 一键备齐 / 取消：金钱这类数量几百上千的材料没法靠 ＋ 点到满
function hzFill(stId, key, max) {
  const state = hzOf(stId);
  state.got[key] = (state.got[key] || 0) >= max ? 0 : max;
  hzSave();
  renderHideout();
}

function hzUpgrade(stId) {
  const st = S.hideout.find((x) => x.id === stId);
  if (!st) return;
  const need = hzNeed(st);
  if (!need || !need.ok) return;
  const state = hzOf(stId);
  state.lv = (state.lv || 0) + 1;
  state.got = {};                 // 升完后清空本级的收集计数
  hzSave();
  renderHideout();
  updateProgress();
  tip(`${st.n} 升到 Lv.${state.lv}`);
}

function renderHideout() {
  const grid = document.getElementById("hz-grid");
  if (!grid) return;
  if (!S.hideout.length) { grid.innerHTML = '<div class="hz-empty">没有藏身处数据，先跑一次 build.py</div>'; return; }

  const rows = S.hideout.map((st) => ({ st, need: hzNeed(st) }));
  if (S.hzSort === "ready") {
    rows.sort((a, b) => {
      const pa = a.need ? (a.need.ok ? 0 : a.need.itemsOk ? 1 : 2) : 3;
      const pb = b.need ? (b.need.ok ? 0 : b.need.itemsOk ? 1 : 2) : 3;
      return pa - pb || a.st.n.localeCompare(b.st.n, "zh");
    });
  } else {
    rows.sort((a, b) => a.st.n.localeCompare(b.st.n, "zh"));
  }

  const money = (n) => n >= 10000 ? (n / 1000).toFixed(0) + "k" : String(n);
  grid.innerHTML = rows.map(({ st, need }) => {
    const cur = need ? need.cur : st.lv.length;
    const lvText = need ? `Lv.${cur} / ${st.lv.length}` : "已满级";
    const head = `<div class="hz-head">
        ${st.icon ? `<img src="./${esc(st.icon)}" alt="">` : ""}
        <div class="hz-name">${esc(st.n)}</div>
        <span class="hz-lv${cur > 0 ? " on" : ""}">${lvText}</span>
      </div>`;

    if (!need) return `<div class="hz-card max">${head}<div class="hz-max">已满级</div></div>`;

    const items = need.items.map((it) => {
      const full = it.have >= it.c;
      return `
      <div class="hz-item${full ? " ok" : ""}">
        ${it.i ? `<img class="ico" src="./${esc(it.i)}" alt="">` : '<span class="ico ph"></span>'}
        <span class="nm">${esc(it.n)}${it.fir ? ' <span class="fir">FIR</span>' : ''}</span>
        <span class="need">${money(it.have)}/${money(it.c)}</span>
        <span class="hz-step">
          <button data-act="minus" data-st="${st.id}" data-key="${it.key}" data-max="${it.c}" title="减 1">−</button>
          <button data-act="plus" data-st="${st.id}" data-key="${it.key}" data-max="${it.c}" title="加 1">＋</button>
          <button class="ck${full ? " on" : ""}" data-act="fill" data-st="${st.id}" data-key="${it.key}" data-max="${it.c}" title="${full ? "取消备齐（清零）" : "一键备齐（直接记满）"}">✓</button>
        </span>
      </div>`;
    }).join("");

    const deps = [
      ...need.stations.map((d) => `<span class="${d.ok ? "" : "bad"}">${esc(d.n)} Lv.${d.have}/${d.l}</span>`),
      ...need.traders.map((t) => `<span>${esc(t.n)} ${t.op || ">="} ${t.v}</span>`),
      ...need.skills.map((k) => `<span>${esc(k.n)} Lv.${k.l}</span>`),
    ].join("");

    return `<div class="hz-card${need.ok ? " ready" : ""}">
      ${head}
      <div class="hz-next">下一级 Lv.${need.level.l} · 材料清单</div>
      <div class="hz-items">${items || '<div class="hz-none">本级不需要材料，只需满足前置</div>'}</div>
      ${deps ? `<div class="hz-deps">${deps}</div>` : ""}
      <div class="hz-actions">
        <button class="${need.ok ? "pri" : ""}" data-act="up" data-st="${st.id}" ${need.ok ? "" : "disabled"}>
          ${need.ok ? "升到 Lv." + (cur + 1)
            : (!need.itemsOk && !need.depsOk) ? "材料与前置都不满足"
            : !need.itemsOk ? "材料未备齐" : "前置未满足"}
        </button>
      </div>
    </div>`;
  }).join("");

  grid.querySelectorAll("button[data-act]").forEach((b) => {
    b.onclick = () => {
      const act = b.dataset.act, stId = b.dataset.st;
      if (act === "up") return hzUpgrade(stId);
      const max = +b.dataset.max;
      if (act === "fill") return hzFill(stId, b.dataset.key, max);
      hzBump(stId, b.dataset.key, act === "plus" ? 1 : -1, max);
    };
  });

  const s = hzStats();
  const el = document.getElementById("hz-stats");
  if (el) el.innerHTML = `已建 <b>${s.built}</b>/${s.total} 级 · 可升级 <b>${s.ready}</b> 个设施`;
}

/* ---------------- 视图切换 ---------------- */
function setView(v) {
  S.view = v;
  document.body.dataset.view = v;
  document.querySelectorAll(".viewtabs button").forEach((b) => {
    b.classList.toggle("on", b.dataset.view === v);
  });
  const hz = document.getElementById("hideout-view");
  const tv = document.getElementById("tasks-view");
  if (hz) hz.classList.toggle("hidden", v !== "hideout");
  if (tv) tv.classList.toggle("hidden", v !== "tasks");
  if (v === "hideout") renderHideout();
  else if (v === "tasks") { renderTraderBar(); renderTasksView(); }
  else if (S.map) setTimeout(() => S.map.invalidateSize(), 30);   // 从隐藏切回来要重算尺寸
  updateProgress();
  toggleMapPop(false);
}

/* ---------------- 任务列表 ---------------- */
function renderTraderFilter() {
  const ids = [...new Set(S.tasks.map((t) => t.tr).filter(Boolean))];
  ["trader", "tv-trader"].forEach((elId) => {
    const sel = document.getElementById(elId);
    if (!sel) return;
    ids.forEach((id) => {
      const o = document.createElement("option");
      o.value = id; o.textContent = S.traders[id] || id;
      sel.appendChild(o);
    });
  });
}

// 抽屉与任务页的筛选状态互相同步
function syncFilterChips() {
  document.querySelectorAll(".chip[data-f]").forEach((b) => {
    b.classList.toggle("on", !!S.filter[b.dataset.f]);
  });
  [["tv-kappa", "kappa"], ["tv-hidedone", "hideDone"]].forEach(([id, k]) => {
    const b = document.getElementById(id);
    if (b) b.classList.toggle("on", !!S.filter[k]);
  });
}

function filteredTasks() {
  const f = S.filter, q = f.q.trim().toLowerCase();
  return S.tasks.filter((t) => {
    if (f.kappa && !t.k) return false;
    if (f.trader && t.tr !== f.trader) return false;
    if (f.hideDone && S.done.has(t.id)) return false;
    if (f.onlyMap && !onMap(t, S.current.norm)) return false;
    if (q && !(t.n.toLowerCase().includes(q) || (t.d || "").toLowerCase().includes(q))) return false;
    return true;
  }).sort((a, b) => (b.k - a.k) || (a.lv - b.lv) || a.n.localeCompare(b.n, "zh"));
}

function renderTaskList() {
  const box = document.getElementById("task-list");
  const list = filteredTasks();
  box.innerHTML = "";
  document.getElementById("task-count").textContent = list.length + " 条";
  if (!list.length) { box.innerHTML = '<div class="empty">没有符合条件的任务</div>'; return; }
  const frag = document.createDocumentFragment();
  list.slice(0, 400).forEach((t) => {
    const row = document.createElement("div");
    row.className = "task" + (S.done.has(t.id) ? " done" : "");
    const cb = document.createElement("input");
    cb.type = "checkbox"; cb.checked = S.done.has(t.id);
    cb.onclick = (e) => { e.stopPropagation(); toggleTask(t.id, cb.checked); };
    const txt = document.createElement("div");
    txt.innerHTML = `<div class="tname">${esc(t.n)}${t.k ? '<span class="kbadge">KAPPA</span>' : ""}</div>
      <div class="tmeta">${esc(S.traders[t.tr] || "")} · Lv.${t.lv}${
        taskPts(t).length ? ` · ${taskPts(t).length} 个点位` : ' · <span style="opacity:.55">无点位</span>'}</div>`;
    row.appendChild(cb); row.appendChild(txt);
    row.onclick = () => { openDetail(t.id); focusTask(t.id); };
    frag.appendChild(row);
  });
  box.appendChild(frag);
  if (list.length > 400) {
    const more = document.createElement("div");
    more.className = "empty";
    more.textContent = `还有 ${list.length - 400} 条，用搜索缩小范围`;
    box.appendChild(more);
  }
}

function toggleTask(id, on) {
  if (on) S.done.add(id); else S.done.delete(id);
  localStorage.setItem(STORE_KEY, JSON.stringify([...S.done]));
  updateProgress();
  drawTaskPins();
  renderTaskList();
  if (S.view === "tasks") renderTasksView();
  if (!document.getElementById("detail").classList.contains("hidden")) openDetail(id);
}

/* 游戏日志批量回填：写一次 localStorage、只重绘一次；返回真正新勾上的 id */
function markDoneBatch(ids) {
  const fresh = ids.filter((id) => S.taskById.has(id) && !S.done.has(id));
  if (!fresh.length) return [];
  fresh.forEach((id) => S.done.add(id));
  localStorage.setItem(STORE_KEY, JSON.stringify([...S.done]));
  updateProgress();
  drawTaskPins();
  renderTaskList();
  renderLiveCard();
  if (S.view === "tasks") renderTasksView();
  return fresh;
}

/* 撤销自动勾选：把自动加的 id 拿掉（不动手动勾的） */
function unmarkDoneBatch(ids) {
  const drop = ids.filter((id) => S.done.has(id));
  if (!drop.length) return 0;
  drop.forEach((id) => S.done.delete(id));
  localStorage.setItem(STORE_KEY, JSON.stringify([...S.done]));
  updateProgress();
  drawTaskPins();
  renderTaskList();
  return drop.length;
}

function updateProgress() {
  const fill = document.getElementById("pg-fill");
  const txt = document.getElementById("pg-text");
  if (S.view === "hideout" && S.hideout.length) {
    const s = hzStats();
    if (fill) fill.style.width = (s.total ? (s.built / s.total) * 100 : 0).toFixed(1) + "%";
    if (txt) txt.textContent = `藏身处 ${s.built}/${s.total} 级`;
    return;
  }
  const total = S.tasks.length;
  const done = S.tasks.filter((t) => S.done.has(t.id)).length;
  const kTotal = S.tasks.filter((t) => t.k).length;
  const kDone = S.tasks.filter((t) => t.k && S.done.has(t.id)).length;
  if (fill) fill.style.width = (total ? (done / total) * 100 : 0).toFixed(1) + "%";
  if (txt) txt.textContent = `${done}/${total} · Kappa ${kDone}/${kTotal}`;
}

/* ---------------- 任务详情（地图浮层 + 任务页共用） ---------------- */
function taskDetailHtml(id) {
  const t = S.taskById.get(id);
  if (!t) return "";
  const cur = S.current ? S.current.norm : null;
  const here = cur ? taskPts(t, cur).length : 0;
  const ms = taskMaps(t);
  const anyMap = ms.length >= ANY_MAP_MIN;
  const maps = ms.map((m) => { const x = S.maps.find((y) => y.norm === m); return x ? x.name : m; });
  const objs = (t.obj || []).filter((o) => o.d);
  const reqs = (t.req || []).map((r) => S.taskById.get(r)).filter(Boolean);
  // 反过来查：谁把这个任务当前置（「解锁接下来的任务」）
  const nexts = (taskChildren().get(t.id) || []).map((x) => S.taskById.get(x)).filter(Boolean);
  const rw = t.rw || {};
  const isDone = S.done.has(t.id);
  const money = (n) => (n >= 10000 ? Math.round(n / 1000) + "k" : String(n));

  const rwRows = (rw.items || []).map((it) => `
    <div class="rw-item">
      ${it.i ? `<img src="./${esc(it.i)}" alt="">` : ""}
      <span>${esc(it.n)}</span><span class="c">×${money(it.c)}</span>
    </div>`).join("");

  return `
    <button class="close" data-act="close">×</button>
    <h3>${esc(t.n)}${t.k ? ' <span class="kbadge">KAPPA</span>' : ""}</h3>
    <div class="meta">
      ${esc(S.traders[t.tr] || "?")} · 需求等级 ${t.lv}${t.lk ? " · 需 Lightkeeper" : ""}<br>
      ${anyMap ? "地图：任意地图（不限定）" : maps.length ? "地图：" + maps.map(esc).join("、") : "无地图归属"}${
        taskPts(t).length ? ` · ${here ? `本图 ${here} / 共 ${taskPts(t).length}` : "共 " + taskPts(t).length} 个点位` : ""}
    </div>
    ${t.d ? `<div class="desc">${esc(t.d)}</div>` : ""}
    ${objs.length ? `<div class="sec">这个任务要做什么</div>${objs.map((o) =>
        `<div class="obj${o.opt ? " opt" : ""}">· ${esc(o.d)}${o.c ? ` <span style="color:var(--gold)">×${o.c}</span>` : ""}${o.opt ? "（可选）" : ""}</div>`).join("")}` : ""}
    <div class="sec">奖励</div>
    ${t.exp ? `<div class="rw-line">经验 <b>+${t.exp.toLocaleString()}</b></div>` : ""}
    ${rwRows}
    ${(rw.standing || []).map((x) => `<div class="rw-line">${esc(x.n)} 声望 <b>${x.v > 0 ? "+" : ""}${x.v}</b></div>`).join("")}
    ${(rw.skills || []).map((x) => `<div class="rw-line">${esc(x.n)} <b>+${x.l}</b> 级</div>`).join("")}
    ${rw.unlock ? `<div class="rw-line">额外解锁 <b>${rw.unlock}</b> 项（商人/交易/制造/成就）</div>` : ""}
    ${(!t.exp && !rwRows && !(rw.standing || []).length && !(rw.skills || []).length && !rw.unlock)
      ? '<div class="rw-line" style="opacity:.6">该任务无额外奖励</div>' : ""}
    ${t.keys && t.keys.length ? `<div class="sec">需要钥匙</div>${t.keys.map((k) =>
        `<div class="rw-line">${k.map ? esc(k.map) + "：" : ""}${(k.keys || []).map(esc).join("、")}</div>`).join("")}` : ""}
    ${(function () {
      const u = t.unl || {};
      const lines = [];
      if (u.lv) lines.push(`玩家等级 ≥ <b>${u.lv}</b>`);
      (u.trader || []).forEach((x) => lines.push(`${esc(x.n)} 忠诚度 ≥ ${x.ll}`));
      (u.standing || []).forEach((x) => lines.push(`${esc(x.n)} 声望 ${esc(x.m)} ${x.v}`));
      return lines.length
        ? `<div class="sec">解锁条件</div>${lines.map((l) => `<div class="rw-line">${l}</div>`).join("")}
           <div class="rw-line src">条件取自 tarkov.dev + SPT 数据，个别可能滞后于当前版本</div>`
        : "";
    })()}
    ${reqs.length
      ? `<div class="sec">前置任务 · ${reqs.length} 个</div><ul class="req-list">${reqs.map((r) =>
          `<li data-req="${r.id}" class="${S.done.has(r.id) ? "ok" : S.active.has(r.id) ? "on" : ""}">${esc(r.n)}</li>`).join("")}</ul>`
      : '<div class="sec">前置任务</div><div class="rw-line" style="opacity:.6">无（可直接接取）</div>'}
    ${nexts.length
      ? `<div class="sec">解锁后续任务 · ${nexts.length} 个</div><ul class="req-list">${nexts.map((r) =>
          `<li data-req="${r.id}" class="${S.done.has(r.id) ? "ok" : S.active.has(r.id) ? "on" : ""}">${esc(r.n)}</li>`).join("")}</ul>`
      : ""}
    <div class="acts">
      <button class="${isDone ? "done" : ""}" data-act="toggle" data-id="${t.id}">${isDone ? "标记未完成" : "标记已完成"}</button>
      <button class="pri" data-act="focus" data-id="${t.id}">定位点位</button>
    </div>`;
}

// 绑定详情里的按钮（地图浮层与任务页详情共用）
function bindDetailActions(box, id) {
  box.querySelectorAll("[data-act]").forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      const act = b.dataset.act;
      if (act === "close") {
        box.classList.add("hidden");
        return;
      }
      if (act === "toggle") {
        toggleTask(id, !S.done.has(id));
        box.innerHTML = taskDetailHtml(id);
        bindDetailActions(box, id);
        return;
      }
      if (act === "focus") {
        setView("map");
        setTimeout(async () => {
          try { await focusTask(id); } finally { openDetail(id); }
        }, 100);
      }
    };
  });
  box.querySelectorAll("[data-req]").forEach((li) => {
    li.onclick = () => {
      const rid = li.dataset.req;
      if (box.id === "tv-detail") showTaskDetail(rid);
      else openDetail(rid);
    };
  });
}

// 任务页右侧详情
function showTaskDetail(id) {
  const box = document.getElementById("tv-detail");
  if (!box) return;
  box.innerHTML = taskDetailHtml(id);
  box.classList.remove("hidden");
  bindDetailActions(box, id);
  const card = document.querySelector(`.tv-card[data-id="${id}"]`);
  document.querySelectorAll(".tv-card.sel").forEach((c) => c.classList.remove("sel"));
  if (card) card.classList.add("sel");
}

/* ---------------- 任务详情 / 定位 ---------------- */
function openDetail(id) {
  const t = S.taskById.get(id);
  if (!t) return;
  const box = document.getElementById("detail");
  box.innerHTML = taskDetailHtml(id);
  box.classList.remove("hidden");
  bindDetailActions(box, id);
}

function closeDetail() { document.getElementById("detail").classList.add("hidden"); }

async function focusTask(id) {
  const t = S.taskById.get(id);
  if (!t || !S.map) return;
  let zs = taskPts(t, S.current.norm);
  if (!zs.length) {
    const first = taskPts(t)[0];
    const target = first && S.maps.find((m) => m.norm === first.map);
    if (target) { await openMap(target); zs = taskPts(t, S.current.norm); }
  }
  if (!zs.length) { tip("该任务无坐标点位"); return; }
  S.hlLayer.clearLayers();
  const pts = zs.map((z) => ll(z.x, z.z));
  pts.forEach((p) => L.circleMarker(p, {
    radius: 15, color: "#fff", weight: 2, opacity: .85, fillOpacity: .1, interactive: false,
  }).addTo(S.hlLayer));
  if (pts.length === 1) S.map.setView(pts[0], Math.max(3, S.map.getZoom()));
  else S.map.fitBounds(L.latLngBounds(pts).pad(0.4));
}

/* ---------------- 图例 ---------------- */
function renderLegend() {
  const el = document.getElementById("legend");
  if (!el) return;
  el.innerHTML = [["#c8aa64", "Kappa 任务"], ["#4ec9e0", "任务点位"], ["#5a636c", "已完成"]]
    .map(([c, t]) => `<span><i style="background:${c}"></i>${t}</span>`).join("");
}

/* ---------------- 绑定 ---------------- */
function bindUI() {
  document.getElementById("q").oninput = (e) => { S.filter.q = e.target.value; renderTaskList(); };
  document.getElementById("trader").onchange = (e) => {
    S.filter.trader = e.target.value;
    renderTaskList();
    renderTraderBar();
    if (S.view === "tasks") renderTasksView();
  };
  document.querySelectorAll(".chip[data-f]").forEach((b) => {
    b.onclick = () => {
      const k = b.dataset.f;
      S.filter[k] = !S.filter[k];
      if (k === "kappa" && S.filter.kappa && S.filter.onlyMap) S.filter.onlyMap = false;
      syncFilterChips();
      renderTaskList();
      if (S.view === "tasks") renderTasksView();
    };
  });

  // 任务页的筛选控件
  const tvq = document.getElementById("tv-q");
  if (tvq) tvq.oninput = (e) => {
    S.filter.q = e.target.value;
    renderTasksView();
    const q2 = document.getElementById("q");
    if (q2) q2.value = e.target.value;
    renderTaskList();
  };
  const tvt = document.getElementById("tv-trader");
  if (tvt) tvt.onchange = (e) => {
    S.filter.trader = e.target.value;
    const t2 = document.getElementById("trader");
    if (t2) t2.value = e.target.value;
    renderTasksView();
    renderTaskList();
  };
  [["tv-kappa", "kappa"], ["tv-hidedone", "hideDone"]].forEach(([id, k]) => {
    const b = document.getElementById(id);
    if (!b) return;
    b.onclick = () => {
      S.filter[k] = !S.filter[k];
      syncFilterChips();
      renderTasksView();
      renderTaskList();
    };
  });
  // 任务页的「仅当前图」是独立开关：默认关（看全部任务）
  const tvOnly = document.getElementById("tv-onlymap");
  if (tvOnly) {
    tvOnly.classList.toggle("on", S.tvOnlyMap);
    tvOnly.textContent = "仅当前图";
    tvOnly.onclick = () => {
      S.tvOnlyMap = !S.tvOnlyMap;
      tvOnly.classList.toggle("on", S.tvOnlyMap);
      renderTasksView();
    };
  }
  // 任务树 / 列表切换
  const tvTree = document.getElementById("tv-tree");
  if (tvTree) {
    const sync = () => {
      tvTree.classList.toggle("on", S.tvTree);
      tvTree.textContent = S.tvTree ? "列表视图" : "任务树";
    };
    sync();
    tvTree.onclick = () => {
      S.tvTree = !S.tvTree;
      localStorage.setItem("atlas_tv_tree", S.tvTree ? "1" : "0");
      sync();
      renderTasksView();
    };
  }
  // 视觉增强（对应妙妙工具箱的「小蝴蝶」Gamma）：伽马/亮度/对比度 + 预设方案 + 热键
  const gBtn = document.getElementById("btn-gamma");
  const gPop = document.getElementById("gamma-pop");
  if (gBtn && gPop) {
    const PRESETS = [
      { n: "默认模式", gamma: 1.0, brightness: 0, contrast: 0, mask: 0, key: "F2" },
      { n: "白天晴天", gamma: 1.3, brightness: 6, contrast: 4, mask: 37, key: "F3" },
      { n: "白天阴天", gamma: 1.55, brightness: 55, contrast: 21, mask: 0, key: "F4" },
      { n: "夜晚", gamma: 2.4, brightness: 55, contrast: 22, mask: 66, key: "F5" },
      { n: "极致夜晚", gamma: 2.9, brightness: 100, contrast: 37, mask: 93, key: "F6" },
    ];
    const CKEY = "atlas_gamma_custom_v1";
    const custom = JSON.parse(localStorage.getItem(CKEY) || "[]");
    const list = PRESETS.concat(custom);
    const rGamma = document.getElementById("g-gamma");
    const rBri = document.getElementById("g-bri");
    const rCon = document.getElementById("g-con");
    const vGamma = document.getElementById("v-gamma");
    const vBri = document.getElementById("v-bri");
    const vCon = document.getElementById("v-con");
    const lbl = document.getElementById("gamma-val");
    const box = document.getElementById("g-presets");
    let curName = "默认模式";

    const syncSliders = (p) => {
      rGamma.value = Math.round((p.gamma || 1) * 100);
      rBri.value = p.brightness || 0;
      rCon.value = p.contrast || 0;
      vGamma.textContent = (rGamma.value / 100).toFixed(2);
      vBri.textContent = rBri.value;
      vCon.textContent = rCon.value;
      lbl.textContent = curName;
    };
    const readSliders = () => ({
      gamma: +rGamma.value / 100,
      brightness: +rBri.value,
      contrast: +rCon.value,
      n: curName,
    });
    const apply = async (p, name) => {
      if (name) { curName = name; if (lbl) lbl.textContent = name; }
      if (!window.atlas || !window.atlas.setGamma) { tip("网页版调不了 gamma，请用桌面版", 4000); return; }
      const r = await window.atlas.setGamma(p);
      if (!r || !r.ok) tip("这台显示器不支持调 gamma（HDR 模式也不行）", 5000);
    };
    const renderList = () => {
      box.innerHTML = list.map((p) =>
        `<button class="g-pre${p.n === curName ? " on" : ""}" data-n="${esc(p.n)}">
          ${esc(p.n)}<i>${p.key || ""}</i></button>`).join("");
      box.querySelectorAll(".g-pre").forEach((b) => {
        b.onclick = () => {
          const p = list.find((x) => x.n === b.dataset.n);
          if (!p) return;
          syncSliders(p);
          apply(p, p.n);
          renderList();
        };
      });
    };
    syncSliders(list[0]);
    renderList();
    gBtn.onclick = (e) => { e.stopPropagation(); gPop.classList.toggle("hidden"); };
    const gClose = document.getElementById("gamma-close");
    if (gClose) gClose.onclick = () => gPop.classList.add("hidden");
    [rGamma, rBri, rCon].forEach((r) => {
      r.oninput = () => {
        vGamma.textContent = (rGamma.value / 100).toFixed(2);
        vBri.textContent = rBri.value;
        vCon.textContent = rCon.value;
        curName = "自定义";
        lbl.textContent = curName;
      };
      r.onchange = () => apply(readSliders(), null);
    });
    const gReset = document.getElementById("gamma-reset");
    if (gReset) gReset.onclick = () => { syncSliders(PRESETS[0]); apply(PRESETS[0], "默认模式"); renderList(); };
    const gSave = document.getElementById("gamma-save");
    if (gSave) gSave.onclick = () => {
      const name = prompt("方案名称", "我的方案");
      if (!name) return;
      const p = readSliders(); p.n = name; p.key = "";
      const arr = JSON.parse(localStorage.getItem(CKEY) || "[]").filter((x) => x.n !== name);
      arr.push(p);
      localStorage.setItem(CKEY, JSON.stringify(arr));
      list.length = 0; PRESETS.forEach((x) => list.push(x));
      arr.forEach((x) => list.push(x));
      curName = name;
      renderList(); lbl.textContent = name;
      tip("已保存方案：" + name);
    };
    // 把带热键的方案交给主进程全局注册（游戏内也能切）
    if (window.atlas && window.atlas.setGammaHotkeys) {
      window.atlas.setGammaHotkeys(list.filter((p) => p.key).map((p) => ({
        key: p.key.toLowerCase(), gamma: p.gamma, brightness: p.brightness, contrast: p.contrast, n: p.n,
      }))).then((r) => { if (r && r.ok !== r.total) tip("部分热键被占用（" + r.ok + "/" + r.total + "）", 4000); });
      if (window.atlas.onGammaApplied) {
        window.atlas.onGammaApplied((p) => { curName = p.n || "自定义"; syncSliders(p); renderList(); });
      }
    }
  }

  // 顶部条 / 弹层 / 抽屉
  const btnMaps = document.getElementById("btn-maps");
  if (btnMaps) btnMaps.onclick = () => toggleMapPop();
  const btnTasks = document.getElementById("btn-tasks");
  if (btnTasks) btnTasks.onclick = () => {
    const d = document.getElementById("drawer");
    if (d && d.classList.contains("open")) closeDrawer(); else openDrawer("tasks");
  };
  const dclose = document.getElementById("drawer-close");
  if (dclose) dclose.onclick = closeDrawer;
  const scrim = document.getElementById("scrim");
  if (scrim) scrim.onclick = closeDrawer;
  document.querySelectorAll(".drawer-tabs button").forEach((b) => {
    b.onclick = () => setDrawerTab(b.dataset.tab);
  });
  const liveAll = document.getElementById("live-all");
  if (liveAll) liveAll.onclick = () => openDrawer("tasks");
  document.addEventListener("keydown", (e) => {
    const tag = (e.target && e.target.tagName) || "";
    if (/INPUT|SELECT|TEXTAREA/.test(tag)) return;      // 输入框里不抢键
    if (e.key === "Escape") { closeDrawer(); toggleMapPop(false); return; }
    if (e.key === "m" || e.key === "M") {
      const d = document.getElementById("drawer");
      if (d && d.classList.contains("open")) closeDrawer(); else openDrawer();
    }
    if (e.key === "f" || e.key === "F") {
      if (S.current && S.current.bounds) S.map.fitBounds(toBounds(S.current.bounds));
    }
  });

  // 恢复上次的抽屉状态与页签
  try {
    const st = JSON.parse(localStorage.getItem(DRAWER_KEY) || "{}");
    if (st.tab) setDrawerTab(st.tab);
    if (st.on) openDrawer();
  } catch {}

  document.querySelectorAll(".viewtabs button").forEach((b) => {
    b.onclick = () => setView(b.dataset.view);
  });
  const hzSort = document.getElementById("hz-sort");
  if (hzSort) hzSort.onclick = () => {
    S.hzSort = S.hzSort === "ready" ? "name" : "ready";
    hzSort.classList.toggle("on", S.hzSort === "ready");
    hzSort.textContent = S.hzSort === "ready" ? "可升级优先" : "按名称";
    renderHideout();
  };
  const hzReset = document.getElementById("hz-reset");
  if (hzReset) hzReset.onclick = () => {
    if (!confirm("清空藏身处建造进度？只清本地记录，不影响游戏。")) return;
    S.hz = {};
    hzSave();
    renderHideout();
    updateProgress();
  };

  // 左侧两个浮卡的折叠（状态记住）
  const FOLD_KEY = "atlas_fold_v1";
  const folds = (() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) || "{}"); } catch { return {}; } })();
  const applyFold = (card, on) => {
    card.classList.toggle("folded", on);
    const b = card.querySelector(".fold");
    if (b) b.textContent = on ? "+" : "−";
  };
  [["live", "live-card", "live-fold"], ["layer", "layer-card", "layer-fold"]].forEach(([key, cardId, btnId]) => {
    const card = document.getElementById(cardId);
    const btn = document.getElementById(btnId);
    if (!card || !btn) return;
    applyFold(card, !!folds[key]);
    btn.onclick = (e) => {
      e.stopPropagation();
      const on = !card.classList.contains("folded");
      applyFold(card, on);
      folds[key] = on ? 1 : 0;
      try { localStorage.setItem(FOLD_KEY, JSON.stringify(folds)); } catch {}
    };
  });

  const pinScopeBtn = document.getElementById("pin-scope");
  if (pinScopeBtn) {
    pinScopeBtn.onclick = () => {
      S.pinScope = S.pinScope === "active" ? "all" : "active";
      localStorage.setItem(PIN_SCOPE_KEY, S.pinScope);
      updatePinScopeUI();
      drawTaskPins();
    };
  }
  document.getElementById("btn-fit").onclick = () => {
    if (S.current && S.current.bounds) S.map.fitBounds(toBounds(S.current.bounds));
  };
}

window.openMapByName = (name) => {
  const m = S.maps.find((x) => x.norm === name || x.key === name);
  if (m) return openMap(m);
};
window.ATLAS = S;
window.openMap = openMap;
window.openDetail = openDetail;
window.closeDetail = closeDetail;
window.focusTask = focusTask;
window.toggleTask = toggleTask;
window.atlasMarkDone = markDoneBatch;
window.atlasSetActive = (ids) => {
  S.active = new Set(ids || []);
  localStorage.setItem(ACTIVE_KEY, JSON.stringify([...S.active].slice(-2000)));
  drawTaskPins();
  renderLiveCard();
};
window.atlasUnmarkDone = unmarkDoneBatch;

// 转生 / 想重来时用：清空本地任务完成与进行中记录（不动藏身处进度）
window.atlasResetTasks = () => {
  S.done = new Set();
  S.active = new Set();
  localStorage.setItem(STORE_KEY, "[]");
  localStorage.setItem(ACTIVE_KEY, "[]");
  updateProgress();
  drawTaskPins();
  renderTaskList();
  renderLiveCard();
  if (S.view === "tasks") renderTasksView();
  window.dispatchEvent(new Event("atlas-tasks-reset"));
  return true;
};
window.atlasTip = tip;
window.openDrawer = openDrawer;
window.setView = setView;
window.renderHideout = renderHideout;
window.renderTasksView = renderTasksView;
window.showTaskDetail = showTaskDetail;
window.closeDrawer = closeDrawer;
window.setDrawerTab = setDrawerTab;

boot().catch((e) => { console.error(e); tip("载入失败：" + e.message, 8000); });
