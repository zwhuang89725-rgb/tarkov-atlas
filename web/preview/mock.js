/* UI 预览共用：真实地图数据 + Leaflet 渲染（与 app.js 同一套坐标数学）
 * 只用于出效果图，不参与正式构建。
 */
(function () {
  const ICON = (f, s = 22) => L.icon({
    iconUrl: "../icons/" + f, iconSize: [s, s], iconAnchor: [s / 2, s / 2], className: "mk",
  });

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

  async function init(elId, opts) {
    opts = opts || {};
    const maps = await fetch("../data/maps.json").then((r) => r.json());
    const cfg = maps.find((m) => m.norm === (opts.map || "customs")) || maps[0];
    const markers = await fetch("../data/markers/" + cfg.norm + ".json").then((r) => r.json()).catch(() => null);
    const tasks = await fetch("../data/tasks.json").then((r) => r.json());

    const bounds = toBounds(cfg.bounds);
    const map = L.map(elId, {
      crs: makeCRS(cfg), minZoom: cfg.minZoom || 1, maxZoom: 7,
      zoomSnap: 0.25, zoomDelta: 0.5, attributionControl: false,
      zoomControl: false, preferCanvas: true,
    });
    map.fitBounds(bounds);
    map.setMaxBounds(bounds.pad(0.15));

    // 底图（与正式版一致：直接把 SVG 元素交给 Leaflet 当矢量层）
    if (cfg.svg) {
      try {
        const txt = await fetch("../maps/" + cfg.svg).then((r) => r.text());
        const doc = new DOMParser().parseFromString(txt, "image/svg+xml");
        const svg = doc.documentElement;
        svg.removeAttribute("width"); svg.removeAttribute("height");
        svg.style.width = "100%"; svg.style.height = "100%";
        const base = cfg.svgLayer || "Ground_Level";
        [...svg.querySelectorAll("g[id]")].forEach((g) => {
          if (g.id !== base && /Level|Floor|Underground/.test(g.id)) g.style.display = "none";
        });
        L.svgOverlay(svg, bounds, { interactive: false }).addTo(map);
      } catch (e) { console.warn("svg fail", e); }
    }

    // 撤离点
    if (markers) {
      markers.extracts.forEach((e) => {
        const f = e.f === "pmc" ? "extract_pmc.png" : e.f === "scav" ? "extract_scav.png" : "extract_shared.png";
        L.marker(ll(e.x, e.z), { icon: ICON(f, 22), interactive: false }).addTo(map);
      });
    }

    // 进行中任务点位（真实任务）
    const activeNames = opts.activeTasks || ["化学品 - 4", "出于好奇", "大客户", "愿者上钩"];
    const active = [];
    activeNames.forEach((name) => {
      const t = tasks.find((x) => x.n === name);
      if (!t) return;
      const z = t.z.find((zz) => zz.map === cfg.norm);
      if (!z) return;
      active.push(t);
      L.marker(ll(z.x, z.z), {
        icon: L.divIcon({
          className: "task-pin",
          html: `<div class="tp"></div>`,
          iconSize: [20, 20], iconAnchor: [10, 10],
        }),
        interactive: false,
      }).addTo(map);
    });

    // 玩家位置（真实截图坐标）
    L.marker(ll(-193.99, 185.84), {
      icon: L.divIcon({
        className: "player",
        html: `<div class="pm"><img src="../icons/player-position.png" style="transform:rotate(200deg)"></div>`,
        iconSize: [34, 34], iconAnchor: [17, 17],
      }),
      interactive: false,
    }).addTo(map);

    return { map, cfg, markers, tasks, active, maps };
  }

  window.MOCK = { init, ICON };
})();
