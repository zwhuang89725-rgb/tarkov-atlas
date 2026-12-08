/* ---------------- BTR 追踪 ----------------
 * BTR 每局沿固定路线巡航、每站停固定时长，到站时刻用「战局剩余秒数」记（和游戏倒计时同向递减），
 * 所以只要知道倒计时，就能按时刻表插值出它此刻在哪一段路上。
 * 不读内存、不注入、不需要玩家上报；代价是「这局走哪条路线」只能靠人眼看着车确认。
 */
const BTR_COLORS = ["#5b8def", "#3fbf6f", "#e0a33a", "#a06ee8", "#37b6c9"];
const BTR_GROUP_ZH = { western: "西侧", eastern: "东侧", northern: "北侧",
  cinema: "电影院", crane: "倒塌吊车", expo: "展览馆" };
const btrS = { data: null, sel: "all", base: 0, startedAt: 0, running: false, timer: 0, renderer: null };
let btrGroup = null, btrCar = null;

const btrEl = (id) => document.getElementById(id);

function btrFmt(v) {
  v = Math.max(0, Math.round(v));
  return String(Math.floor(v / 60)).padStart(2, "0") + ":" + String(v % 60).padStart(2, "0");
}
function btrRoutes() { return (btrS.data && btrS.data.routes) || []; }
function btrStopsOf() { return (btrS.data && btrS.data.stops) || []; }

function btrInputVal() {
  const m = parseInt(btrEl("btr-min") && btrEl("btr-min").value, 10) || 0;
  const s = parseInt(btrEl("btr-sec") && btrEl("btr-sec").value, 10) || 0;
  const cap = (btrS.data && btrS.data.raidDuration) || 3600;
  return Math.min(cap, Math.max(0, m * 60 + s));
}
function btrSetInput(v) {
  const cap = (btrS.data && btrS.data.raidDuration) || 3600;
  v = Math.max(0, Math.min(cap, Math.round(v)));
  const mi = btrEl("btr-min"), se = btrEl("btr-sec");
  if (mi) mi.value = Math.floor(v / 60);
  if (se) se.value = String(v % 60).padStart(2, "0");
  btrClock(v);
}
function btrClock(v) {
  const el = btrEl("btr-clock");
  if (el) el.textContent = btrFmt(v);
}
function btrRemain() {
  if (!btrS.running) return btrInputVal();
  return Math.max(0, btrS.base - (performance.now() - btrS.startedAt) / 1000);
}

/* 剩余 t 秒时车处在什么状态：
 *   wait  —— 还没出库（t 比 spawnTime 大）
 *   stop  —— 停在某站（arrive ≥ t ≥ depart）
 *   move  —— 两站之间（depart[k] > t > arrive[k+1]）
 *   after —— 本轮路线跑完
 * 注意所有时刻都是「剩余秒数」，所以 arrive 一定大于 depart。 */
function btrStateAt(route, t) {
  const st = (route && route.stops) || [];
  if (!st.length) return null;
  if (t > route.spawnTime) return { phase: "wait" };
  // 出库后开往首站：spawnTime 与首站 arrive 之间没有任何 schedule 区间，必须单独处理，
  // 否则会掉到最后那个 after 分支，显示「本轮路线已跑完」（实测 30:00 就会踩到）
  if (t > st[0].arrive) return { phase: "spawn", at: 0 };
  for (let k = 0; k < st.length; k++) {
    const s = st[k];
    if (t <= s.arrive && t >= s.depart) {
      return { phase: "stop", at: k, wait: t - s.depart };
    }
  }
  for (let k = 0; k < st.length - 1; k++) {
    const a = st[k], b = st[k + 1];
    if (t < a.depart && t > b.arrive) {
      const p = (a.depart - t) / Math.max(0.001, a.depart - b.arrive);
      return { phase: "move", at: k, from: a, to: b, p: Math.min(1, Math.max(0, p)) };
    }
  }
  return { phase: "after", at: st.length - 1 };
}

function btrPosOn(route, state) {
  if (!state) return null;
  const stops = btrStopsOf();
  const at = (i) => stops[i] || null;
  if (state.phase === "stop" || state.phase === "after" || state.phase === "spawn") {
    const s = at(route.stops[state.at].i);
    return s ? { x: s.x, z: s.z } : null;
  }
  if (state.phase === "move") {
    const A = at(state.from.i), B = at(state.to.i);
    if (!A || !B) return null;
    return { x: A.x + (B.x - A.x) * state.p, z: A.z + (B.z - A.z) * state.p };
  }
  return null;
}

function btrDrawRoutes() {
  if (!S.map || !btrS.data) return;
  const stops = btrStopsOf();
  // 地图用了 preferCanvas：多边形/圆点会画进 canvas 渲染器，默认 pane 的层级低于底图 SVG，
  // 直接加会「图层里有、屏幕上看不见」。给 BTR 单开一个 pane 并抬高 z-index。
  if (!S.map.getPane("btrPane")) {
    const p = S.map.createPane("btrPane");
    p.style.zIndex = "460";
  }
  const PANE = "btrPane";
  // preferCanvas 是 map 级默认值，只给图层指定 pane 不够（canvas 渲染器仍挂在 overlayPane 上，
  // 会被底图 SVG 盖住）。显式给 BTR 一个挂在高 z-index pane 上的 SVG 渲染器才真的可见。
  if (!btrS.renderer) btrS.renderer = L.svg({ pane: PANE });
  const R = btrS.renderer;
  if (!btrGroup) btrGroup = L.layerGroup();
  btrGroup.clearLayers();
  if (!S.map.hasLayer(btrGroup)) btrGroup.addTo(S.map);
  btrCar = null;

  btrRoutes().forEach((r, ri) => {
    const pts = (r.stops || [])
      .map((s) => { const t = stops[s.i]; return t ? ll(t.x, t.z) : null; })
      .filter(Boolean);
    if (pts.length < 2) return;
    const on = btrS.sel === "all" || btrS.sel === r.id;
    // 深色内衬 + 彩线：底图是浅色地形，单根彩线容易和道路混在一起
    L.polyline(pts, {
      pane: PANE, renderer: R, color: "#0b1015",
      weight: on ? 9 : 5, opacity: on ? 0.5 : 0.12,
      lineJoin: "round", interactive: false,
    }).addTo(btrGroup);
    L.polyline(pts, {
      pane: PANE,
      renderer: R,
      color: BTR_COLORS[ri % BTR_COLORS.length],
      weight: on ? 4.5 : 2,
      opacity: on ? 0.95 : 0.25,
      dashArray: on ? null : "3 7",
      lineJoin: "round",
      interactive: false,
    }).addTo(btrGroup);
  });

  stops.forEach((s) => {
    L.circleMarker(ll(s.x, s.z), {
      pane: PANE,
      renderer: R,
      radius: 6.5, color: "#0a0c0e", weight: 2.5, fillColor: "#e9c46a", fillOpacity: 1,
      interactive: true,
    }).bindTooltip(esc(s.n), { direction: "top", offset: [0, -4] }).addTo(btrGroup);
  });
}

function btrUpdateCar(t) {
  if (!S.map) return;
  const r = btrS.sel === "all" ? null : btrRoutes().find((x) => x.id === btrS.sel);
  if (!r) {
    if (btrCar) { btrCar.remove(); btrCar = null; }
    return;
  }
  const state = btrStateAt(r, t);
  const pos = btrPosOn(r, state);
  if (!pos) {
    if (btrCar) { btrCar.remove(); btrCar = null; }
    return;
  }
  const icon = L.divIcon({
    className: "", iconSize: [30, 30], iconAnchor: [15, 15],
    html: '<div class="btr-car"><i>车</i></div>',
  });
  if (!btrCar || !S.map.hasLayer(btrCar)) {
    if (btrCar) btrCar.remove();
    btrCar = L.marker(ll(pos.x, pos.z), { icon, keyboard: false, zIndexOffset: 1200 }).addTo(S.map);
  } else {
    btrCar.setLatLng(ll(pos.x, pos.z));
  }
}

function btrUpdateText(t) {
  const el = btrEl("btr-next");
  if (!el || !btrS.data) return;
  const r = btrS.sel === "all" ? null : btrRoutes().find((x) => x.id === btrS.sel);
  if (!r) {
    el.innerHTML = '<span class="btr-warn">不知道这局走哪条：先在地图上看车在哪，再选对应路线</span>';
    return;
  }
  const state = btrStateAt(r, t);
  if (!state) { el.textContent = ""; return; }
  const stops = btrStopsOf();
  if (state.phase === "wait") {
    el.innerHTML = `车还没出库，<b>${btrFmt(t - r.spawnTime)}</b> 后出现`;
  } else if (state.phase === "spawn") {
    const s = stops[r.stops[0].i];
    el.innerHTML = `正驶向 <b>${esc(s.n)}</b>，<span class="btr-eta">${btrFmt(t - r.stops[0].arrive)}</span> 后到达`;
  } else if (state.phase === "stop") {
    const s = stops[r.stops[state.at].i];
    el.innerHTML = `停在 <b>${esc(s.n)}</b>，<span class="btr-eta">${btrFmt(state.wait)}</span> 后出发`;
  } else if (state.phase === "move") {
    const n = stops[state.to.i];
    el.innerHTML = `开往 <b>${esc(n.n)}</b>，<span class="btr-eta">${btrFmt(t - state.to.arrive)}</span> 后到达`;
  } else {
    el.innerHTML = '<span class="btr-warn">本轮路线已跑完</span>';
  }
}

function btrTick() {
  const t = btrRemain();
  btrClock(t);
  btrUpdateCar(t);
  btrUpdateText(t);
  if (btrS.running && t <= 0) btrPause();
}

function btrStart() {
  if (!btrS.data) return;
  const v = btrInputVal();
  if (v <= 0) { btrSetInput(btrS.data.raidDuration); }
  btrS.base = btrInputVal() || btrS.data.raidDuration;
  btrS.startedAt = performance.now();
  btrS.running = true;
  const btn = btrEl("btr-toggle");
  if (btn) btn.textContent = "暂停";
  btrDrawRoutes();
  clearInterval(btrS.timer);
  btrS.timer = setInterval(btrTick, 250);
  btrTick();
}

function btrPause() {
  if (btrS.running) btrSetInput(btrRemain());   // 暂停时把当前剩余写回输入框，下次从这里继续
  btrS.running = false;
  clearInterval(btrS.timer);
  btrS.timer = 0;
  const btn = btrEl("btr-toggle");
  if (btn) btn.textContent = "开始";
}

// 切图后调用：有 BTR 数据的图显示浮层，没有就收干净
function btrAfterMap() {
  const card = btrEl("btr-card");
  if (!card) return;
  const norm = S.current && S.current.norm;
  const d = norm ? (S.btr || {})[norm] : null;

  btrPause();
  btrS.data = d || null;
  btrS.renderer = null;   // 地图实例换了，旧的 SVG 渲染器跟着作废
  card.classList.toggle("hidden", !d);

  if (!d) {
    btrS.sel = "all";
    if (btrGroup) {
      btrGroup.clearLayers();
      if (S.map && S.map.hasLayer(btrGroup)) S.map.removeLayer(btrGroup);
      btrGroup = null;
    }
    if (btrCar) { btrCar.remove(); btrCar = null; }
    return;
  }

  btrS.sel = "all";
  // 追踪模式自带金色站点圆点，把常规「BTR 停靠点」图标层关掉：
  // 红色小图标会把金色圆点整个盖住，两套图标叠着看反而不知道哪个是站
  if (S.layers.btrStops) {
    S.layers.btrStops = false;
    const row = document.querySelector('.layer-row[data-k="btrStops"]');
    if (row) row.classList.add("off");
    drawAll();
  }
  const sel = btrEl("btr-route");
  if (sel) {
    sel.innerHTML = '<option value="all">全部可能路线（不知道走哪条）</option>' +
      btrRoutes().map((r) => {
        const g = r.group ? (BTR_GROUP_ZH[r.group] || r.group) : "";
        return `<option value="${esc(r.id)}">${esc(r.name)}${g ? " · " + esc(g) : ""}</option>`;
      }).join("");
    sel.value = "all";
  }
  btrSetInput(d.raidDuration);
  btrDrawRoutes();
  btrUpdateText(btrInputVal());
}

function btrBindOnce() {
  const toggle = btrEl("btr-toggle");
  if (!toggle || toggle.dataset.bound) return;
  toggle.dataset.bound = "1";
  toggle.onclick = () => (btrS.running ? btrPause() : btrStart());
  const sel = btrEl("btr-route");
  if (sel) sel.onchange = () => {
    btrS.sel = sel.value;
    btrDrawRoutes();
    btrUpdateText(btrRemain());
    if (btrS.running) btrUpdateCar(btrRemain());
  };
  ["btr-min", "btr-sec"].forEach((id) => {
    const el = btrEl(id);
    if (!el) return;
    el.onchange = () => { if (!btrS.running) { btrClock(btrInputVal()); btrUpdateText(btrInputVal()); } };
  });
}
btrBindOnce();
