# BTR 追踪（已下架）

2026-12-06 做了、当天按主公要求撤掉。功能本身可用，但**呈现方式被否**
（右下角小卡片，混在 145 个图层图标里看不见；跟三狗追踪当初做成地图小浮卡同一个毛病）。
真要捡回来，建议直接做**顶部导航的独立页面**：全屏只留底图 + BTR 路线，其他图层全收。

## 当初的实现方式（不留数据也能重建）

BTR 在游戏里是**确定性**的：固定路线、每站固定停留、到站时刻固定、循环跑。
所以只要知道「战局剩余秒数」，就能按时刻表插值出位置——不读内存、不需要玩家上报。

- 站点坐标：用我们自己的 `markers/<map>.json` 的 `btrStops`（tarkov.dev 数据）
- 到站时刻：`{stopId, arrive, depart}`，**全部是剩余秒数**（arrive > depart，随倒计时递减）
- 位置：`stop`（停站）→ `move`（两站之间按 p 插值）→ `spawn`（出库驶向首站）→ `after`
- ⚠️ `spawnTime` 与首站 `arrive` 之间没有任何 schedule 区间，必须单独判 `spawn`，
  否则会掉到 after 分支误报「本轮路线已跑完」（实测 30:00 就踩到）

## 数据可得性（踩过的坑）

| 地图 | tarkov.dev 的 btrStops | 结论 |
|---|---|---|
| 森林 woods | 8 个，有世界坐标 | 直接可用 |
| 街区 streets | 6 个，有世界坐标 | 直接可用 |
| 灯塔 lighthouse | **0 个**（源数据就缺） | 只能自己标 |

灯塔在 eftarkov 那边是**归一化坐标（0~1）**，没有 calibrationAnchors，无法可靠反解。
用我们地名层当锚点做最小二乘，残差 20~38 世界单位（地图宽 1060），精度不够，没采用。

## 恢复步骤

1. `btr-module.js` → 粘回 `web/app.js` 末尾，位置在 `window.openMapByName = (name) => {` 之前
2. `btr-card.html` → 粘回 `web/index.html`，位置在 `#layer-card` 那个 `</section>` 之后
3. `btr.css` → 追加到 `web/style.css` 末尾
4. `build-snippet.py` → 粘回 `build.py` 的 `dump("hideout.json", ...)` 之后
5. `btr_schedule.json` → 放回 `config/`
6. `web/app.js` 的 boot 里要加回：
   - `Promise.all` 第 6 项 `fetch("./data/btr.json").then(r=>r.json()).catch(()=>({}))`
   - 解构加 `btr`，并 `S.btr = btr || {};`
7. `openMap()` 里 `await drawAll();` 之后加 `btrAfterMap();`
8. `python3 build.py` 生成 `web/data/btr.json`

## 渲染上的两个坑（再做时注意）

- 地图开了 `preferCanvas: true`，只给图层指定 `pane` 不够（canvas 仍挂在 overlayPane，
  会被底图 SVG 盖住，表现为「图层里有、屏幕上看不见」）——要显式给 `L.svg({pane})` 渲染器。
- 追踪模式自带金色站点，记得把常规「BTR 停靠点」图层关掉，否则红色图标会盖住金色圆点。
