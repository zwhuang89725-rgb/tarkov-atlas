/* TarkovAtlas · 前端主逻辑
 * 坐标数学与 tarkov.dev 一致（MIT）：
 *   CRS = L.CRS.Simple + L.Transformation(t[0], t[1], t[2]*-1, t[3])
 *   projection 先按 coordinateRotation 绕原点旋转再投影；点位 latLng=(z,x)
 */

const STORE_KEY = "atlas_tarkov_progress_v1";
const WISH_KEY = "atlas_wishlist_v1";              // 愿望单：物品 id 数组（战局内对照用）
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
  // 剧情：勾选状态、当前剧情线、是否隐藏已完成
  slDone: new Set(JSON.parse(localStorage.getItem("atlas_story_done_v1") || "[]")),
  slId: localStorage.getItem("atlas_story_line_v1") || null,
  slHideDone: localStorage.getItem("atlas_story_hidedone_v1") === "1",
  slBranch: (() => { try { return JSON.parse(localStorage.getItem("atlas_story_branch_v1") || "{}") || {}; } catch { return {}; } })(),
  story: null,
  pinScope: localStorage.getItem(PIN_SCOPE_KEY) || "active",
  view: "map",                       // map | hideout
  hideout: [],                       // 藏身处设施（build.py 编译）
  landmarks: {},                     // 中文地名：{ 地图norm: [{n,x,z,r}] }
  hz: JSON.parse(localStorage.getItem(HZ_KEY) || "{}"),   // { stationId: {lv, got:{}} }
  wish: (() => {
    try {
      const raw = JSON.parse(localStorage.getItem(WISH_KEY) || "[]");
      const out = {};
      // 旧数据（数组 / {id:"hz"|"all"}）一律迁移成「整件物品」级；行级条目键是 hz:<设施>:<等级-序号>
      if (Array.isArray(raw)) raw.forEach((id) => { out["item:" + id] = { k: "item", itemId: id }; });
      else Object.keys(raw || {}).forEach((k) => {
        if (k.startsWith("item:") || k.startsWith("hz:")) out[k] = raw[k];
        else out["item:" + k] = { k: "item", itemId: k };
      });
      return out;
    } catch { return {}; }
  })(),
  hzSort: "ready",
  tvOnlyMap: false,        // 任务页默认看全部任务，不跟地图筛选联动
  tvShowDone: false,       // 已完成分组默认收起
  ttFold: new Set(JSON.parse(localStorage.getItem("atlas_tt_fold") || "[]")),   // 折叠的商人组
  ttClosed: new Set(),     // 折叠的任务节点（默认全展开）
  filter: { q: "", trader: "", kappa: false, onlyMap: true, hideDone: false },
  layers: {
    extractPmc: true, extractScav: true, extractShared: true, extractTransit: true, btrStops: true,
    spawnPmc: false, spawnScav: false, spawnBoss: false, spawnCultist: false,
    taskPins: true, storyPins: true, locks: true, hazards: true, landmarks: true,
    // 容器按组分；默认全关，避免一开就几百个图标
    "c_保险箱": false, "c_夹克衫": false, "c_机箱": false, "c_尸体": false, "c_抽屉": false,
    "c_旅行包": false, "c_彩蛋点": false, "c_医疗物资": false, "c_物资箱": false,
    "c_工具箱": false, "c_收银机": false, "c_手雷箱": false, "c_武器箱": false, "c_其他": false,
    switches: false, stationary: false, loose: false, season: false, dolls: true, xmas: false,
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
    { k: "extractPmc", label: "PMC 撤离点", icon: "extract_pmc.png" },
    { k: "extractScav", label: "Scav 撤离点", icon: "extract_scav.png" },
    { k: "extractShared", label: "PMC/Scav 共享撤离点", icon: "extract_shared.png" },
    { k: "extractTransit", label: "马拉松转移点", icon: "extract_transit.png" },
    { k: "btrStops", label: "BTR 停靠点", icon: "btr_stop.png" },
  ]},
  { g: "出生点", items: [
    { k: "spawnScav", label: "Scav", icon: "spawn_scav.png" },
    { k: "spawnPmc", label: "Bot PMC", icon: "spawn_pmc.png" },
    { k: "spawnBoss", label: "Boss", icon: "spawn_boss.png" },
    { k: "spawnCultist", label: "邪教徒", icon: "spawn_cultist-priest.png" },
  ]},
  { g: "任务", items: [
    { k: "taskPins", label: "任务标点", icon: "quest_objective.png" },
    { k: "storyPins", label: "剧情点位", icon: "story_pin.png" },
    { k: "landmarks", label: "中文地名", icon: null },
  ]},
  { g: "战利品容器", items: [
    { k: "c_保险箱", label: "保险箱", icon: "container_safe.png" },
    { k: "c_夹克衫", label: "夹克衫", icon: "container_jacket.png" },
    { k: "c_机箱", label: "机箱", icon: "container_pc-block.png" },
    { k: "c_尸体", label: "Scav尸体", icon: "container_dead-scav.png" },
    { k: "c_抽屉", label: "抽屉", icon: "container_drawer.png" },
    { k: "c_旅行包", label: "旅行包", icon: "container_duffle-bag.png" },
    { k: "c_彩蛋点", label: "彩蛋点", icon: "container_ground-cache.png" },
    { k: "c_医疗物资", label: "医疗物资", icon: "container_medbag.png" },
    { k: "c_物资箱", label: "物资箱", icon: "container_wooden-crate.png" },
    { k: "c_工具箱", label: "工具箱", icon: "container_toolbox.png" },
    { k: "c_收银机", label: "收银机", icon: "container_cash-register.png" },
    { k: "c_手雷箱", label: "手雷箱", icon: "container_grenade-box.png" },
    { k: "c_武器箱", label: "武器箱", icon: "container_weapon-box.png" },
    { k: "c_其他", label: "其他容器", icon: "container_crate.png" },
  ]},
  { g: "特殊刷点", items: [
    { k: "dolls", label: "玩偶刷点", icon: "doll.png" },
    { k: "xmas", label: "圣诞树（活动）", icon: "xmas_tree.png" },
  ]},
  { g: "赛季文件", items: [
    { k: "season", label: "第一赛季文件刷点", icon: "season_file.png" },
  ]},
  { g: "其他", items: [
    { k: "locks", label: "钥匙门", icon: "key.png" },
    { k: "switches", label: "开关", icon: "switch.png" },
    { k: "hazards", label: "危险区域", icon: "hazard.png" },
    { k: "stationary", label: "固定武器", icon: "stationarygun.png" },
    { k: "loose", label: "高价值", icon: "loose_loot.png" },
  ]},
];

// 容器分组 → 图标
const CONTAINER_ICONS = {
  "保险箱": "container_safe.png", "夹克衫": "container_jacket.png", "机箱": "container_pc-block.png",
  "尸体": "container_dead-scav.png", "抽屉": "container_drawer.png", "旅行包": "container_duffle-bag.png",
  "彩蛋点": "container_ground-cache.png", "医疗物资": "container_medbag.png",
  "物资箱": "container_wooden-crate.png", "工具箱": "container_toolbox.png",
  "收银机": "container_cash-register.png", "手雷箱": "container_grenade-box.png",
  "武器箱": "container_weapon-box.png", "其他": "container_crate.png",
};

/* ---------------- 启动 ---------------- */
async function boot() {
  let landmarks;
  const [maps, tasks, traders, hideout, lm, itemUses] = await Promise.all([
    fetch("./data/maps.json").then((r) => r.json()),
    fetch("./data/tasks.json").then((r) => r.json()),
    fetch("./data/traders.json").then((r) => r.json()),
    fetch("./data/hideout.json").then((r) => r.json()).catch(() => []),
    fetch("./data/landmarks.json").then((r) => r.json()).catch(() => ({})),
    fetch("./data/item_uses.json").then((r) => r.json()).catch(() => ({})),
  ]);
  landmarks = lm || {};
  S.maps = maps; S.tasks = tasks; S.traders = traders; S.hideout = hideout || []; S.landmarks = landmarks;
  S.itemUses = itemUses || {};
  tasks.forEach((t) => S.taskById.set(t.id, t));

  renderMapList();
  renderLayerPanel();
  renderTraderFilter();
  updatePinScopeUI();
  bindUI();
  // 窗口尺寸变化 / 图层卡折叠后，展开的任务列表要重新算可用高度
  window.addEventListener("resize", () => { if (liveExpanded()) fitLiveListHeight(); });
  bindWishEvents();
  bindCraftTip();
  renderWishCard();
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

  initUpdate();   // 桌面版才显示更新入口（网页版没有自动更新）
}

function tip(msg, ms = 2400) {
  const el = document.getElementById("tip");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(tip._t);
  tip._t = setTimeout(() => el.classList.add("hidden"), ms);
}

/* ---------------- Alt+点击取坐标 ----------------
 * 点一下就写进系统剪贴板（纯坐标，方便贴到记事本自己整理）。 */
function copyText(txt) {
  if (window.atlas && window.atlas.copyText) {
    return Promise.resolve(window.atlas.copyText(txt)).then((ok) => ok !== false);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(txt).then(() => true).catch(() => false);
  }
  return Promise.resolve(false);
}
function copyGeoAt(x, z) {
  const txt = `${x}, ${z}`;
  console.log("[地名坐标]", `{ "n": "", "x": ${x}, "z": ${z} }`);
  return copyText(txt).then((ok) => {
    tip(ok ? `已复制坐标 ${txt}` : `复制失败，坐标 ${txt}`, 3000);
    return ok;
  });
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
    // 在任务 / 藏身处 / 三狗追踪页面选地图时，必须先把视图切回地图页，
    // 否则 openMap 只是重建了隐藏着的地图，用户看到的还是原来的页面
    b.onclick = () => {
      if (S.view !== "map") setView("map");
      openMap(m);
    };
    box.appendChild(b);
  });
  document.getElementById("maps-count").textContent = S.maps.length + " 张";
}

/* ---------------- 左上：本图进行中 ---------------- */
const LIVE_EXPAND_KEY = "atlas_live_expand_v1";

function liveExpanded() {
  try { return localStorage.getItem(LIVE_EXPAND_KEY) === "1"; } catch { return false; }
}

function setLiveExpanded(on) {
  try { localStorage.setItem(LIVE_EXPAND_KEY, on ? "1" : "0"); } catch {}
}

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
  const expanded = list.length > 3 && liveExpanded();
  if (!list.length) {
    box.classList.remove("scroll");
    box.innerHTML = '<div class="empty">本图没有进行中的任务<br><span style="font-size:11px">去「任务」里挑要做的</span></div>';
  } else {
    box.classList.toggle("scroll", expanded);
    const rows = expanded ? list : list.slice(0, 3);
    box.innerHTML = rows.map((t) => {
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
  // 展开/收起按钮：只有超过 3 条才有意义
  if (more) {
    if (list.length > 3) {
      more.hidden = false;
      more.textContent = expanded ? "收起 ▴" : `展开全部 ${list.length} 个 ▾`;
      more.setAttribute("aria-expanded", expanded ? "true" : "false");
      more.onclick = (e) => {
        e.stopPropagation();
        setLiveExpanded(!expanded);
        renderLiveCard();
      };
    } else {
      more.hidden = true;
      more.onclick = null;
    }
  }
  if (expanded) requestAnimationFrame(fitLiveListHeight);
  else box.style.maxHeight = "";
}

/* 展开时按「左下角图层卡的上沿」算列表可用高度：
 * 两个卡片同 left，展开太长会被图层卡盖住（z-index 相同、图层卡在 DOM 后面），
 * 固定 vh 高度在 720p 上必重叠，所以按实际位置算。 */
function fitLiveListHeight() {
  const box = document.getElementById("live-list");
  const card = document.getElementById("live-card");
  const more = document.getElementById("live-more");
  if (!box || !card || !box.classList.contains("scroll")) return;
  const layers = document.querySelector(".layers");
  const limit = (layers ? layers.getBoundingClientRect().top : window.innerHeight - 16) - 10;
  const head = card.querySelector(".live-h");
  const headH = head ? head.getBoundingClientRect().height : 32;
  const btnH = more && !more.hidden ? more.getBoundingClientRect().height + 8 : 0;
  const avail = limit - card.getBoundingClientRect().top - headH - btnH - 22;
  box.style.maxHeight = Math.max(120, Math.min(360, Math.round(avail))) + "px";
}


/* ---------------- 剧情页 ---------------- */
const SL_DONE_KEY = "atlas_story_done_v1";
const SL_LINE_KEY = "atlas_story_line_v1";
const SL_HIDE_KEY = "atlas_story_hidedone_v1";

function saveSlDone() {
  try { localStorage.setItem(SL_DONE_KEY, JSON.stringify([...S.slDone])); } catch {}
}

function ensureStory() {
  if (S.story) return Promise.resolve(S.story);
  return fetch("./data/storylines.json").then((r) => r.json())
    .then((d) => { S.story = d; return d; })
    .catch(() => { S.story = { lines: [], points: {} }; return S.story; });
}

/* 某个剧情步骤对应的地图点位（可能跨多张图） */
function storyPtsOf(oid) {
  const pts = (S.story && S.story.points) || {};
  const out = [];
  Object.keys(pts).forEach((norm) => {
    (pts[norm] || []).forEach((p) => { if (p.oid === oid) out.push(Object.assign({ norm }, p)); });
  });
  return out;
}

function renderStoryView() {
  ensureStory().then(() => {
    const lines = (S.story && S.story.lines) || [];
    const listEl = document.getElementById("sl-lines");
    const bodyEl = document.getElementById("sl-body");
    const statsEl = document.getElementById("sl-stats");
    const hideBtn = document.getElementById("sl-hidedone");
    if (!listEl || !bodyEl) return;
    if (!lines.length) {
      listEl.innerHTML = '<div class="sl-empty">剧情数据载入失败</div>';
      bodyEl.innerHTML = "";
      return;
    }
    if (!S.slId || !lines.some((l) => l.id === S.slId)) S.slId = lines[0].id;
    if (hideBtn) {
      hideBtn.classList.toggle("on", S.slHideDone);
      hideBtn.onclick = () => {
        S.slHideDone = !S.slHideDone;
        try { localStorage.setItem(SL_HIDE_KEY, S.slHideDone ? "1" : "0"); } catch {}
        renderStoryView();
      };
    }
    // 只清剧情勾选与分支，不碰任务与藏身处
    const resetBtn = document.getElementById("sl-reset");
    if (resetBtn) resetBtn.onclick = () => {
      if (!confirm("清空剧情勾选进度（含分支选择）？\n只清 Atlas 本地剧情记录，不影响任务与藏身处。")) return;
      S.slDone = new Set();
      S.slBranch = {};
      try { localStorage.setItem(SL_DONE_KEY, "[]"); } catch {}
      try { localStorage.setItem("atlas_story_branch_v1", "{}"); } catch {}
      renderStoryView();
    };
    const totalAll = lines.reduce((a, l) => a + l.steps.length, 0);
    const doneAll = lines.reduce((a, l) => a + l.steps.filter((s) => S.slDone.has(s.oid)).length, 0);
    if (statsEl) statsEl.innerHTML = "全部 <b>" + doneAll + "</b>/<b>" + totalAll + "</b> 步完成";

    listEl.innerHTML = lines.map((l) => {
      const n = l.steps.length;
      const dn = l.steps.filter((s) => S.slDone.has(s.oid)).length;
      const pct = n ? Math.round((dn / n) * 100) : 0;
      return '<div class="sl-line' + (l.id === S.slId ? " on" : "") + '" data-id="' + l.id + '">'
        + '<div class="ic"><img src="./storylines/' + l.id + '.webp" alt="" loading="lazy"></div>'
        + '<div class="bd">'
        + '<div class="n">' + esc(l.name) + (n && dn === n ? ' <span class="tv-k">完成</span>' : "") + '</div>'
        + '<div class="m"><span>' + dn + "/" + n + ' 步</span><span>' + pct + '%</span></div>'
        + '<div class="sl-bar"><i style="width:' + pct + '%"></i></div>'
        + '</div></div>';
    }).join("");
    listEl.querySelectorAll(".sl-line").forEach((el) => {
      el.onclick = () => {
        S.slId = el.dataset.id;
        try { localStorage.setItem(SL_LINE_KEY, S.slId); } catch {}
        renderStoryView();
      };
    });

    const line = lines.find((l) => l.id === S.slId);
    const allSteps = line ? line.steps : [];
    const brs = (line && line.branches) || [];
    // 分支筛选："" = 全部分支（并集）；"__base" = 默认分支；否则只看某条分支
    const selB = (line && S.slBranch && S.slBranch[line.id]) || "";
    const steps = (!brs.length || !selB) ? allSteps
      : (selB === "__base" ? allSteps.filter((s) => !s.b)
        : allSteps.filter((s) => !s.b || s.b === selB));
    const dn = steps.filter((s) => S.slDone.has(s.oid)).length;
    const shown = S.slHideDone ? steps.filter((s) => !S.slDone.has(s.oid)) : steps;
    const unl = line && line.unlock;
    const unlockHtml = (unl && unl.items && unl.items.length)
      ? '<div class="sl-unlock">'
        + '<div class="sl-unlock-h"><span>解锁方式</span>'
        + (unl.any ? '<em>满足任一即可</em>' : '')
        + '</div><ul>'
        + unl.items.map((u) => {
            const o = (typeof u === "string") ? { t: u } : u;
            return '<li>' + esc(o.t)
              + (o.norm ? '<span class="tag utag" data-norm="' + o.norm + '" data-x="' + o.x
                  + '" data-z="' + o.z + '">地图</span>' : "")
              + '</li>';
          }).join("")
        + '</ul></div>'
      : '';
    // 抉择卡片（前置/自身）：说明分支条件，只做展示
    const choicesHtml = (line && Array.isArray(line.choices) && line.choices.length)
      ? line.choices.map((c) => '<div class="sl-choice">'
          + '<div class="sl-choice-h">'
          + '<em>' + (c.kind === "prelude"
              ? '前置抉择' + (c.source ? ' · ' + esc(c.source) : '')
              : '抉择') + '</em>'
          + '<b>' + esc(c.title || "") + '</b></div>'
          + (c.desc ? '<div class="sl-choice-d">' + esc(c.desc) + '</div>' : "")
          + '<div class="sl-choice-opts">'
          + (c.options || []).map((o) => '<span class="cop" title="' + esc(o.d || "") + '">'
              + esc(o.t || o.v) + '</span>').join("")
          + '</div></div>').join("")
      : "";
    // 分支切换条
    const brBarHtml = brs.length
      ? '<div class="sl-brbar"><span class="lbl">分支</span>'
        + '<button type="button" class="sl-bchip' + (!selB ? " on" : "") + '" data-bid="">全部</button>'
        + '<button type="button" class="sl-bchip' + (selB === "__base" ? " on" : "") + '" data-bid="__base"'
          + ' title="' + esc((line.branchBase && line.branchBase.desc) || "") + '">'
          + esc((line.branchBase && line.branchBase.label) || "默认分支") + '</button>'
        + brs.map((b) => '<button type="button" class="sl-bchip' + (selB === b.id ? " on" : "")
            + '" data-bid="' + esc(b.id) + '" title="' + esc(b.desc || "") + '">'
            + esc(b.label || b.id) + (b.count ? '（+' + b.count + '步）' : '') + '</button>').join("")
        + '</div>'
      : "";
    let prevB = "";
    bodyEl.innerHTML = '<div class="sl-head">'
      + (line ? '<div class="ic"><img src="./storylines/' + line.id + '.webp" alt=""></div>' : "")
      + '<h2>' + esc(line ? line.name : "") + '</h2>'
      + '<span class="muted">' + dn + "/" + steps.length + ' 步完成'
      + (brs.length && !selB ? '（含分支）' : '') + '</span></div>'
      + unlockHtml
      + choicesHtml
      + brBarHtml
      + (shown.length ? shown.map((s) => {
          const done = S.slDone.has(s.oid);
          const n = storyPtsOf(s.oid).length;
          let head = "";
          if (s.b && s.b !== prevB) {
            const br = brs.find((x) => x.id === s.b) || {};
            head = '<div class="sl-br-head">'
              + '<i class="fas fa-code-branch"></i>'
              + '<b>分支：' + esc(br.label || s.b) + '</b>'
              + '<span class="muted">'
              + (br.source ? '前置抉择 · ' + esc(br.source) : "")
              + (br.choice ? ' · ' + esc(br.choice) : "") + '</span>'
              + (br.count ? '<span class="cnt">+' + br.count + ' 步</span>' : "")
              + '</div>';
          }
          prevB = s.b || "";
          return head + '<div class="sl-step' + (done ? " done" : "") + (s.b ? " br" : "")
            + '" data-oid="' + s.oid + '">'
            + '<div class="box">✓</div>'
            + '<div class="idx">' + s.i + '</div>'
            + '<div class="t">' + esc(s.t)
            + (s.keys && s.keys.length
                ? '<img class="ktag" src="./icons/key.png" alt="需钥匙" title="需要钥匙：'
                  + esc(s.keys.map((k) => k.n).join("、")) + '">'
                : "")
            + (n ? '<span class="tag" data-oid="' + s.oid + '">地图</span>' : "")
            + '</div></div>';
        }).join("") : '<div class="sl-empty">这条剧情线的步骤都勾完了</div>');

    bodyEl.querySelectorAll(".sl-step").forEach((el) => {
      el.onclick = (e) => {
        if (e.target && e.target.classList && e.target.classList.contains("tag")) return;
        const oid = el.dataset.oid;
        if (S.slDone.has(oid)) S.slDone.delete(oid); else S.slDone.add(oid);
        saveSlDone();
        renderStoryView();
      };
    });
    bodyEl.querySelectorAll(".sl-bchip").forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        const bid = el.dataset.bid || "";
        if (!S.slBranch) S.slBranch = {};
        if (bid) S.slBranch[line.id] = bid; else delete S.slBranch[line.id];
        try { localStorage.setItem("atlas_story_branch_v1", JSON.stringify(S.slBranch)); } catch {}
        renderStoryView();
      };
    });
    // 解锁方式里的地图跳转（用 addEventListener：后面的 .tag 绑定会覆盖 onclick）
    bodyEl.querySelectorAll(".sl-unlock .utag").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const norm = el.dataset.norm, mx = +el.dataset.x, mz = +el.dataset.z;
        const m = S.maps.find((x) => x.norm === norm);
        setView("map");
        if (m) openMap(m);
        setTimeout(() => { if (S.map) S.map.flyTo(ll(mx, mz), 4, { duration: 0.5 }); }, 300);
        tip("解锁地点：" + (m ? m.name : norm));
      });
    });
    bodyEl.querySelectorAll(".tag").forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        if (el.classList.contains("utag")) return;
        const pts = storyPtsOf(el.dataset.oid);
        if (!pts.length) return;
        const pt = pts[0];
        const m = S.maps.find((x) => x.norm === pt.norm);
        setView("map");
        if (m) openMap(m);
        setTimeout(() => {
          if (S.map) S.map.flyTo(ll(pt.x, pt.z), 4, { duration: 0.5 });
        }, 300);
        tip("剧情点位：" + (pt.slName || "") + " · " + (pt.t || ""));
      };
    });
  });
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
  document.body.classList.add("drawer-open");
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
  document.body.classList.remove("drawer-open");
  const scrim = document.getElementById("scrim");
  if (scrim) scrim.classList.add("hidden");
  const btn = document.getElementById("btn-tasks");
  if (btn) btn.classList.remove("on");
  saveDrawerState();
}

/* ---------------- 侧栏：图层 ---------------- */
const CORE_LAYERS = ["extractPmc", "extractScav", "extractShared", "btrStops", "taskPins", "landmarks", "locks", "hazards"];

function renderLayerPanel() {
  const box = document.getElementById("layer-panel");
  if (!box) return;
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

  // 按分组完整列出（撤离点 / 出生点 / 任务 / 战利品容器 / 其他），
  // 不再把「常用项」抽到最前面——那会把分组的语义打散
  box.innerHTML = "";
  LAYERS.forEach((grp) => {
    const keys = grp.items.map((i) => i.k);
    const onCount = keys.filter((k) => S.layers[k]).length;
    const state = onCount === 0 ? "off" : (onCount === keys.length ? "on" : "part");

    const h = document.createElement("div");
    h.className = "layer-group-h";
    h.title = state === "on" ? "点击全不选" : "点击全选";
    h.innerHTML = `<span class="grp-cb ${state}">${state === "on" ? "✓" : (state === "part" ? "−" : "")}</span>
      <span class="grp-name">${grp.g}</span><span class="grp-n">${onCount}/${keys.length}</span>`;
    // 组标题上的勾选框：全选 / 全不选（当前已全开就关掉，否则全开）
    h.onclick = () => {
      const allOn = keys.every((k) => S.layers[k]);
      keys.forEach((k) => { S.layers[k] = !allOn; });
      renderLayerPanel();
      drawAll();
    };
    box.appendChild(h);
    grp.items.forEach((it) => box.appendChild(mkRow(it)));
  });
}

function updateCounts() {
  // 先按图层清单清一遍：切到没有该要素的图时（比如海关没有 BTR 停靠点），
  // 不能把上一张图的计数留在面板上
  LAYERS.forEach((g) => g.items.forEach((it) => {
    if (!(it.k in S.counts)) {
      const el = document.querySelector(`[data-cnt="${it.k}"]`);
      if (el) el.textContent = "";
    }
  }));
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
  // 小地图浮窗（画中画）：把「真正画出来的点」整份推给它，图层勾选/任务过滤天然一致
  if (window.atlasSyncMini) {
    try { window.atlasSyncMini({ norm: S.current ? S.current.norm : null, pins: S.pinDump || [] }); } catch (e) {}
  }
}

/* ---------------- 地图 ---------------- */
async function openMap(cfg) {
  // 代次：底图是异步 fetch 的，冷启动时「定位事件」和「boot 打开默认图」可能撞车，
  // 后完成的旧调用会把 S.base 指到已销毁的 map 上，症状是整张图全黑（切换一次才好）
  const seq = (S.mapSeq = (S.mapSeq || 0) + 1);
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
      if (seq !== S.mapSeq) return;      // 等图期间又切了地图，本次作废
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
  S.lmLayer = L.layerGroup().addTo(map);   // 地名单独一层：切楼层时只重画它
  S.zoneLayer = L.layerGroup().addTo(map);

  if (seq !== S.mapSeq) return;        // 建层期间又被切走，别再画了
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
    copyGeoAt(x, z);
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
    renderLandmarks();      // 地名按层显示：切层要重画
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
  renderLandmarks();      // 地名按层显示：SVG 图切层同样要重画
}

/* ---------------- 点位绘制 ---------------- */
/* 赛季文件按类型分图标（技术/测试/财务/项目/医疗/员工/PMC/蓝图） */
function seasonIcon(name) {
  const s = String(name || "");
  if (s.includes("蓝图")) return "season_blueprint.png";
  if (s.includes("技术")) return "season_tech.png";
  if (s.includes("测试")) return "season_test.png";
  if (s.includes("财务")) return "season_fin.png";
  if (s.includes("项目")) return "season_project.png";
  if (s.includes("医疗")) return "season_med.png";
  if (s.includes("员工")) return "season_staff.png";
  if (s.includes("PMC")) return "season_pmc.png";
  return "season_file.png";
}

/* 当前楼层索引 → 楼层号字符串（与 eftarkov 的 floor_key 对齐：-1 地下、1 起往上）
 * Atlas 的 floorList 有的用 ground_level/first_floor，有的用「2F/3层」，中文 label 最可靠。 */
function floorNumOf(i) {
  const f = (S.floorList || [])[i];
  if (!f) return "1";
  const lab = String(f.label || "");
  const id = String(f.id || "");
  const all = (lab + " " + id).toLowerCase();
  if (/地下|underground|basement|bunker|tunnel/.test(all)) {
    const m = all.match(/(\d+)/);
    return m ? "-" + m[1] : "-1";
  }
  if (/地面|底层|ground/.test(all)) return "1";
  const zh = lab.match(/(\d+)/);
  if (zh) return zh[1];
  const en = { first: 2, second: 3, third: 4, fourth: 5, fifth: 6, sixth: 7 };
  for (const [k, v] of Object.entries(en)) if (all.includes(k)) return String(v);
  return "1";
}

async function drawAll() {
  if (!S.map || !S.markerLayer) return;
  S.markerLayer.clearLayers();
  S.zoneLayer.clearLayers();
  S.counts = {};
  S.pinDump = [];          // 这一轮实际画出来的点（推给小地图浮窗用）

  const mk = await fetch("./data/markers/" + S.current.norm + ".json")
    .then((r) => r.json()).catch(() => null);
  if (!mk) { updateCounts(); return; }

  const add = (x, z, iconFile, size, label) => {
    const m = L.marker(ll(x, z), { icon: ICON(iconFile, size), keyboard: false });
    if (label) m.bindTooltip(label);
    m.addTo(S.markerLayer);
    // 记一笔给小地图浮窗（k=m 普通图标点）
    (S.pinDump = S.pinDump || []).push({ k: "m", x, z, f: iconFile, s: size, l: label || "" });
    return m;
  };
  // 条件说明（拉闸/钥匙/信号弹/费用…）：转义 + 换行转 <br>
  const tipCond = (c) => (c ? `<br><span class="ex-cond">${esc(c).replace(/\r?\n/g, "<br>")}</span>` : "");

  // 同点撤离点错开：赛季 UN 版与原版同坐标、PMC/Scav 同点（老加油站、十字路口…）会完全叠住，
  // 按 12 世界单位（≈ 默认缩放下一枚 26px 图标的宽度）聚类后沿圆周小幅错开
  const EX_NEAR = 12, EX_R = 12;
  const exOff = (() => {
    const pts = mk.extracts || [];
    const res = new Array(pts.length).fill(null);
    const used = new Array(pts.length).fill(false);
    for (let i = 0; i < pts.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      const grp = [i];
      for (let j = i + 1; j < pts.length; j++) {
        if (used[j]) continue;
        if (Math.hypot(pts[j].x - pts[i].x, pts[j].z - pts[i].z) <= EX_NEAR) { grp.push(j); used[j] = true; }
      }
      if (grp.length < 2) continue;
      grp.forEach((idx, k) => {
        const ang = -Math.PI / 2 + (k * 2 * Math.PI / grp.length);
        res[idx] = [Math.cos(ang) * EX_R, Math.sin(ang) * EX_R];
      });
    }
    return res;
  })();
  mk.extracts.forEach((e, i) => {
    const key = e.f === "pmc" ? "extractPmc" : e.f === "scav" ? "extractScav" : "extractShared";
    if (!S.layers[key]) return;
    S.counts[key] = (S.counts[key] || 0) + 1;
    const file = e.f === "pmc" ? "extract_pmc.png" : e.f === "scav" ? "extract_scav.png" : "extract_shared.png";
    const facZh = e.f === "pmc" ? "PMC撤离点" : e.f === "scav" ? "Scav撤离点" : "合作撤离点";
    const off = exOff[i];
    add(e.x + (off ? off[0] : 0), e.z + (off ? off[1] : 0), file, 26, `${e.n}（${facZh}）${tipCond(e.c)}`);
  });

  (mk.btrStops || []).forEach((b) => {
    if (!S.layers.btrStops) return;
    S.counts.btrStops = (S.counts.btrStops || 0) + 1;
    add(b.x, b.z, "btr_stop.png", 24, "BTR 停靠点 · " + b.n);
  });

  mk.transits.forEach((t) => {
    if (!S.layers.extractTransit) return;
    S.counts.extractTransit = (S.counts.extractTransit || 0) + 1;
    add(t.x, t.z, "extract_transit.png", 26, "转移 → " + (t.to || "") + tipCond(t.c));
  });

  const SPAWN_META = {
    boss: { key: "spawnBoss", file: "spawn_boss.png", label: "Boss" },
    cultist: { key: "spawnCultist", file: "spawn_cultist-priest.png", label: "邪教徒" },
    pmc: { key: "spawnPmc", file: "spawn_pmc.png", label: "Bot PMC" },
    scav: { key: "spawnScav", file: "spawn_scav.png", label: "Scav" },
    all: { key: "spawnPmc", file: "spawn_pmc.png", label: "出生点" },
  };
  mk.spawns.forEach((s) => {
    // Boss/邪教徒不用 spawn 的粗分类，改用 bossSpawns（每个点都带具体 BOSS 名）
    if (s.k === "boss" || s.k === "cultist") return;
    const meta = SPAWN_META[s.k] || SPAWN_META.scav;
    if (!S.layers[meta.key]) return;
    S.counts[meta.key] = (S.counts[meta.key] || 0) + 1;
    add(s.x, s.z, meta.file, 16, s.bn ? meta.label + " · " + s.bn : meta.label);
  });

  // BOSS / 邪教徒：来自 bosses[].spawnLocations[].positions，名字与刷新率都齐全
  (mk.bossSpawns || []).forEach((b) => {
    const cultist = /sectant/i.test(b.b || "");
    const key = cultist ? "spawnCultist" : "spawnBoss";
    if (!S.layers[key]) return;
    S.counts[key] = (S.counts[key] || 0) + 1;
    // ch 是「本图每局出现概率」（整数百分比），不是刷新点权重
    const pct = (b.ch != null) ? " · 本图刷率 " + b.ch + "%" : "";
    add(b.x, b.z, cultist ? "spawn_cultist-priest.png" : "spawn_boss.png", 16,
        (cultist ? "邪教徒 · " : "Boss · ") + (b.bn || "未知") + pct);
  });

  // 容器：按分组各自一个开关
  Object.entries(mk.containers || {}).forEach(([gname, pts]) => {
    const key = "c_" + gname;
    if (!S.layers[key] || !pts.length) return;
    S.counts[key] = pts.length;
    const icon = CONTAINER_ICONS[gname] || "container_crate.png";
    pts.forEach((p) => add(p[0], p[1], icon, 15, gname));
  });

  (mk.switches || []).forEach((w) => {
    if (!S.layers.switches) return;
    S.counts.switches = (S.counts.switches || 0) + 1;
    add(w.x, w.z, "switch.png", 19, "开关" + (w.t ? "（" + w.t + "）" : ""));
  });

  (mk.stationary || []).forEach((w) => {
    if (!S.layers.stationary) return;
    S.counts.stationary = (S.counts.stationary || 0) + 1;
    add(w.x, w.z, "stationarygun.png", 21, w.n || "固定武器");
  });

  (mk.season || []).forEach((p) => {
    if (!S.layers.season) return;
    S.counts.season = (S.counts.season || 0) + 1;
    add(p.x, p.z, seasonIcon(p.n), 18, "第一赛季文件 · " + (p.n || "文档"));
  });

  // 剧情点位：紫色菱形，和任务标点（青色圆形）区分；只显示当前楼层
  if (S.layers.storyPins) {
    const st = S.story || (S.story = await fetch("./data/storylines.json").then((r) => r.json()).catch(() => null));
    const pts = (st && st.points && st.points[S.current.norm]) || [];
    if (pts.length) {
      const fn = floorNumOf(S.floor);
      const shown = pts.filter((p) => String(p.f) === fn);
      S.counts.storyPins = shown.length;
      shown.forEach((p) => add(p.x, p.z, "story_pin.png", 20,
        "剧情 · " + (p.slName || "") + "｜" + (p.t || "")
        + (p.keys && p.keys.length ? "（需钥匙：" + p.keys.map((k) => k.n).join("、") + "）" : "")));
    }
  }

  // 玩偶刷点：来自 eftarkov 的地图数据，已用任务点配准到游戏坐标（误差 <1 米）
  // 所有刷点共用一份玩偶池（Scav / 猫 / 政客 / Mastichin / Elvisvista / Fence / Ragman / 裁判 / BTR）
  if (S.layers.dolls) {
    const all = S.dolls || (S.dolls = await fetch("./data/dolls.json").then((r) => r.json()).catch(() => null));
    const pts = (all && all[S.current.norm]) || [];
    if (pts.length) {
      const fn = floorNumOf(S.floor);
      const shown = pts.filter((p) => String(p.f) === fn);
      S.counts.dolls = shown.length;
      shown.forEach((p) => add(p.x, p.z, "doll.png", 24,
        "玩偶刷新点 · " + (String(p.f) === "-1" ? "地下" : p.f + " 层")));
    }
  }

  (mk.loose || []).forEach((l) => {
    if (!S.layers.loose) return;
    S.counts.loose = (S.counts.loose || 0) + 1;
    const tag = l.p >= 1000 ? " · " + Math.round(l.p / 1000) + "k" : "";
    add(l.x, l.z, "loose_loot.png", 16, (l.n || "高价值物资") + tag);
  });

  // 圣诞树（年度圣诞活动，上游没数据，坐标来自 config/christmas_trees.json 实测点）
  (mk.xmas || []).forEach((p) => {
    if (!S.layers.xmas) return;
    S.counts.xmas = (S.counts.xmas || 0) + 1;
    add(p.x, p.z, "xmas_tree.png", 26, p.n || "圣诞树");
  });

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

/* ---------------- 三狗追踪（独立页面） ----------------
 * 只读展示 eftarkov 的社区上报（三狗最近出现在哪）+ 三档刷率。
 * 站点有四个分页：PVE本地 / PVE线上 / PVP / 赛季，默认看 PVE本地（自己主要玩 PVE）。
 */
const GOON_MAP_CN = { customs: "海关", woods: "森林", lighthouse: "灯塔", shoreline: "海岸线" };
const GOON_CN_TO_NORM = Object.fromEntries(Object.entries(GOON_MAP_CN).map(([k, v]) => [v, k]));
const GOON_RATE_KEYS = ["PVP", "PVE", "赛季"];
const GOON_SCOPES = ["pve_local", "pve_online", "pvp", "season"];
let goonData = null;
let goonScope = localStorage.getItem("atlas_goon_scope") || "pve_local";

function goonRatesTable(rates) {
  const modes = GOON_RATE_KEYS.filter((m) => rates[m]);
  const mapKeys = ["customs", "woods", "lighthouse", "shoreline"];
  return `
    <div class="goon-block">
      <h3>三狗刷新率</h3>
      <table class="goon-rates">
        <thead><tr><th>模式</th>${mapKeys.map((k) => `<th>${GOON_MAP_CN[k]}</th>`).join("")}</tr></thead>
        <tbody>
          ${modes.map((m) => `<tr><th>${m}</th>${mapKeys.map((k) => {
            const v = rates[m][k];
            return `<td class="${typeof v === "number" && v >= 50 ? "hi" : ""}">${v != null ? v + "%" : "—"}</td>`;
          }).join("")}</tr>`).join("")}
        </tbody>
      </table>
      <p class="goon-note">刷率是「这一局三狗会不会出现」的概率，不是刷新点位置的概率。三狗 = Knight + Big Pipe + Bird Eye，一起刷。</p>
    </div>`;
}

function goonReportsBlock(reports) {
  const tabs = GOON_SCOPES.map((k) => {
    const r = reports[k];
    if (!r) return "";
    return `<button class="goon-tab${k === goonScope ? " on" : ""}" data-scope="${k}">${esc(r.label)}</button>`;
  }).join("");
  const cur = reports[goonScope] || { label: "", rows: [] };
  const rows = (cur.rows || []).map((x) => {
    const norm = GOON_CN_TO_NORM[x.map];
    // 地图名可点：跳到地图页并打开对应地图
    const cell = norm
      ? `<td><a class="goon-map-link" data-map="${norm}" title="在地图上打开${esc(x.map)}">${esc(x.map)}</a></td>`
      : `<td>${esc(x.map)}</td>`;
    return `<tr>${cell}<td>${esc(x.env || "")}</td><td>${esc(x.by || "")}</td><td>${esc(x.time || "")}</td></tr>`;
  }).join("");
  return `
    <div class="goon-block">
      <div class="goon-tabs">${tabs}</div>
      <table class="goon-reports">
        <thead><tr><th>地图</th><th>环境</th><th>上报人</th><th>时间</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="4" class="goon-empty">这个分页暂时没有上报</td></tr>'}</tbody>
      </table>
      <p class="goon-note">来自 eftarkov 玩家的手动上报，仅供参考。本工具不上报、不写入对方站点。</p>
    </div>`;
}

async function renderGoonPage(force) {
  const box = document.getElementById("goon-body");
  if (!box) return;
  if (!(window.atlas && window.atlas.getGoon)) {
    box.innerHTML = '<div class="goon-empty">三狗追踪需要桌面版：网页版拿不到 eftarkov 的上报数据。</div>';
    return;
  }
  if (force || !goonData) {
    box.innerHTML = '<div class="goon-empty">加载中…</div>';
    let d = null;
    try { d = await window.atlas.getGoon(force); } catch (e) { d = null; }
    if (!d || d.error || !d.reports) {
      box.innerHTML = '<div class="goon-empty">暂时拿不到上报数据（网络或站点问题），稍后再点刷新。</div>';
      return;
    }
    goonData = d;
  }
  const d = goonData;
  const when = d.fetchedAt ? new Date(d.fetchedAt).toLocaleString("zh-CN", { hour12: false }) : "";
  box.innerHTML = `<div class="goon-grid">${goonRatesTable(d.rates || {})}${goonReportsBlock(d.reports)}</div>
    <div class="goon-foot">抓取时间：${esc(when)}${d._cached ? "（缓存）" : ""}</div>`;
  box.querySelectorAll(".goon-map-link").forEach((a) => {
    a.onclick = async (e) => {
      e.stopPropagation();
      const cfg = S.maps.find((m) => m.norm === a.dataset.map);
      if (!cfg) return;
      setView("map");
      await openMap(cfg);
    };
  });
  box.querySelectorAll(".goon-tab").forEach((b) => {
    b.onclick = () => {
      goonScope = b.dataset.scope;
      localStorage.setItem("atlas_goon_scope", goonScope);
      renderGoonPage(false);
    };
  });
}

/* 当前楼层语义标签：""=地面，"2"/"3"=对应楼层，"u"=地下 */
function floorTag() {
  const list = S.floorList || [];
  if (!list.length) return "";
  const a = list[Math.max(0, Math.min(S.floor, list.length - 1))] || {};
  const s = String(a.label || "") + " " + String(a.id || "");
  if (/地下|technical|basement|underground/i.test(s)) return "u";
  const m = String(a.label || "").match(/^(\d+)F$/);
  if (m) return m[1];
  return "";
}

/* 中文地名：撤离点名自动生成 + 人工校对的建筑名。
   r=1 主要（字号大一号、金色），r=2 次要；k="俗称" 用青绿斜体区分。
   f 是楼层（不填=地面）：只有当这张图有分层地名时才按当前层过滤，
   否则（海关/立交桥这类）维持全显示，避免切 2F 时地名凭空全没。 */
function renderLandmarks() {
  if (!S.lmLayer) return;
  S.lmLayer.clearLayers();
  S.counts.landmarks = 0;
  if (!S.layers.landmarks) { updateCounts(); return; }
  const all = (S.landmarks && S.landmarks[S.current.norm]) || [];
  if (!all.length) { updateCounts(); return; }
  const layered = all.some((p) => p.f);
  const tag = floorTag();
  // f="*" 的地名（撤离点）不分楼层，任何一层都显示
  const list = layered ? all.filter((p) => p.f === "*" || (p.f || "") === tag) : all;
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
    }).addTo(S.lmLayer);
  });
  updateCounts();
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
  // 任务点单独重画时，先把上一轮的任务点从推送快照里剔掉（普通图层点保持不动）
  S.pinDump = (S.pinDump || []).filter((p) => p.k !== "t");
  if (!S.layers.taskPins) { S.counts.taskPins = 0; updateCounts(); return; }
  let n = 0;
  pinTasks().forEach((t) => {
    const pts = taskPts(t, S.current.norm);
    if (!pts.length) return;
    const done = S.done.has(t.id);
    const color = done ? "#5a636c" : t.k ? "#c8aa64" : "#4ec9e0";
    pts.forEach((z, i) => {
      const guide = z.type === "guide";
      // 官方任务点默认就用指南针图标（白盘 + 配色外环 + 红针），比小圆点醒目的多；
      // 攻略刷新点仍用空心小方框，两种来源一眼能分开
      // 两种来源都用指南针：官方点位 22px 实线外环；攻略刷新点 18px 虚线外环（略小、能分辨）
      const pinHtml = guide
        ? `<div class="tp cp gd${done ? " done" : ""}" style="--c:${color}"><svg viewBox="0 0 40 40">
             <circle cx="20" cy="20" r="15.5" fill="#eef6ff" stroke="var(--c)" stroke-width="3.6" stroke-dasharray="4.5 3.6"/>
             <path d="M20 9 L23.4 21 L20 18.8 L16.6 21 Z" fill="${done ? "#8b949e" : "#e0433a"}"/>
             <path d="M20 31 L16.6 18.8 L20 21 L23.4 18.8 Z" fill="#9aa5b4"/>
           </svg></div>`
        : `<div class="tp cp${done ? " done" : ""}" style="--c:${color}"><svg viewBox="0 0 40 40">
             <circle cx="20" cy="20" r="15.5" fill="#f7fbff" stroke="var(--c)" stroke-width="4.5"/>
             <path d="M20 8.8 L23.8 21.4 L20 19 L16.2 21.4 Z" fill="${done ? "#8b949e" : "#e0433a"}"/>
             <path d="M20 31.2 L16.2 18.6 L20 21 L23.8 18.6 Z" fill="#95a0b0"/>
           </svg></div>`;
      const m = L.marker(ll(z.x, z.z), {
        icon: L.divIcon({
          className: "task-pin" + (guide ? " guide" : ""),
          html: pinHtml,
          iconSize: guide ? [18, 18] : [22, 22],
          iconAnchor: guide ? [9, 9] : [11, 11],
        }),
        keyboard: false,
      });
      m.bindTooltip(t.n + (pts.length > 1 ? ` (${i + 1}/${pts.length})` : "") + (done ? " ✓" : "")
        + (guide ? `<br><span style="opacity:.75">攻略刷新点${z.obj ? "：" + esc(z.obj) : ""}</span>` : ""));
      m.on("click", () => { openDetail(t.id); focusTask(t.id); });
      m.addTo(S.zoneLayer);
      (S.pinDump = S.pinDump || []).push({
        k: "t", x: z.x, z: z.z, c: color, d: done ? 1 : 0, g: guide ? 1 : 0, l: t.n,
      });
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

  // 按 tarkov.dev 的表格排布：任务 / 所需任务 / 最低等级 / 声望奖励 / 终局
  const reqCell = (t) => {
    const ids = (t.req || []).slice(0, 2);
    if (!ids.length) return "";
    const parts = ids.map((id) => {
      const q = S.taskById.get(id);
      if (!q) return "";
      const st = S.done.has(id) ? "已完成" : S.active.has(id) ? "进行中" : "";
      return `<span class="rq${S.done.has(id) ? " ok" : S.active.has(id) ? " on" : ""}">${esc(q.n)}${st ? `<i>${st}</i>` : ""}</span>`;
    }).join("");
    const more = (t.req || []).length > 2 ? `<span class="rq-more">+${(t.req || []).length - 2}</span>` : "";
    return parts + more;
  };
  const standCell = (t) => {
    const s = (t.rw && t.rw.standing) || [];
    if (!s.length) return "";
    return `<span class="stc"><img src="./traders/${t.tr}.webp" alt=""><b>+${s[0].v}</b></span>`;
  };
  const rowHtml = (t) => `<tr data-id="${t.id}" class="${S.done.has(t.id) ? "done" : ""}${S.active.has(t.id) ? " tv-live" : ""}">
      <td class="c-task"><img class="tport" src="./traders/${t.tr}.webp" alt=""><span class="tn">${esc(t.n)}</span>${t.k ? '<span class="kbadge">KAPPA</span>' : ""}</td>
      <td class="c-req">${reqCell(t)}</td>
      <td class="c-lv">${t.lv || ""}</td>
      <td class="c-st">${standCell(t)}</td>
      <td class="c-k">${t.k ? "◆" : ""}</td>
    </tr>`;

  let rows = "";
  if (active.length) rows += `<tr class="grp"><td colspan="5">进行中 · ${active.length}</td></tr>` + active.map(rowHtml).join("");
  if (todo.length) rows += `<tr class="grp"><td colspan="5">未完成 · ${todo.length}</td></tr>` + todo.map(rowHtml).join("");
  if (done.length) rows += `<tr class="grp tv-clickable" id="tv-done-toggle"><td colspan="5">已完成 · ${done.length}<span class="tv-toggle">${S.tvShowDone ? "收起 ▴" : "展开 ▾"}</span></td></tr>`
    + (S.tvShowDone ? done.map(rowHtml).join("") : "");
  body.innerHTML = `<table class="tv-table">
      <thead><tr><th class="c-task">任务</th><th class="c-req">所需任务</th><th class="c-lv">最低等级</th><th class="c-st">声望奖励</th><th class="c-k">终局游戏</th></tr></thead>
      <tbody>${rows || '<tr><td colspan="5" class="tv-empty">没有符合条件的任务</td></tr>'}</tbody>
    </table>`;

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
  body.querySelectorAll("tr[data-id]").forEach((r) => {
    r.onclick = () => showTaskDetail(r.dataset.id);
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
  renderWishCard();   // 备料 +/− 后，愿望单里这一行的「还差几个」要跟着变
}

// 一键备齐 / 取消：金钱这类数量几百上千的材料没法靠 ＋ 点到满
function hzFill(stId, key, max) {
  const state = hzOf(stId);
  state.got[key] = (state.got[key] || 0) >= max ? 0 : max;
  hzSave();
  renderHideout();
}

// 手动设定等级：游戏里藏身处只能往上升、没有退级，标错一级就卡在这儿了 → 直接改数字纠错
function hzSetLevel(stId, raw) {
  const st = S.hideout.find((x) => x.id === stId);
  if (!st) return;
  const max = st.lv.length;
  const prev = (S.hz[stId] || {}).lv || 0;
  let lv = parseInt(raw, 10);
  if (!Number.isFinite(lv)) lv = prev;
  lv = Math.max(0, Math.min(max, lv));
  const state = hzOf(stId);
  state.lv = lv;
  // 只保留「下一级」那一级的备料计数，其它级数的陈旧键清掉（键是 <级号>-<序号>）
  const nextL = lv < max ? st.lv[lv].l : null;
  const keep = {};
  Object.keys(state.got || {}).forEach((k) => {
    if (nextL !== null && k.indexOf(nextL + "-") === 0) keep[k] = state.got[k];
  });
  state.got = keep;
  hzSave();
  renderHideout();
  updateProgress();
  renderWishCard();
  if (lv !== prev) tip(lv === 0 ? `${st.n} 已改为未建造` : `${st.n} 等级改为 Lv.${lv}`);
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
  renderWishCard();   // 藏身处升级后，愿望单里相关材料的「还需」要跟着降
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
    // 等级做成可编辑：游戏里升上去就退不了，标错一级直接改数字纠错
    const head = `<div class="hz-head">
        ${st.icon ? `<img src="./${esc(st.icon)}" alt="">` : ""}
        <div class="hz-name">${esc(st.n)}</div>
        <span class="hz-lv-edit${cur > 0 ? " on" : ""}" title="手动设定等级：点数字直接改（纠错 / 退级）">
          <span>Lv.</span><input type="number" min="0" max="${st.lv.length}" step="1" value="${cur}"
            inputmode="numeric" data-hzlv="1" data-st="${st.id}" aria-label="${esc(st.n)} 等级"><span>/ ${st.lv.length}</span>
        </span>
      </div>`;

    if (!need) return `<div class="hz-card max">${head}<div class="hz-max">已满级</div></div>`;

    const items = need.items.map((it) => {
      const full = it.have >= it.c;
      // 愿望单按「这一行」记：同一件螺栓在集水器是 ×5、在工作台是 ×10，各追各的
      const wishKey = "hz:" + st.id + ":" + it.key;
      const wished = S.wish && S.wish[wishKey];
      return `
      <div class="hz-item${full ? " ok" : ""}">
        ${it.i ? `<img class="ico" src="./${esc(it.i)}" alt="">` : '<span class="ico ph"></span>'}
        <span class="nm"${it.id ? ` data-craft-id="${esc(it.id)}"` : ""}>${esc(it.n)}${it.fir ? ' <span class="fir">FIR</span>' : ''}</span>
        <span class="need">${money(it.have)}/${money(it.c)}</span>
        <span class="hz-step">
          <button data-act="minus" data-st="${st.id}" data-key="${it.key}" data-max="${it.c}" title="减 1">−</button>
          <button data-act="plus" data-st="${st.id}" data-key="${it.key}" data-max="${it.c}" title="加 1">＋</button>
          <button class="ck${full ? " on" : ""}" data-act="fill" data-st="${st.id}" data-key="${it.key}" data-max="${it.c}" title="${full ? "取消备齐（清零）" : "一键备齐（直接记满）"}">✓</button>
          <button class="hz-wish${wished ? " on" : ""}" data-act="wish"
            data-wishkey="${wishKey}" data-id="${it.id || ""}" data-st="${st.id}" data-stname="${esc(st.n)}"
            data-lv="${need.level.l}" data-ikey="${it.key}" data-nm="${esc(it.n)}"
            data-ico="${esc(it.i || "")}" data-c="${it.c}"
            title="${wished ? "移出愿望单" : "加入愿望单（只追这一行的 " + it.c + " 个）"}">${wished ? "★" : "☆"}</button>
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
      if (act === "wish") {
        // 就地切换星标，不重绘整页（否则滚动位置会跳回顶部）
        const key = b.dataset.wishkey;
        if (!key) return;
        const on = !S.wish[key];
        if (on) {
          S.wish[key] = {
            k: "hz", st: b.dataset.stname, stId: b.dataset.st, lv: +b.dataset.lv,
            key: b.dataset.ikey, itemId: b.dataset.id || "", name: b.dataset.nm,
            icon: b.dataset.ico || "", c: +b.dataset.c,
          };
        } else delete S.wish[key];
        saveWish();
        b.classList.toggle("on", on);
        b.textContent = on ? "★" : "☆";
        b.title = on ? "移出愿望单" : "加入愿望单（只追这一行的 " + b.dataset.c + " 个）";
        renderWishCard();
        return;
      }
      const max = +b.dataset.max;
      if (act === "fill") return hzFill(stId, b.dataset.key, max);
      hzBump(stId, b.dataset.key, act === "plus" ? 1 : -1, max);
    };
  });

  grid.querySelectorAll("input[data-hzlv]").forEach((inp) => {
    inp.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); inp.blur(); } };
    inp.onchange = () => hzSetLevel(inp.dataset.st, inp.value);
  });

  const s = hzStats();
  const el = document.getElementById("hz-stats");
  if (el) el.innerHTML = `已建 <b>${s.built}</b>/${s.total} 级 · 可升级 <b>${s.ready}</b> 个设施 · 等级数字可直接点改<span class="hz-hint">（退级 / 纠错）</span>`;
  markCraftables(grid);   // 能在藏身处做出来的材料，名字加虚线下划线（悬停看配方）
  preloadKeep();
}

/* ---------------- 藏身处制作配方：悬停浮签 + 制作列表 ---------------- */
// keep.json（0.89MB）懒加载；物品页 / 藏身处页要查配方时后台预拉，拉回来再给名字加标记
function preloadKeep() {
  if (S.keep || KEEP_P) return;
  ensureKeep().then(() => { if (S.keep) markCraftables(); });
}

// 这件物品能在藏身处搓出来吗 → 返回配方数组（空数组 = 不能做）
function craftOf(id) {
  const idx = S.keep && S.keep.idx;
  return (id && idx && idx.craftOut.get(id)) || [];
}

function ingredientChips(c) {
  return (c.ing || []).map((x) =>
    `<span class="hzc-mat">${kimg(x[0], "hzc-mi")}<em>${esc(knm(x[0]))}</em>${
      x[2] ? '<i class="kp-tool">工具</i>' : ""} <b>×${x[1]}</b></span>`).join("");
}

// 悬停浮签内容：每个配方一块（同一件东西可能有多条配方，比如工作台多级都产它）
function craftTipHtml(id) {
  const crafts = craftOf(id);
  if (!crafts.length) return "";
  return crafts.map((c) => `<div class="ct-block">
      <div class="ct-h"><span class="ct-k">藏身处制作</span>${kstImg(c.st)}<b>${esc(kst(c.st))} Lv.${c.lv}</b>
        <span class="ct-dim">· ${fmtDur(c.t)}</span><span class="ct-out">产出 ×${c.pc}</span></div>
      <div class="ct-ing">${ingredientChips(c)}</div>
    </div>`).join("");
}

// 给页面上所有 [data-craft-id] 的名字打标：能在藏身处做出来的才有虚线下划线和悬停提示
function markCraftables(root) {
  if (!S.keep || !S.keep.idx) return;
  (root || document).querySelectorAll("[data-craft-id]").forEach((el) => {
    el.classList.toggle("has-craft", craftOf(el.dataset.craftId).length > 0);
  });
}

function bindCraftTip() {
  if (document.body.dataset.ctBound) return;
  document.body.dataset.ctBound = "1";
  const tipEl = () => {
    let el = document.getElementById("craft-tip");
    if (!el) {
      el = document.createElement("div");
      el.id = "craft-tip";
      el.className = "craft-tip hidden";
      document.body.appendChild(el);
    }
    return el;
  };
  const hide = () => { const el = document.getElementById("craft-tip"); if (el) el.classList.add("hidden"); };
  document.addEventListener("mouseover", (e) => {
    const t = e.target && e.target.closest ? e.target.closest("[data-craft-id]") : null;
    if (!t) return;
    const html = craftTipHtml(t.dataset.craftId);
    if (!html) return;
    const el = tipEl();
    el.innerHTML = html;
    el.classList.remove("hidden");
    const r = t.getBoundingClientRect();
    const w = el.offsetWidth, h = el.offsetHeight;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
    let top = r.bottom + 6;
    if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
    el.style.left = left + "px";
    el.style.top = top + "px";
  });
  document.addEventListener("mouseout", (e) => {
    const t = e.target && e.target.closest ? e.target.closest("[data-craft-id]") : null;
    if (!t) return;
    if (e.relatedTarget && t.contains(e.relatedTarget)) return;   // 还在名字内部移动，不算离开
    hide();
  });
  document.addEventListener("scroll", hide, true);
  window.addEventListener("resize", hide);
}

/* ---------------- 藏身处子页：建造进度 / 制作列表 ---------------- */
function setHzTab(tab) {
  S.hzTab = tab === "craft" ? "craft" : "build";
  const view = document.getElementById("hideout-view");
  if (view) {
    view.dataset.tab = S.hzTab;
    view.classList.toggle("tab-craft", S.hzTab === "craft");
  }
  document.querySelectorAll("#hz-tabs button").forEach((b) =>
    b.classList.toggle("on", b.dataset.tab === S.hzTab));
  const grid = document.getElementById("hz-grid");
  const craft = document.getElementById("hz-craft");
  if (grid) grid.classList.toggle("hidden", S.hzTab !== "build");
  if (craft) craft.classList.toggle("hidden", S.hzTab !== "craft");
  if (S.hzTab === "build") renderHideout();
  else renderHzCraft();
}

function renderHzCraft() {
  const box = document.getElementById("hzc-body");
  if (!box) return;
  const inp = document.getElementById("hzc-q");
  if (inp && !inp.dataset.bound) {
    inp.dataset.bound = "1";
    inp.oninput = () => renderHzCraft();
    inp.onkeydown = (e) => { if (e.key === "Escape") { inp.value = ""; renderHzCraft(); } };
  }
  if (!S.keep) {
    box.innerHTML = '<div class="iu-empty">正在载入藏身处配方…</div>';
    ensureKeep().then(() => {
      markCraftables();
      if (S.view === "hideout" && S.hzTab === "craft") renderHzCraft();
    });
    return;
  }
  const all = S.keep.crafts || [];
  const kw = ((inp && inp.value) || "").trim().toLowerCase();
  const hit = kw
    ? all.filter((c) => String(knm(c.p)).toLowerCase().includes(kw)
        || String(kst(c.st)).toLowerCase().includes(kw)
        || (c.ing || []).some((x) => String(knm(x[0])).toLowerCase().includes(kw)))
    : all;
  const stat = document.getElementById("hzc-stat");
  if (stat) {
    stat.textContent = kw
      ? `匹配 ${hit.length} 条配方`
      : `共 ${all.length} 条配方 · ${new Set(all.map((c) => c.st)).size} 个设施`;
  }
  if (!hit.length) { box.innerHTML = '<div class="iu-empty">没有匹配的配方</div>'; return; }

  // 按设施分组；设施顺序跟 stations 表一致，组内按等级、时长排
  const groups = new Map();
  hit.forEach((c) => { if (!groups.has(c.st)) groups.set(c.st, []); groups.get(c.st).push(c); });
  const order = Object.keys(S.keep.stations || {});
  const rank = (id) => { const i = order.indexOf(id); return i < 0 ? 999 : i; };
  const stIds = [...groups.keys()].sort((a, b) => rank(a) - rank(b));

  box.innerHTML = stIds.map((stId) => {
    const cs = groups.get(stId).sort((a, b) => a.lv - b.lv || a.t - b.t);
    const cur = ((S.hz || {})[stId] || {}).lv || 0;
    const rows = cs.map((c) => {
      const ok = cur >= c.lv;
      const ic = kic(c.p);
      return `<div class="hzc-row">
        <div class="hzc-top">
          ${ic ? `<img class="hzc-img" src="./${esc(ic)}" alt="">` : '<span class="hzc-img ph"></span>'}
          <b class="hzc-nm" data-craft-id="${esc(c.p)}">${esc(knm(c.p))}</b>
          <span class="hzc-pc">×${c.pc}</span>
          <span class="hzc-dur">${fmtDur(c.t)}</span>
          <span class="hzc-lv${ok ? " ok" : ""}" title="${ok ? `当前设施 Lv.${cur}，已可制作` : `需设施 Lv.${c.lv}（当前 Lv.${cur}）`}">Lv.${c.lv}</span>
        </div>
        <div class="hzc-ing">${ingredientChips(c)}</div>
      </div>`;
    }).join("");
    const ico = ksi(stId);
    const builtAny = ((S.hideout || []).find((x) => x.id === stId) || {});
    return `<div class="hzc-group">
      <div class="hzc-st">
        ${ico ? `<img src="./${esc(ico)}" alt="">` : ""}
        <b>${esc(kst(stId))}</b>
        <span class="hzc-ncnt">${cs.length} 条配方</span>
        <span class="hzc-cur">当前 ${cur ? "Lv." + cur : "未建"}${builtAny.lv ? " / 满 " + builtAny.lv.length : ""}</span>
      </div>
      <div class="hzc-grid">${rows}</div>
    </div>`;
  }).join("");
  markCraftables(box);
}

/* ---------------- 视图切换 ---------------- */
/* 改枪优化页：第一次切过去才给 iframe 设 src（它自带 9MB 资源，别拖慢首屏） */
function openOptimizer() {
  const f = document.getElementById("opt-frame");
  if (f && !f.getAttribute("src")) f.setAttribute("src", f.dataset.src || "./optimizer/index.html");
}

function setView(v) {
  S.view = v;
  document.body.dataset.view = v;
  document.querySelectorAll(".viewtabs button").forEach((b) => {
    b.classList.toggle("on", b.dataset.view === v);
  });
  const hz = document.getElementById("hideout-view");
  const tv = document.getElementById("tasks-view");
  const gv = document.getElementById("goon-view");
  const iv = document.getElementById("items-view");
  const sv = document.getElementById("story-view");
  const ov = document.getElementById("opt-view");
  if (hz) hz.classList.toggle("hidden", v !== "hideout");
  if (tv) tv.classList.toggle("hidden", v !== "tasks");
  if (gv) gv.classList.toggle("hidden", v !== "goon");
  if (iv) iv.classList.toggle("hidden", v !== "items");
  if (sv) sv.classList.toggle("hidden", v !== "story");
  if (ov) ov.classList.toggle("hidden", v !== "optimizer");

  // 非地图视图时，把 #map 整块从 DOM 里摘掉：
  // 只靠 CSS 隐藏（visibility/display）时 Leaflet 的合成层仍可能在上层留下旧画面重影，
  // 摘出文档后彻底不参与合成，切回来再插回原位并重算尺寸。
  // 注意：元素被 remove 后 getElementById 拿不到，必须自己缓存引用。
  S.mapEl = S.mapEl || document.getElementById("map");
  const mapEl = S.mapEl;
  if (v !== "map") {
    if (mapEl && mapEl.parentNode) {
      S.mapHome = mapEl.parentNode;
      S.mapAnchor = mapEl.nextSibling;
      mapEl.remove();
    }
  } else if (S.mapHome && mapEl && !mapEl.parentNode) {
    S.mapHome.insertBefore(mapEl, S.mapAnchor);
    if (S.map) setTimeout(() => S.map.invalidateSize(), 60);
  }

  if (v === "hideout") setHzTab(S.hzTab || "build");
  else if (v === "tasks") { renderTraderBar(); renderTasksView(); }
  else if (v === "goon") renderGoonPage();
  else if (v === "items") { preloadKeep(); renderIuView(); }
  else if (v === "story") renderStoryView();
  else if (v === "optimizer") openOptimizer();
  else if (S.map) setTimeout(() => S.map.invalidateSize(), 30);   // 从隐藏切回来要重算尺寸
  if (v === "map") renderWishCard();   // 回地图页时按最新进度刷一遍愿望单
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
  renderWishCard();   // 愿望单里的「还需」跟着任务完成度走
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
  renderWishCard();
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
  renderWishCard();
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

  const traderLL = (t.unl && t.unl.trader && t.unl.trader[0]) ? `${t.unl.trader[0].n} LL${t.unl.trader[0].ll}` : "";
  const mapTxt = anyMap ? "任意地图" : (maps.length ? maps.join("、") : "无");
  const objRows = objs.map((o) => `
    <div class="dt-obj">
      <div class="dt-obj-h">${esc(o.d)}${o.c ? ` <i>0/${o.c}</i>` : ""}${o.opt ? ' <span class="opt">可选</span>' : ""}</div>
      ${(o.it || []).length ? `<div class="dt-obj-items">${o.it.map((x) =>
        `<span class="itm">${x.i ? `<img src="./${esc(x.i)}" alt="">` : ""}<i>${esc(x.n)}</i></span>`).join("")}</div>` : ""}
    </div>`).join("");

  return `
    <div class="dt-head">
      <h3>${esc(t.n)}${t.k ? ' <span class="kbadge">KAPPA</span>' : ""}</h3>
      ${t.id ? `<button class="dt-wiki" data-act="guide" data-url="https://www.eftarkov.com/task/${esc(t.id)}" title="在应用内打开 eftarkov 中文攻略（引用大傻哥的攻略，含刷新点位置）">攻略</button>` : ""}
      ${t.id ? `<button class="dt-wiki ext" data-act="wiki" data-url="https://www.eftarkov.com/task/${esc(t.id)}" title="用默认浏览器打开">↗</button>` : ""}
      <button class="close" data-act="close" title="关闭">×</button>
    </div>
    <div class="dt-cards">
      <div><label>最低 PMC 等级</label><b>${t.lv || "—"}</b></div>
      <div><label>商人等级</label><b>${traderLL ? esc(traderLL) : "—"}</b></div>
      <div><label>地图</label><b>${esc(mapTxt)}${taskPts(t).length ? `<i>${here ? `${here}/${taskPts(t).length}` : taskPts(t).length} 个点位</i>` : ""}</b></div>
    </div>
    ${t.d ? `<div class="desc">${esc(t.d)}</div>` : ""}
    ${objs.length ? `<div class="sec">目标</div>${objRows}` : ""}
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

// 外链统一出口：桌面版交给主进程用系统浏览器打开（应用内开新窗口会被 Cloudflare 卡成空白），
// 网页版退回 window.open。打开失败时把链接亮出来，避免「点了没反应」。
function openLink(url) {
  if (!url) return;
  if (window.atlas && window.atlas.openExternal) {
    Promise.resolve(window.atlas.openExternal(url)).then((ok) => {
      if (ok === false) window.alert("浏览器没有自动打开，请手动复制这个地址：\n\n" + url);
    }).catch(() => window.alert("浏览器没有自动打开，请手动复制这个地址：\n\n" + url));
    return;
  }
  window.open(url, "_blank", "noopener");
}

// 攻略：桌面版开应用内窗口（打游戏时放旁边对照），网页版退回新标签
function openGuide(url) {
  if (!url) return;
  if (window.atlas && window.atlas.openGuide) {
    Promise.resolve(window.atlas.openGuide(url)).then((ok) => {
      if (ok === false) openLink(url);
    }).catch(() => openLink(url));
    return;
  }
  window.open(url, "_blank", "noopener");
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
      if (act === "guide") {
        openGuide(b.dataset.url);
        return;
      }
      if (act === "wiki") {
        openLink(b.dataset.url);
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
  const row = document.querySelector(`tr[data-id="${id}"]`);
  document.querySelectorAll("tr.sel").forEach((r) => r.classList.remove("sel"));
  if (row) row.classList.add("sel");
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
  // 定位标记用「指南针」图标（白盘 + 深蓝环 + 红针），比原来的细白圈显眼得多，
  // 外圈带一圈呼吸光，切过去一眼就能找到
  pts.forEach((p) => L.marker(p, {
    icon: L.divIcon({
      className: "task-focus",
      html: `<div class="tf"><svg viewBox="0 0 40 40">
        <circle cx="20" cy="20" r="15.5" fill="#f7fbff" stroke="#1d3f7a" stroke-width="4.5"/>
        <circle cx="20" cy="20" r="10.5" fill="none" stroke="#1d3f7a" stroke-width="1.1" opacity=".5"/>
        <path d="M20 8.8 L23.8 21.4 L20 19 L16.2 21.4 Z" fill="#e0433a"/>
        <path d="M20 31.2 L16.2 18.6 L20 21 L23.8 18.6 Z" fill="#95a0b0"/>
      </svg></div>`,
      iconSize: [34, 34], iconAnchor: [17, 17],
    }),
    interactive: false, keyboard: false, zIndexOffset: 800,
  }).addTo(S.hlLayer));
  if (pts.length === 1) S.map.setView(pts[0], Math.max(3, S.map.getZoom()));
  else S.map.fitBounds(L.latLngBounds(pts).pad(0.4));
}

/* ---------------- 图例 ---------------- */
function renderLegend() {
  const el = document.getElementById("legend");
  if (!el) return;
  el.innerHTML = [["#c8aa64", "Kappa 任务"], ["#4ec9e0", "任务点位"], ["#5a636c", "已完成"], ["#f59e0b", "玩偶刷点"], ["#b284ff", "剧情点位"]]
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
      if (!r || !r.ok) tip("gamma 设置失败：关掉 HDR 或显卡颜色覆盖后重试", 5000);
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
  const gr = document.getElementById("goon-refresh");
  if (gr) gr.onclick = () => renderGoonPage(true);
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
  document.querySelectorAll("#hz-tabs button").forEach((b) => {
    b.onclick = () => setHzTab(b.dataset.tab);
  });

  // 左侧两个浮卡的折叠（状态记住）
  const FOLD_KEY = "atlas_fold_v1";
  const folds = (() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY) || "{}"); } catch { return {}; } })();
  const applyFold = (card, on) => {
    card.classList.toggle("folded", on);
    const b = card.querySelector(".fold");
    if (b) b.textContent = on ? "+" : "−";
  };
  [["live", "live-card", "live-fold"], ["layer", "layer-card", "layer-fold"], ["wish", "wish-card", "wish-fold"]].forEach(([key, cardId, btnId]) => {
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
      if (liveExpanded()) requestAnimationFrame(fitLiveListHeight);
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

/* ---------------- 物品用途（独立页面） ----------------
 * 「这件东西有啥用」纯查数据，不做截图识别：
 *   藏身处 —— 哪个设施哪一级要几个、是否必须战局内找到
 *   任务   —— 哪个任务要它、要几个
 * 默认只列「两边都要」的那批，那才是真正影响留不留的。
 */
function itemUseCard(x) {
  const done = S.done || new Set();
  const hz = S.hz || {};
  // 藏身处：当前建到第几级，该级及以下都算做好了，只有更高等级还缺
  const isHzDone = (h) => ((hz[h.id] || {}).lv || 0) >= h.l;
  const hzLive = x.hideout.filter((h) => !isHzDone(h));
  const tkLive = x.tasks.filter((t) => !(S.done && S.done.has(t.id)));
  const hzTotal = x.hideout.reduce((s, h) => s + (h.c || 0), 0);
  const tkTotal = x.tasks.reduce((s, t) => s + (t.c || 0), 0);
  const need = hzLive.reduce((s, h) => s + (h.c || 0), 0) + tkLive.reduce((s, t) => s + (t.c || 0), 0);
  const allTotal = hzTotal + tkTotal;
  const both = x.hideout.length && x.tasks.length;
  const icon = x.i ? `<img src="./${x.i}" alt="">` : "";
  const wished = S.wish && S.wish["item:" + x.id];

  const tagH = (h) =>
    `<span class="iu-tag${isHzDone(h) ? " done" : ""}">${esc(h.s)} <b>Lv.${h.l}</b> ×${h.c}${
      h.fir ? '<i class="fir">FIR</i>' : ""}</span>`;
  const tagT = (t) =>
    `<span class="iu-tag${(S.done && S.done.has(t.id)) ? " done" : ""}">${esc(t.t)}${
      t.c ? " ×" + t.c : ""}</span>`;
  // 标签太多会把卡片撑得很难看（卢布这种 25 处设施），超过 8 个折叠
  const tags = (arr, fmt) =>
    arr.slice(0, 8).map(fmt).join("") +
    (arr.length > 8 ? `<span class="iu-tag more">还有 ${arr.length - 8} 处</span>` : "");

  const hzRow = x.hideout.length
    ? `<div class="iu-row"><span class="iu-k">藏身处</span><div class="iu-tags">${tags(x.hideout, tagH)}</div></div>`
    : "";
  const tkRow = x.tasks.length
    ? `<div class="iu-row"><span class="iu-k">任务</span><div class="iu-tags">${tags(x.tasks, tagT)}</div></div>`
    : "";

  const badge = need > 0
    ? `<span class="iu-total" title="还需 ${need}，总共 ${allTotal}（已用掉 ${allTotal - need}）">还需 ${need.toLocaleString()}</span>`
    : `<span class="iu-total clear" title="这件东西的所有用途都已完成，可以处置">已不用留</span>`;
  const right = allTotal
    ? `共 ${allTotal.toLocaleString()}${allTotal - need > 0 ? ` · 已用 ${(allTotal - need).toLocaleString()}` : ""}`
    : "";

  return `<div class="iu-card${both ? " both" : ""}${need === 0 ? " all-done" : ""}">
    <div class="iu-h">${icon}<b class="craft-name" data-craft-id="${esc(x.id)}">${esc(x.n)}</b><button class="iu-wish${wished ? " on" : ""}" data-id="${x.id}" title="${wished ? "移出愿望单" : "加入愿望单（战局内可在右下角看）"}">${wished ? "★" : "☆"}</button>${badge}
      <span class="iu-cnt">${right}</span>
    </div>${hzRow}${tkRow}</div>`;
}

// 「还需多少」：跟藏身处等级、任务完成度实时对齐。onlyHideout=true 时只算藏身处（从藏身处加的愿望单走这个口径）
function itemNeedOf(x, onlyHideout) {
  const hz = S.hz || {};
  const done = S.done || new Set();
  const h = x.hideout.filter((y) => ((hz[y.id] || {}).lv || 0) < y.l).reduce((s, y) => s + (y.c || 0), 0);
  if (onlyHideout) return h;
  const t = x.tasks.filter((y) => !done.has(y.id)).reduce((s, y) => s + (y.c || 0), 0);
  return h + t;
}

/* ---------------- 愿望单 ----------------
 * 物品页点 ★ 加入，地图页右下常驻显示「还需多少」，战局里对照着搜。
 * 数量跟着任务完成度 / 藏身处等级走，跟物品页是同一套算法。
 */
function saveWish() {
  try { localStorage.setItem(WISH_KEY, JSON.stringify(S.wish)); } catch {}
}

function renderWishCard() {
  const card = document.getElementById("wish-card");
  const box = document.getElementById("wish-list");
  const cnt = document.getElementById("wish-count");
  if (!card || !box) return;
  const keys = Object.keys(S.wish || {});
  if (cnt) cnt.textContent = keys.length ? keys.length + " 项" : "";
  card.classList.toggle("hidden", keys.length === 0);
  if (!keys.length) { box.innerHTML = ""; return; }
  const uses = S.itemUses || {};

  const rows = keys.map((key) => {
    const v = S.wish[key];
    if (!v) return "";
    let name = "", icon = "", label = "", clear = false, tip = "";

    if (v.k === "hz") {
      // 行级：只追「这一行」要的个数，减掉这一行已经备的（同一件螺栓在不同设施各追各的）
      const st = S.hz[v.stId] || {};
      const have = (st.got || {})[v.key] || 0;
      const built = (st.lv || 0) >= (v.lv || 0);
      const need = Math.max(0, (v.c || 0) - have);
      name = v.name || "";
      icon = v.icon || "";
      if (built) { label = "已建完"; clear = true; }
      else if (need === 0) { label = "已备齐"; clear = true; }
      else label = "×" + need.toLocaleString();
      tip = `${v.st} Lv.${v.lv}：这一行需要 ${v.c} 个`;
    } else {
      const u = uses[v.itemId] || uses[key.slice(5)];
      if (!u) return "";
      name = u.n || "";
      icon = u.i || "";
      const need = itemNeedOf(u);
      label = need === 0 ? "够了" : "还需 " + need.toLocaleString();
      clear = need === 0;
      tip = "整件物品：藏身处 + 任务合计";
    }

    return `<div class="wish-item" title="${esc(tip)}">
      ${icon ? `<img src="./${icon}" alt="">` : ""}
      <span class="wn" data-name="${esc(name)}" title="${esc(name)}">${esc(name)}${
        v.k === "hz" ? `<span class="wst"> · ${esc(v.st)}</span>` : ""}</span>
      <span class="wq${clear ? " clear" : ""}">${label}</span>
      <button class="wdel" data-key="${esc(key)}" title="移出愿望单">×</button>
    </div>`;
  }).join("");
  box.innerHTML = rows || '<div class="wish-empty">里面的东西都够了</div>';
}

function toggleWish(key, meta) {
  if (S.wish[key]) delete S.wish[key];
  else S.wish[key] = meta || { k: "item" };
  saveWish();
  renderWishCard();
  renderItemsView();
}

// 一次性事件：物品页星标 + 愿望单里删除/跳转
function bindWishEvents() {
  const wbox = document.getElementById("wish-list");
  if (wbox && !wbox.dataset.bound) {
    wbox.dataset.bound = "1";
    wbox.addEventListener("click", (e) => {
      const del = e.target.closest(".wdel");
      if (del) { toggleWish(del.dataset.key); return; }
      const nm = e.target.closest(".wn");
      if (nm) {
        setView("items");
        const inp = document.getElementById("items-q");
        if (inp) { inp.value = nm.dataset.name || ""; renderItemsView(); }
      }
    });
  }
  const ibox = document.getElementById("items-body");
  if (ibox && !ibox.dataset.wishBound) {
    ibox.dataset.wishBound = "1";
    ibox.addEventListener("click", (e) => {
      const b = e.target.closest(".iu-wish");
      if (!b) return;
      e.stopPropagation();
      toggleWish("item:" + b.dataset.id, { k: "item", itemId: b.dataset.id });   // 物品页加的是整件
    });
  }
}

function renderItemsView() {
  const box = document.getElementById("items-body");
  if (!box) return;
  const inp = document.getElementById("items-q");
  if (inp && !inp.dataset.bound) {
    inp.dataset.bound = "1";
    inp.oninput = () => renderIuView();
    inp.onkeydown = (e) => { if (e.key === "Escape") { inp.value = ""; S.kpDetail = null; renderIuView(); } };
  }
  const chips = document.getElementById("items-chips");
  if (chips && !chips.dataset.bound) {
    chips.dataset.bound = "1";
    chips.querySelectorAll("button").forEach((b) => {
      b.onclick = () => {
        S.iuFilter = b.dataset.f;
        chips.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x === b));
        renderItemsView();
      };
    });
  }
  const f = S.iuFilter || "all";
  const kw = ((inp && inp.value) || "").trim().toLowerCase();
  const all = Object.entries(S.itemUses || {}).map(([id, v]) => ({ id, ...v }));
  const kindOf = (x) => {
    const hz = x.hideout.length > 0, tk = x.tasks.length > 0;
    return hz && tk ? "both" : hz ? "hz" : "tk";
  };
  // chip 上的数字按全量统计，不随搜索变化
  if (chips) {
    const cnt = { all: all.length, both: 0, hz: 0, tk: 0 };
    all.forEach((x) => { cnt[kindOf(x)]++; });
    const label = { all: "全部", both: "两边都要", hz: "仅藏身处", tk: "仅任务" };
    chips.querySelectorAll("button").forEach((b) => {
      b.textContent = `${label[b.dataset.f]} ${cnt[b.dataset.f]}`;
      b.classList.toggle("on", b.dataset.f === f);
    });
  }

  // 默认「全部」——不再偷偷藏掉大半个库（曾经只列 63 条，剩下 410 条搜都搜不明白）
  let list = all;
  if (f !== "all") list = list.filter((x) => kindOf(x) === f);
  if (kw) list = list.filter((x) => (x.n || "").toLowerCase().includes(kw));

  // 排序：货币垫底 → 还需多的优先 → 已经不用留的沉底 → 用途条数多的优先
  const MONEY = new Set(["卢布", "美元", "欧元"]);
  list.sort((a, b) => {
    const am = MONEY.has(a.n) ? 1 : 0, bm = MONEY.has(b.n) ? 1 : 0;
    if (am !== bm) return am - bm;
    const na = itemNeedOf(a), nb = itemNeedOf(b);
    if ((na === 0) !== (nb === 0)) return na === 0 ? 1 : -1;
    if (na !== nb) return nb - na;
    return (b.hideout.length + b.tasks.length) - (a.hideout.length + a.tasks.length);
  });

  const CAP = 200;
  const stat = document.getElementById("items-stat");
  if (stat) {
    stat.textContent = kw
      ? `匹配 ${list.length} 种`
      : `共 ${all.length} 种 · 当前筛选 ${list.length} 种${list.length > CAP ? `（显示前 ${CAP}）` : ""}`;
  }
  if (!list.length) { box.innerHTML = '<div class="iu-empty">没有匹配的物品</div>'; return; }
  let html = list.slice(0, CAP).map(itemUseCard).join("");
  if (list.length > CAP) html += `<div class="iu-empty">还有 ${list.length - CAP} 种，换个筛选或搜索关键词</div>`;
  box.innerHTML = html;
  markCraftables(box);
}

/* ---------------- 要不要留（物品页子分类） ----------------
 * 判定只看三样东西，全部本地算：
 *   1) 你的进度：已完成任务 / 已建藏身处等级 —— 和「用途总览」同一套口径
 *   2) 四类用途：任务要、藏身处要、配方能做、商人能换（crafts / barters 烘焙进 keep.json）
 *   3) 跳蚤价：卖不卖得掉、多少级才能挂
 */
let KEEP_P = null;
let PRICE_AT = 0;        // 当前价格数据的生成时间（毫秒）
let KPRICE_BUSY = false; // 正在刷新价格的标记
function _kpPush(m, k, v) { if (!m.has(k)) m.set(k, []); m.get(k).push(v); }

function buildKeepIndex(k) {
  const idx = { craftIn: new Map(), craftOut: new Map(), barterIn: new Map(), barterOut: new Map() };
  (k.crafts || []).forEach((c) => {
    _kpPush(idx.craftOut, c.p, c);
    (c.ing || []).forEach((x) => _kpPush(idx.craftIn, x[0], c));
  });
  (k.barters || []).forEach((b) => {
    _kpPush(idx.barterOut, b.off, b);
    (b.req || []).forEach((x) => _kpPush(idx.barterIn, x[0], b));
  });
  k.idx = idx;
  return k;
}

function ensureKeep() {
  if (S.keep) return Promise.resolve(S.keep);
  if (!KEEP_P) {
    KEEP_P = fetch("./data/keep.json").then((r) => r.json())
      .then((k) => {
        S.keep = buildKeepIndex(k);
        if (k.price_at) PRICE_AT = k.price_at;
        loadLivePrices();          // 桌面版：有本地缓存就用最新的
        return S.keep;
      })
      .catch(() => { KEEP_P = null; return null; });
  }
  return KEEP_P;
}

// 把一份价格表合并进当前数据（桌面版主进程推来的，或手动刷新的结果）
function applyPrices(p) {
  if (!p || !p.price || !S.keep) return;
  Object.assign(S.keep.price, p.price);
  PRICE_AT = p.at || PRICE_AT;
  if (S.view === "items") renderKeepView();
}

// 桌面版才有：读本地价格缓存 + 订阅主进程推送。网页版靠 cron 刷 keep.json，这里什么都不做。
function loadLivePrices() {
  if (!(window.atlas && typeof window.atlas.getPrices === "function")) return;
  window.atlas.getPrices().then((p) => { if (p && p.at) applyPrices(p); }).catch(() => {});
  if (typeof window.atlas.onPrices === "function") {
    window.atlas.onPrices((p) => applyPrices(p));
  }
}

function fmtAge(ts) {
  if (!ts) return "随安装包";
  const m = Math.floor((Date.now() - ts) / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return m + " 分钟前";
  const h = Math.floor(m / 60);
  if (h < 24) return h + " 小时前";
  return Math.floor(h / 24) + " 天前";
}

const KP = () => S.keep || { names: {}, price: {}, stations: {}, traders: {}, idx: { craftIn: new Map(), craftOut: new Map(), barterIn: new Map(), barterOut: new Map() } };
const knm = (id) => ((KP().names || {})[id] || [id])[0];
const kic = (id) => ((KP().names || {})[id] || [, ""])[1] || "";
const kpr = (id) => (KP().price || {})[id] || [0, 0, 0, -1, 0];
const kst = (id) => ((KP().stations || {})[id] || ["藏身处"])[0];
const ksi = (id) => ((KP().stations || {})[id] || [, ""])[1] || "";
// 商人叫法跟任务页头像条保持一致（英文全名截断成 "Mechan" 没人认）
const KP_TRADER_CN = {
  Prapor: "俄商", Therapist: "医生", Skier: "滑雪", Peacekeeper: "美商",
  Mechanic: "机械师", Ragman: "布商", Jaeger: "猎人", Fence: "黑商",
  Lightkeeper: "灯塔", Taran: "塔兰", Kerman: "克曼", Voevoda: "沃耶沃达",
  幸存者: "幸存者", 无线电台: "无线电台", "BTR司机": "BTR", 竞技场裁判: "竞技场",
};
const ktr = (id) => (KP().traders || {})[id] || "商人";
const ktrCn = (id) => KP_TRADER_CN[ktr(id)] || ktr(id);
// 物品图标；没有就留一个灰占位块，别出现破图
const kimg = (id, cls) => {
  const ic = kic(id);
  return ic ? `<img class="${cls || "kp-i"}" src="./${ic}" alt="" loading="lazy">`
            : `<span class="${cls || "kp-i"} kp-i-ph"></span>`;
};
// 商人头像；加载失败退回首字母方块
const kav = (id) => {
  const nm = ktrCn(id);
  return `<span class="kp-av" title="${esc(ktr(id))}"><i>${esc(nm.slice(0, 1))}</i>` +
         `<img src="./traders/${id}.webp" alt="" onerror="this.remove()"></span>`;
};
// 设施图标
const kstImg = (id) => {
  const ic = ksi(id);
  return ic ? `<img class="kp-i" src="./${ic}" alt="">` : "";
};
const fmtRub = (v) => (v ? v.toLocaleString() + " ₽" : "—");
function fmtDur(s) {
  if (!s) return "";
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  if (h && m) return `${h}小时${m}分`;
  if (h) return `${h}小时`;
  return `${m}分`;
}

// 和「用途总览」同一口径：已建等级及以下算完成，已完成任务不再计
function keepNeed(id) {
  const u = (S.itemUses || {})[id];
  if (!u) return { hz: 0, tk: 0, hzTotal: 0, tkTotal: 0, hzLive: [], tkLive: [], hideout: [], tasks: [] };
  const hz = S.hz || {}, done = S.done || new Set();
  const isHzDone = (h) => ((hz[h.id] || {}).lv || 0) >= h.l;
  const hzLive = u.hideout.filter((h) => !isHzDone(h));
  const tkLive = u.tasks.filter((t) => !done.has(t.id));
  return {
    hz: hzLive.reduce((s, h) => s + (h.c || 0), 0),
    tk: tkLive.reduce((s, t) => s + (t.c || 0), 0),
    hzTotal: u.hideout.reduce((s, h) => s + (h.c || 0), 0),
    tkTotal: u.tasks.reduce((s, t) => s + (t.c || 0), 0),
    hzLive, tkLive, hideout: u.hideout, tasks: u.tasks,
  };
}

function verdictOf(id) {
  const n = keepNeed(id), idx = KP().idx;
  const total = n.hz + n.tk;
  const ci = (idx.craftIn.get(id) || []).length;
  const co = (idx.craftOut.get(id) || []).length;
  const bi = (idx.barterIn.get(id) || []).length;
  const bo = (idx.barterOut.get(id) || []).length;
  if (total > 0) {
    const parts = [];
    if (n.tk) parts.push(`任务还要 ${n.tk}`);
    if (n.hz) parts.push(`藏身处还要 ${n.hz}`);
    return { t: "建议留下", c: "keep", why: parts.join("，") + `（共 ${total} 个）` };
  }
  if (ci || bi) {
    const w = [];
    if (ci) w.push(`${ci} 条配方拿它当材料`);
    if (bi) w.push(`${bi} 个商人兑换要它`);
    return { t: "看你自己", c: "meh", why: "眼下不缺，但" + w.join("，") };
  }
  if (co || bo) {
    const w = [];
    if (co) w.push("藏身处能搓出来");
    if (bo) w.push(`商人能换到（${bo} 处）`);
    return { t: "看你自己", c: "meh", why: "眼下不缺，而且" + w.join("，") };
  }
  const p = kpr(id);
  return { t: "可以卖掉", c: "sell", why: p[0]
    ? `没有任务、藏身处、配方或兑换用途，跳蚤均价 ${fmtRub(p[0])}`
    : "没有任何用途数据" };
}

function keepRow(id) {
  const v = verdictOf(id), n = keepNeed(id), total = n.hz + n.tk;
  const ic = kic(id);
  return `<div class="kp-row" data-kp="${id}">
    ${ic ? `<img src="./${ic}" alt="">` : '<span class="kp-noic"></span>'}
    <b class="craft-name" data-craft-id="${esc(id)}">${esc(knm(id))}</b>
    <span class="kp-badge ${v.c}">${v.t}</span>
    <span class="kp-need">${total ? "还需 " + total : ""}</span>
    <span class="kp-arrow">▸</span></div>`;
}

function keepDetailHtml(id) {
  const v = verdictOf(id), n = keepNeed(id), idx = KP().idx, p = kpr(id);
  const ic = kic(id);
  const wished = S.wish && S.wish["item:" + id];
  const done = S.done || new Set(), hzS = S.hz || {};
  const firmark = '<i class="fir">战局内</i>';

  const sec = (title, cnt, body) =>
    `<div class="kp-sec"><span>${title}</span>${cnt != null ? `<b>${cnt}</b>` : ""}</div>${body}`;

  const taskRows = n.tasks.length
    ? n.tasks.map((t) => `<div class="kp-li kp-task${done.has(t.id) ? " off" : ""}" data-task="${t.id}" title="点一下跳到这个任务">
        <span class="kp-l">${t.tr ? kav(t.tr) : ""}<em>${esc(t.t)}</em></span>
        <span class="kp-go">详情 ↗</span><b>×${t.c}</b></div>`).join("")
    : '<div class="kp-li none">没有任务要它</div>';

  const hzRows = n.hideout.length
    ? n.hideout.map((h) => {
        const built = ((hzS[h.id] || {}).lv || 0) >= h.l;
        return `<div class="kp-li${built ? " off" : ""}"><span class="kp-l">${kstImg(h.id)}<em>${esc(h.s)} Lv.${h.l}</em></span><b>×${h.c}${h.fir ? firmark : ""}</b></div>`;
      }).join("")
    : '<div class="kp-li none">藏身处不需要它</div>';

  const craftOut = idx.craftOut.get(id) || [];
  const craftRows = craftOut.length
    ? craftOut.map((c) => `<div class="kp-li"><span class="kp-l">${kstImg(c.st)}<em>${esc(kst(c.st))} Lv.${c.lv}</em><span class="kp-dim">· ${fmtDur(c.t)}</span></span><b>×${c.pc}</b></div>
        <div class="kp-ing">${(c.ing || []).map((x) => `<span class="kp-mat">${kimg(x[0], "kp-it")}${esc(knm(x[0]))}${x[2] ? '<i class="kp-tool">工具</i>' : ""} ×${x[1]}</span>`).join("")}</div>`).join("")
    : "";

  const craftIn = idx.craftIn.get(id) || [];
  const prodRows = craftIn.length
    ? craftIn.map((c) => `<div class="kp-li"><span class="kp-l">${kstImg(c.st)}<em>${esc(kst(c.st))} Lv.${c.lv}</em><span class="kp-dim">→</span>${kimg(c.p)}<em>${esc(knm(c.p))} ×${c.pc}</em></span><b>用它 ×${((c.ing || []).find((x) => x[0] === id) || [, 1])[1]}</b></div>`).join("")
    : "";

  const barterOut = idx.barterOut.get(id) || [];
  const barterIn = idx.barterIn.get(id) || [];
  const buyRow = (b) => `<div class="kp-li"><span class="kp-l">${kav(b.tr)}<em>${esc(ktrCn(b.tr))} Lv.${b.lv}</em><span class="kp-dim">换</span>${kimg(b.off)}<em>${esc(knm(b.off))} ×${b.oc}</em></span></div>
    <div class="kp-ing">${(b.req || []).map((x) => `<span class="kp-mat">${kimg(x[0], "kp-it")}${esc(knm(x[0]))} ×${x[1]}</span>`).join("")}</div>`;
  const matRow = (b) => `<div class="kp-li"><span class="kp-l">${kav(b.tr)}<em>${esc(ktrCn(b.tr))} Lv.${b.lv}</em><span class="kp-dim">→</span>${kimg(b.off)}<em>${esc(knm(b.off))} ×${b.oc}</em></span><b>用它 ×${((b.req || []).find((x) => x[0] === id) || [, 1])[1]}</b></div>`;
  const barterRows = [...barterOut.map(buyRow), ...barterIn.map(matRow)].join("");

  return `<div class="kp-detail">
    <button class="kp-back" id="kp-back">← 回到结果</button>
    <div class="kp-top">
      ${ic ? `<img class="kp-icon" src="./${ic}" alt="">` : ""}
      <div class="kp-title"><b class="craft-name" data-craft-id="${esc(id)}">${esc(knm(id))}</b><span class="kp-why">${v.why}</span></div>
      <span class="kp-verdict ${v.c}">${v.t}</span>
      <button class="iu-wish${wished ? " on" : ""}" data-kpwish="${id}" title="${wished ? "移出愿望单" : "加入愿望单"}">${wished ? "★" : "☆"}</button>
    </div>
    <div class="kp-age">
      <span>跳蚤价 · 更新于 ${fmtAge(PRICE_AT)}${S.kpPriceErr ? ` · <i class="kp-err">${esc(S.kpPriceErr)}</i>` : ""}</span>
      ${(window.atlas && typeof window.atlas.refreshPrices === "function")
        ? `<button id="kp-refresh"${KPRICE_BUSY ? " disabled" : ""}>${KPRICE_BUSY ? "刷新中…" : "刷新价格"}</button>`
        : ""}
    </div>
    <div class="kp-price">
      <div><span>跳蚤均价</span><b>${fmtRub(p[0])}</b></div>
      <div><span>最低挂单</span><b>${fmtRub(p[1])}</b></div>
      <div><span>挂单数</span><b>${p[2] ? p[2].toLocaleString() : "—"}</b></div>
      <div><span>等级门槛</span><b>${p[3] < 0 ? "—" : p[3] === 0 ? "不限" : "跳蚤 " + p[3] + " 级"}</b></div>
      <div><span>手册基准</span><b>${fmtRub(p[4])}</b></div>
    </div>
    ${sec("任务需要", n.tkTotal ? n.tkTotal : 0, taskRows)}
    ${sec("藏身处需要", n.hzTotal ? n.hzTotal : 0, hzRows)}
    ${craftOut.length ? sec("可制作（能搓出来）", null, craftRows) : ""}
    ${craftIn.length ? sec("可生产（拿它当材料）", null, prodRows) : ""}
    ${barterRows ? sec("可兑换", null, barterRows) : ""}
    <div class="kp-foot">任务和藏身处按你当前的进度算：已完成的任务、已建到的等级都不再计入。</div>
  </div>`;
}

function renderKeepView() {
  const box = document.getElementById("keep-body");
  if (!box) return;
  const inp = document.getElementById("items-q");
  const kw = ((inp && inp.value) || "").trim().toLowerCase();
  if (!S.keep) {
    box.innerHTML = '<div class="iu-empty">正在载入价格与配方数据…</div>';
    ensureKeep().then(() => renderKeepView());
    return;
  }
  const detailId = S.kpDetail;
  if (detailId) { box.innerHTML = keepDetailHtml(detailId); bindKeepDetail(box); markCraftables(box); return; }

  let rows;
  if (kw) {
    const names = KP().names || {};
    const hit = [];
    for (const id in names) if ((names[id][0] || "").toLowerCase().includes(kw)) hit.push(id);
    // 还需留的排前面，其次按需求数、价格
    hit.sort((a, b) => {
      const va = keepNeed(a), vb = keepNeed(b);
      const na = va.hz + va.tk, nb = vb.hz + vb.tk;
      if ((na === 0) !== (nb === 0)) return na === 0 ? 1 : -1;
      if (na !== nb) return nb - na;
      return (kpr(b)[0] || 0) - (kpr(a)[0] || 0);
    });
    rows = hit.slice(0, 60).map(keepRow).join("") ||
      '<div class="iu-empty">没有匹配的物品</div>';
    const stat = document.getElementById("items-stat");
    if (stat) stat.textContent = `匹配 ${hit.length} 种${hit.length > 60 ? "（显示前 60）" : ""}`;
  } else {
    // 没输入就给「最该留的」：按还需数量排；货币不参与（卢布需求量上千万，纯噪音）
    const MONEY = new Set(["卢布", "美元", "欧元"]);
    const all = Object.keys(S.itemUses || {})
      .filter((id) => !MONEY.has((S.itemUses[id] || {}).n))
      .map((id) => ({ id, ...keepNeed(id) }));
    all.sort((a, b) => (b.hz + b.tk) - (a.hz + a.tk));
    rows = all.filter((x) => x.hz + x.tk > 0).slice(0, 40).map((x) => keepRow(x.id)).join("") ||
      '<div class="iu-empty">你的仓库已经不需要留任何东西了</div>';
    const stat = document.getElementById("items-stat");
    if (stat) stat.textContent = "还没搜东西 · 下面是当前最该留的 40 种";
  }
  box.innerHTML = rows;
  markCraftables(box);

  box.querySelectorAll(".kp-row").forEach((r) => {
    r.onclick = () => { S.kpDetail = r.dataset.kp; renderKeepView(); };
  });
  box.querySelectorAll("[data-kpwish]").forEach(() => {});
}

function bindKeepDetail(box) {
  const back = box.querySelector("#kp-back");
  if (back) back.onclick = () => { S.kpDetail = null; renderKeepView(); };
  const w = box.querySelector("[data-kpwish]");
  if (w) w.onclick = (e) => {
    e.stopPropagation();
    toggleWish("item:" + w.dataset.kpwish, { k: "item", itemId: w.dataset.kpwish });
    renderKeepView();
  };
  const rf = box.querySelector("#kp-refresh");
  if (rf) rf.onclick = async (e) => {
    e.stopPropagation();
    if (KPRICE_BUSY) return;
    KPRICE_BUSY = true; S.kpPriceErr = ""; renderKeepView();
    try {
      const r = await window.atlas.refreshPrices();
      if (r && r.ok) applyPrices({ price: r.price, at: r.at });
      else S.kpPriceErr = (r && r.error) || "刷新失败";
    } catch (err) {
      S.kpPriceErr = String((err && err.message) || err);
    }
    KPRICE_BUSY = false;
    renderKeepView();
  };
  // 任务行：点一下跳到任务页并展开这个任务的详情
  box.querySelectorAll(".kp-task").forEach((row) => {
    row.onclick = () => {
      const tid = row.dataset.task;
      if (!tid) return;
      S.kpDetail = null;                 // 返回物品页时停在结果列表，不用再看旧详情
      setView("tasks");
      setTimeout(() => {
        try { showTaskDetail(tid); } catch (e) { /* 任务页没渲染好就算了，别弹错 */ }
      }, 100);
    };
  });
}

// 子分类切换：用途总览 / 要不要留
function renderIuView() {
  const tab = S.iuTab || "uses";
  const uses = document.getElementById("items-body");
  const keep = document.getElementById("keep-body");
  const chips = document.getElementById("items-chips");
  const inp = document.getElementById("items-q");
  const title = document.querySelector("#items-view .iu-head h2");
  const sub = document.querySelector("#items-view .iu-head p");
  const tabs = document.getElementById("iu-tabs");
  if (tabs && !tabs.dataset.bound) {
    tabs.dataset.bound = "1";
    tabs.querySelectorAll("button").forEach((b) => {
      b.onclick = () => {
        S.iuTab = b.dataset.tab;
        S.kpDetail = null;
        if (inp) inp.value = "";
        renderIuView();
      };
    });
  }
  if (tabs) tabs.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
  const isKeep = tab === "keep";
  if (uses) uses.classList.toggle("hidden", isKeep);
  if (keep) keep.classList.toggle("hidden", !isKeep);
  if (chips) chips.classList.toggle("hidden", isKeep);
  if (inp) inp.placeholder = isKeep
    ? "搜一个刚捡到的物品，例如：电线 / 螺栓 / 显卡…"
    : "搜索物品名，例如：电源线 / 螺栓 / 6L31…";
  if (title) title.textContent = isKeep ? "要不要留" : "物品用途";
  if (sub) sub.textContent = isKeep
    ? "捡到不知道有没有用？查任务、藏身处、生产与兑换，再决定留还是卖"
    : "搜一件东西，看它是哪个设施升级的材料、又被哪些任务要";
  if (isKeep) {
    if (inp && !inp.dataset.kpBound) {
      inp.dataset.kpBound = "1";
    }
    renderKeepView();
  } else {
    renderItemsView();
  }
}

window.renderIuView = renderIuView;
window.renderItemsView = renderItemsView;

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

// 转生：一键清空 Atlas 本地全部进度（任务完成/进行中 + 剧情勾选/分支 + 藏身处建造）。
// 只清本地记录，游戏内数据不受影响。剧情页没有单独的勾选重置入口，就靠这一个。
window.atlasResetAll = () => {
  window.atlasResetTasks();
  S.slDone = new Set();
  S.slBranch = {};
  try { localStorage.setItem(SL_DONE_KEY, "[]"); } catch {}
  try { localStorage.setItem("atlas_story_branch_v1", "{}"); } catch {}
  S.hz = {};
  try { localStorage.setItem(HZ_KEY, "{}"); } catch {}
  updateProgress();
  renderHideout();
  if (S.view === "story") renderStoryView();
  window.dispatchEvent(new Event("atlas-tasks-reset"));
  return true;
};
/* ---------------- 自动更新 ----------------
 * 交互（主公定的）：右上角 ↻，有新版本时图标右上角亮绿点；
 * 点一下**不更新**，只弹窗看这次更新了什么，再点「确定更新」才动手。
 */
const UPD_KEY = "atlas_update_v1";
const UPD_LASTVER = "atlas_last_version";   // 上次启动时的版本号，用来在升级后提示一句
const UPD_TTL = 6 * 3600 * 1000;
let updInfo = null;

function updCached() {
  try { return JSON.parse(localStorage.getItem(UPD_KEY) || "null"); } catch (e) { return null; }
}

function updDot(info) {
  const btn = document.getElementById("btn-update");
  const dot = btn && btn.querySelector(".dot");
  if (!dot) return;
  const has = !!(info && info.ok && info.hasUpdate);
  dot.classList.toggle("on", has);
  btn.title = has ? "有新版本 v" + info.latest + "（点击查看）" : "检查更新";
}

function updSize(n) {
  if (!n) return "?";
  return n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.round(n / 1024) + " KB";
}

// 极简 markdown：## 标题 / - 列表 / **粗体** / `代码`，其余原样（先转义，避免 release 说明里的尖括号被当标签）
function updMd(src) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return String(src || "").split(/\r?\n/).map((raw) => {
    let t = esc(raw).trim();
    if (!t) return "";
    if (/^#{2,4}\s+/.test(t)) return "<h4>" + t.replace(/^#{2,4}\s+/, "") + "</h4>";
    const isLi = /^[-*]\s+/.test(t);
    if (isLi) t = t.replace(/^[-*]\s+/, "");
    t = t.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
    return isLi ? '<span class="li">· ' + t + "</span>" : t;
  }).join("\n");
}

function updOpenPanel(info) {
  updInfo = info;
  const $ = (id) => document.getElementById(id);
  $("upd-ver").textContent = "v" + (info.current || "?") + " → v" + (info.latest || "?");
  $("upd-title").textContent = "发现新版本 v" + (info.latest || "");
  $("upd-notes").innerHTML = updMd(info.notes) || "<i>这个版本没写更新说明</i>";
  $("upd-go").classList.remove("hidden");
  $("upd-cancel").classList.remove("hidden");
  $("upd-go").disabled = false;
  $("upd-cancel").disabled = false;
  $("upd-page").classList.add("hidden");
  $("upd-progress").classList.add("hidden");
  $("upd-err").classList.add("hidden");
  $("upd-fill").style.width = "0%";
  $("upd-stat").textContent = "";
  $("update-pop").classList.remove("hidden");
}

function updProgress(p) {
  const $ = (id) => document.getElementById(id);
  $("upd-progress").classList.remove("hidden");
  if (p.phase === "download") {
    const pct = p.total ? Math.min(100, Math.round((p.got / p.total) * 100)) : 0;
    $("upd-fill").style.width = pct + "%";
    $("upd-stat").textContent = "正在下载 " + updSize(p.got) + " / " + updSize(p.total) + "（" + pct + "%）";
  } else if (p.phase === "extract") {
    $("upd-fill").style.width = "100%";
    $("upd-stat").textContent = "正在解压安装包…";
  } else if (p.phase === "apply") {
    $("upd-fill").style.width = "100%";
    $("upd-stat").textContent = "校验通过，正在替换文件并重启…";
    document.getElementById("upd-go").classList.add("hidden");
    document.getElementById("upd-cancel").classList.add("hidden");
  }
}

// 当前实际版本号（问主进程要一次，缓存住）：缓存里存的是「上次查的时候」的版本，
// 刚升级完那几分钟它会比真实版本旧，光看时间戳就会误判成「还有新版本」。
let UPD_CUR = null;
async function updCurrentVersion() {
  if (UPD_CUR) return UPD_CUR;
  try {
    if (window.atlas && window.atlas.getEnv) {
      const e = await window.atlas.getEnv();
      if (e && e.appVersion) UPD_CUR = String(e.appVersion);
    }
  } catch (err) { /* 拿不到就不做这项校验，退回按时间戳缓存 */ }
  return UPD_CUR;
}

function updCacheStaleVersion(c) {
  const cached = c && c.info && c.info.current;
  return !!(cached && UPD_CUR && String(cached) !== String(UPD_CUR));
}

async function updCheck(force) {
  if (!(window.atlas && window.atlas.checkUpdate)) return null;
  await updCurrentVersion();
  const c = updCached();
  if (!force && c && !updCacheStaleVersion(c) && Date.now() - c.ts < UPD_TTL) {
    updDot(c.info); return c.info;
  }
  try {
    const info = await window.atlas.checkUpdate();
    try { localStorage.setItem(UPD_KEY, JSON.stringify({ ts: Date.now(), info })); } catch (e) {}
    updDot(info);
    // 更新成功后第一次启动：告诉用户「已经升上来了」，不然只有版本号悄悄变了
    try {
      const cur = info && info.current;
      const last = localStorage.getItem(UPD_LASTVER);
      if (cur) {
        if (last && last !== cur) tip("已更新到 v" + cur, 4500);
        localStorage.setItem(UPD_LASTVER, cur);
      }
    } catch (e) {}
    return info || null;
  } catch (e) { return null; }
}

async function updOnClick() {
  const pop = document.getElementById("update-pop");
  if (pop && !pop.classList.contains("hidden")) { pop.classList.add("hidden"); return; }
  // 缓存超过 30 分钟就重新查：避免拿几小时前的 old 数据去装一个已经过期的版本
  const c = updCached();
  let info = c && c.info;
  if (!c || !c.ts || Date.now() - c.ts > 5 * 60 * 1000) info = await updCheck(true);
  if (!info || !info.ok) { tip("检查更新失败，可能是网络不通；可以直接去发布页下载", 4200); return; }
  if (!info.hasUpdate) { tip("已是最新版本 v" + info.current, 3000); return; }
  if (!info.asset) { tip("新版本没有可用的安装包，请到发布页手动下载", 4200); return; }
  updOpenPanel(info);
}

async function updInstall() {
  if (!updInfo || !(window.atlas && window.atlas.installUpdate)) return;
  const $ = (id) => document.getElementById(id);
  $("upd-go").disabled = true;
  $("upd-cancel").disabled = true;
  $("upd-err").classList.add("hidden");
  $("upd-progress").classList.remove("hidden");
  $("upd-stat").textContent = "准备下载…";
  const r = await window.atlas.installUpdate({
    asset: updInfo.asset, sha256: updInfo.sha256, latest: updInfo.latest,
  });
  if (!r || !r.ok) {
    $("upd-go").disabled = false;
    $("upd-cancel").disabled = false;
    $("upd-err").textContent = "更新失败：" + ((r && r.error) || "未知错误");
    $("upd-err").classList.remove("hidden");
    $("upd-page").classList.remove("hidden");
  }
}

function initUpdate() {
  const btn = document.getElementById("btn-update");
  if (!btn) return;
  if (!(window.atlas && window.atlas.checkUpdate)) return;   // 网页版没有更新入口
  btn.classList.remove("hidden");
  btn.addEventListener("click", (e) => { e.stopPropagation(); updOnClick(); });
  document.getElementById("upd-cancel").addEventListener("click", () =>
    document.getElementById("update-pop").classList.add("hidden"));
  document.getElementById("upd-go").addEventListener("click", updInstall);
  document.getElementById("upd-page").addEventListener("click", () => {
    const u = (updInfo && updInfo.htmlUrl) ||
      "https://github.com/zwhuang89725-rgb/tarkov-atlas/releases/latest";
    if (window.atlas.openUpdatePage) window.atlas.openUpdatePage(u);
    else window.open(u, "_blank");
  });
  if (window.atlas.onUpdateProgress) window.atlas.onUpdateProgress(updProgress);
  document.addEventListener("click", (e) => {
    const pop = document.getElementById("update-pop");
    if (!pop || pop.classList.contains("hidden")) return;
    if (pop.contains(e.target) || e.target.closest("#btn-update")) return;
    pop.classList.add("hidden");
  });
  // 启动就查一次：缓存只挡 10 分钟内的重复查询，否则「刚发的新版本」会被 6 小时缓存藏起来
  // 另外：缓存里的版本号跟当前实际版本不一致（刚升级完）时必须重查，否则会一直显示绿点
  setTimeout(async () => {
    await updCurrentVersion();
    const c0 = updCached();
    if (!c0 || !c0.ts || updCacheStaleVersion(c0) || Date.now() - c0.ts > 10 * 60 * 1000) updCheck(true);
    else updDot(c0.info);
  }, 3000);
  setInterval(() => updCheck(true), UPD_TTL);
}

window.atlasTip = tip;
// 自检入口：远程用 --eval 调这些断言更新流程，不用手点
// demo() 用假数据把「有新版本」的界面画出来，只做预览，不会下载任何东西
window.atlasUpdate = {
  check: (f) => updCheck(f),
  panel: (i) => updOpenPanel(i),
  dot: (i) => updDot(i),
  demo: () => {
    updDot({ ok: true, hasUpdate: true, latest: "1.5.0" });
    updOpenPanel({
      ok: true, current: "1.4.0", latest: "1.5.0", hasUpdate: true,
      htmlUrl: "https://github.com/zwhuang89725-rgb/tarkov-atlas/releases/latest",
      asset: { name: "TarkovAtlas-1.5.0-win32-x64.zip", size: 115694111, url: "https://github.com/a/b.zip" },
      sha256: "f2f1",
      notes: "## 新增\n- **物品用途页**：搜一件东西，看它是哪个设施的材料、又被哪些任务要\n- **愿望单**：战局内右下角常驻对照，按「这一行」计数\n\n## 修正\n- 撤离点全面对账，删掉 12 条已移除的老点位\n- 补齐灯塔 `通往军事基地的载具撤离点`（第七个黑车点）",
    });
    return "demo";
  },
};
window.openDrawer = openDrawer;
window.setView = setView;
window.renderHideout = renderHideout;
window.renderTasksView = renderTasksView;
window.showTaskDetail = showTaskDetail;
window.closeDrawer = closeDrawer;
window.setDrawerTab = setDrawerTab;

boot().catch((e) => { console.error(e); tip("载入失败：" + e.message, 8000); });
