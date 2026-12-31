# 第三方资源与许可

本项目代码以 MIT 发布（见 LICENSE）。运行时通过 `build.py` 获取的数据、图标、底图来自下列来源，
各自遵循其原始许可。**其中 SVG 底图为 CC BY-NC-SA 4.0，禁止商业用途**，因此整个项目仅供个人非商业使用。

## 1. tarkov.dev（the-hideout）

- 主页：https://tarkov.dev ｜ 仓库：https://github.com/the-hideout/tarkov-dev
- 许可：MIT License，Copyright (c) 2019 Oskar Risberg 及贡献者
- 本项目使用：
  - `json.tarkov.dev/regular/*` 公开数据集（地图标记、任务、任务目标坐标、中文翻译、物品）
  - 站点渲染配置（`transform` / `coordinateRotation` / `bounds` / 楼层 layers / SVG 路径）
  - 地图图标 45 个：`public/maps/interactive/*.png`
  - 坐标投影数学（`CRS = L.CRS.Simple` + `Transformation` + `coordinateRotation`）
- 数据本身来自游戏客户端解包与社区维护，游戏内容版权归 Battlestate Games 所有。

## 2. SVG 底图

- 作者：Shebuka ｜ 仓库：https://github.com/the-hideout/tarkov-dev-svg-maps
- 许可：**CC BY-NC-SA 4.0**（Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International）
- 运行时从 `https://assets.tarkov.dev/maps/svg/<Map>.svg` 下载（tarkov.dev 部署版本，源出上述仓库）
- 要求：署名作者、不得用于商业目的、修改后的底图须以相同许可分发

## 3. Leaflet

- https://leafletjs.com ｜ 许可：BSD-2-Clause，Copyright (c) 2010-2024 Volodymyr Agafonkin
- 以本地副本形式随仓库分发（`web/vendor/leaflet.js`、`leaflet.css`，版本 1.9.4）

## 4. 游戏本地化文本（中文名）

- 撤离点中文名取自《逃离塔科夫》游戏本体的简体中文本地化文本（经 SPT 项目的 `global/ch.json` 提取整理）
- 该文本版权归 Battlestate Games 所有，本项目仅用于「英文名 → 官方中文名」对照，不随仓库分发原始 locale 文件

## 5. Electron（桌面版运行时）

- https://www.electronjs.org ｜ 许可：MIT
- 仅作为桌面壳运行时使用，相关二进制不随本仓库分发

## 6. 攻略与刷新点（eftarkov 中文 Wiki）

- 站点：https://www.eftarkov.com ｜ B 站：https://space.bilibili.com/393480563
- 作者：**大傻**（「逃离塔科夫中文 Wiki」，站点页脚 © 2022-2026）
- 本项目使用：
  - 任务详情里的「攻略」入口，直接跳转到该站对应的任务页
  - `config/eft_points.json` 中的任务刷新点位置，取自该站任务页标注，并按地图与楼层
    校准换算为游戏世界坐标（换算与合并由本项目完成）
- 该站内容版权归作者所有。本项目以 MIT 发布时**不包含**该站的图片、文字等原始内容，
  引用的是位置坐标与链接；如要商用或大规模再分发，请先联系作者取得许可。

## 7. Escape from Tarkov

- 《逃离塔科夫》及相关名称、美术、地图、任务数据版权归 Battlestate Games Limited 所有
- 本项目为**非官方**爱好者工具，与 Battlestate Games 无任何隶属或授权关系
- 不包含游戏客户端文件、不包含游戏内实景截图、不读取游戏内存或注入进程

## 8. tarkov-weapon-optimizer（「改枪优化」页签，内嵌）

- 作者：**AhaiMk01** ｜ 仓库：https://github.com/AhaiMk01/tarkov-weapon-optimizer
- 许可：**MIT License**，Copyright (c) 2026 Ahai
- 本项目使用：原项目 Web 版 **v3.8.0**（commit f7b68cb）的构建产物，随仓库分发于 `web/optimizer/`
  - 改动仅两处：`npx vite build --base ./`（绝对 base 换成相对路径）+ 新增 `lang-default.js`（默认中文）
  - 原许可与来源说明见 `web/optimizer/NOTICE.txt`
  - 它的武器/配件数据同样是运行时从 `json.tarkov.dev` 获取（本项目不打包其数据）；枪械图片由 tarkov.dev 提供，
    游戏素材版权归 Battlestate Games
- 感谢作者把这么好用的求解器开源出来

---

如果你要基于本项目做二次开发并公开分发，请保留本文件与上述署名，并遵守 SVG 底图的
CC BY-NC-SA 4.0：**不得商业化，底图的修改版本须以相同许可发布。**
