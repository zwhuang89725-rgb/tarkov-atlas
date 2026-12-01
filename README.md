# TarkovAtlas · 塔科夫地图助手

《逃离塔科夫》的非官方本地地图 + 任务追踪工具。两种形态：

- **网页版**：纯静态，起个 http server 就能用，手机 / 副屏都能开
- **Windows 桌面版**：Electron 外壳，多了两样网页版做不到的能力——
  - **截图自动定位**：游戏里按截图键，自动跳到对应地图并标出你的位置和朝向
  - **任务进度自动同步**：读游戏自己写的日志，任务开始/完成/失败自动勾上

全部离线可用，不上传任何数据，不读游戏内存、不注入进程、不修改游戏文件。

> **想直接用？** 到 [Releases](https://github.com/zwhuang89725-rgb/tarkov-atlas/releases/latest) 下载
> `TarkovAtlas-1.0.0-win64.zip`，解压双击 `TarkovAtlas.exe` 即可，不用装 Node（Windows 10/11 x64）。

![界面](docs/screenshots/overview.png)

| 形态 | 需要什么 | 能力 |
|---|---|---|
| 网页版 | Python 或任意静态服务器 | 地图、楼层、撤离点、任务点位、任务勾选与进度、筛选 |
| 桌面版 | Windows + Node 依赖 | 以上全部 + 截图定位 + 任务日志同步 |

## 快速开始

```bash
# 1. 拉数据（会下载地图标记、任务、图标、SVG 底图）
python3 build.py

# 2. 起网页版
python3 -m http.server 8231 --directory web
# 打开 http://localhost:8231
```

桌面版：

```bash
cd desktop && npm install && npm start
# 打包/部署见 desktop/README.txt
```

> `build.py` 只在需要时联网（`json.tarkov.dev` 与 `assets.tarkov.dev`），拉完缓存到 `data/`，
> 之后断网也能用。游戏大版本更新后重跑一次即可。

## 界面

地图铺满整个窗口，功能区是半透明浮层，配置类的东西收在右侧抽屉里。

- **顶部**：地图下拉（18 张）+ 楼层切换 + 任务进度（含 Kappa 计数）+ 抽屉按钮 + 回全图
- **左上 · 本图进行中**：只列当前地图上「接了没做完」的任务，点卡片直接定位并展开详情
- **左下 · 图层**：常驻 6 个核心项（PMC/Scav/共享撤离、任务标点、上锁的门、危险区），其余「更多图层」展开
- **右下 · 地图切换条**：当前图 + 最近几张 + 「+N」打开全部
- **右侧抽屉**（`M` 开关，`Esc` 关闭）：**任务**（搜索/商人/Kappa/仅当前图/隐藏已完成/仅进行中点位 + 完整列表 + 图例）、**定位**（桌面版）、**进度**（桌面版）
- 快捷键：`M` 抽屉 · `F` 回全图 · `Esc` 关闭

## 功能

| 模块 | 内容 |
|---|---|
| 地图 | 18 张（含 1.3 新增：破冰船、感染实验室、感染工厂、终端、迷宫、中心区 21+），SVG 矢量底图离线；实验室/破冰船/迷宫走在线瓦片 |
| 楼层 | 多楼层分层切换（海关 5 层、储备站 5 层、街区 5 层…），点位随楼层高度联动 |
| 点位 | 撤离点（PMC/Scav/共享，带区域框）、PMC/Scav/Boss 刷新点、战利品容器、上锁的门（含钥匙名）、危险区（含雷区范围）、转移点 |
| 任务点位 | 任务目标区域按真实坐标绘制（点/区域），Kappa 任务金色高亮，已完成变灰 |
| 任务追踪 | 503 个任务，勾选完成、进度条、Kappa 单独计数；进度存 localStorage，不联网 |
| 任务自动同步 | 桌面版读游戏推送日志，任务开始/完成/失败自动落地；首次启动回填全部历史 |
| 中文 | 任务名/描述/商人取 tarkov.dev 中文数据集；撤离点名取游戏本体简中 locale |

### 只画「进行中」的任务点位

503 个任务全画到图上是一团糊，而且你只关心当下。地图默认只画**接了但没做完**的任务
（由日志里的「开始 / 完成 / 失败」事件推出），任务列表里仍然全量可查。
想看全部点位就在抽屉里切「显示全部点位」。

## 截图定位（桌面版）

塔科夫会把玩家坐标写进每张游戏内截图的文件名：

```
2026-08-04[19-19]_103.09, 23.61, -86.76_0.01132,-0.65048,0.00969,0.75938_10.26 (0).png
└ 时间 ┘└──── 位置 x,y,z ────┘└────── 朝向四元数 ──────┘└ FOV ┘
```

程序只做三件事：**监视截图目录 → 解析文件名 → 在本地地图上换算坐标**。
收到新截图时只平移视野、不改变缩放，避免打乱你当前的观察比例。

## 任务进度同步（桌面版）

同样只读文件。任务状态事件落在：

```
<游戏安装目录>\Logs\log_<时间>_<版本>\..._push-notifications_000.log
```

任务开始/失败/完成时服务端会推一条 `ChatMessageReceived`：

```json
{ "type": "new_message", "eventId": "...",
  "message": { "type": 12, "templateId": "<任务ID> successMessageText", "text": "quest started" } }
```

`message.type` 10=开始 11=失败 12=完成，`templateId` 前 24 位就是任务 ID（与 tarkov.dev 的 `task.id` 一致）。
`desktop/logparser.js` 负责解析，`desktop/main.js` 负责扫描、增量轮询、事件去重。

- 首次启动回填全部历史会话，之后每 2 秒看最新一场的增量
- 只加不减：不会取消你手动勾的；面板上有「自动勾选」开关和「撤销自动勾选」
- 日志不区分 PvP/PvE 档位——两个档都认真玩的话，需要按 `backend` 日志里的 `gw-pvp` / `gw-pve` 域名分流

## 坐标数学（改之前先看）

与 tarkov.dev 完全一致：

- `CRS = L.CRS.Simple` + `L.Transformation(tf[0], tf[1], tf[2]*-1, tf[3])`
- projection 先按 `coordinateRotation` 绕原点旋转，再投影
- 游戏坐标 → Leaflet：`L.latLng(z, x)`（z 当 lat）
- bounds：`[[x1,z1],[x2,z2]]` → `[[z1,x1],[z2,x2]]`

用错任何一条的症状都一样：底图正常、点位整体偏移或变形，很容易误判成「数据不对」。

## 目录结构

```
build.py              数据编译（标记 / 任务坐标 / 中文名 / 图标 / SVG → web/）
data/                 原始 JSON 缓存（不进仓库）
web/                  index.html app.js style.css desktop.js
  vendor/             Leaflet 1.9.4（本地化）
  maps/  icons/       底图与图标（build.py 下载，不进仓库）
  data/               编译产物（不进仓库）
desktop/              Electron 外壳
  main.js             截图轮询、日志扫描、IPC
  logparser.js        游戏日志解析（type 10/11/12）
  preload.js          安全桥
scripts/sync-windows.sh  把构建结果同步到另一台 Windows（可选）
```

## 数据来源与许可

- **程序代码**：MIT，见 `LICENSE`
- **数据**：tarkov.dev 公开数据集（`json.tarkov.dev`）——站点与数据仓库 MIT，© Oskar Risberg 及贡献者
- **图标**：tarkov.dev `public/maps/interactive`（MIT，随项目一并分发）
- **SVG 底图**：Shebuka / [tarkov-dev-svg-maps](https://github.com/the-hideout/tarkov-dev-svg-maps)，
  **CC BY-NC-SA 4.0**（署名—非商业—相同方式共享）。因此：本项目**不得用于商业用途**，
  转载/修改请保留署名并以相同许可分发底图
- **游戏内容**：Escape from Tarkov 及其素材版权归 Battlestate Games。本项目为非官方工具，
  与本作开发/发行方无关，不含任何游戏内实景截图与客户端资源

第三方组件的完整许可见 `NOTICE.md`。

## 免责

工具只读取游戏自己生成的截图与日志文件，不读内存、不注入、不模拟操作。
但任何第三方工具都存在被游戏条款解释的空间，使用风险自负。
