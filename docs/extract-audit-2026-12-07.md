# 撤离点对账（2026-12-07）

数据源：tarkov.dev `regular/maps`（Atlas 上游，实测抓取 9.0MB） vs 官方 Fandom Wiki 各图 Extractions 表（API wikitext 原文）。

结论：**上游是超集，Wiki 是当前真值**。海关 16 条 Wiki 撤离点全部能在上游找到对应；反过来上游多出 12 条（含已移除的 RUAF 路障）。

## 条数对比

| 图 | 上游 tarkov.dev | Wiki | 差 |
|---|---|---|---|
| 海关 | 28 | 16 | +12 |
| 工厂 | 10 | 8 | +2 |
| 森林 | 20 | 18 | +2 |
| 海岸线 | 19 | 13 | +6 |
| 立交桥 | 9 | 7 | +2 |
| 储备站 | 11 | 11 | +0 |
| 灯塔 | 12 | 12 | +0 |
| 街区 | 19 | 17 | +2 |
| 中心区 | 9 | 6 | +3 |
| 实验室 | 7 | 7 | +0 |
| 迷宫 | 2 | 2 | +0 |
| 破冰船 | 1 | 1 | +0 |
| 终端站 | 0 | 0 | +0 |

> 上游把同一地点的 PMC / Scav 拆成两条，Wiki 用 All 一条表示，所以差值不能直接当错误数看。

## 附录 A：上游（Atlas 现在画出来的）逐图清单

### 海关
- `ex_customs_scav_gasstation` (scav)
- `ex_customs_pmc_rail_milbase` (pmc)
- `ex_customs_pmc_crossroads` (pmc)
- `ex_customs_scav_admin` (scav)
- `Old Road Gate` (scav)
- `RUAF Roadblock` (pmc)
- `RUAF Roadblock_scav` (scav)
- `Sniper Roadblock` (scav)
- `Factory Shacks` (scav)
- `ex_customs_scav_crossroads` (scav)
- `Warehouse 4` (scav)
- `ex_customs_coop_boiler` (shared)
- `ex_customs_pmc_flare` (pmc)
- `ex_customs_scav_rail_milbase` (scav)
- `ex_customs_scav_rail_port` (scav)
- `ex_customs_scav_medgate` (scav)
- `ex_customs_pmc_zb1013` (pmc)
- `ex_customs_pmc_zb1011` (pmc)
- `ex_customs_scav_rail_tarkov` (scav)
- `ex_customs_scav_milbase_cp` (scav)
- `ex_customs_pmc_trailerpark` (pmc)
- `ex_customs_pmc_auto` (pmc)
- `ex_customs_pmc_gasstation` (pmc)
- `Beyond Fuel Tank` (scav)
- `ex_customs_scav_zb1011` (scav)
- `ex_customs_secret_voron_boat` (pmc)
- `ex_customs_scav_trailerpark` (scav)
- `ex_customs_secret_voron_bunker` (pmc)

### 工厂
- `Gate m` (pmc)
- `Cellars` (pmc)
- `Gate 3` (scav)
- `Gate 3` (pmc)
- `factory_secret_ark` (pmc)
- `Gate_o` (pmc)
- `Camera Bunker Door` (scav)
- `Gate 2` (pmc)
- `Office Window` (scav)
- `Gate 0` (pmc)

### 森林
- `ZB-016` (pmc)
- `UN Roadblock` (scav)
- `Old Station` (scav)
- `Scav House` (scav)
- `West Border` (scav)
- `Mountain Stash` (scav)
- `wood_sniper_exit` (pmc)
- `Outskirts` (pmc)
- `UN Roadblock` (pmc)
- `East Gate` (scav)
- `RUAF Roadblock` (scav)
- `Outskirts` (scav)
- `RUAF Gate` (pmc)
- `ZB-014` (pmc)
- `Dead Man's Place` (scav)
- `Factory Gate` (shared)
- `The Boat` (scav)
- `woods_secret_minefield` (pmc)
- `un-sec` (pmc)
- `South V-Ex` (pmc)

### 海岸线
- `RedRebel_alp` (pmc)
- `Adm Basement` (scav)
- `Tunnel` (pmc)
- `Rock Passage` (pmc)
- `Lighthouse` (scav)
- `Smugglers_Trail_coop` (shared)
- `Svetliy Dead End` (scav)
- `Lighthouse_pass` (pmc)
- `Wrecked Road` (scav)
- `CCP Temporary` (pmc)
- `Scav Road to Customs` (scav)
- `RWing Gym Entrance` (scav)
- `Road to Customs` (pmc)
- `Road_at_railbridge` (pmc)
- `Ruined House Fence` (scav)
- `Pier Boat` (pmc)
- `shoreline_secret_heartbeat` (pmc)
- `Shorl_V-Ex` (pmc)
- `Alpinist` (pmc)

### 立交桥
- `ex_interchange_scav_railway` (scav)
- `ex_interchange_pmc_saferoom` (pmc)
- `ex_interchange_pmc_railway` (pmc)
- `ex_interchange_pmc_emercom` (pmc)
- `ex_interchange_coop_basement` (shared)
- `ex_interchange_pmc_sniper` (pmc)
- `ex_interchange_scav_emercom` (scav)
- `ex_interchange_pmc_auto` (pmc)
- `Hole Exfill` (pmc)

### 储备站
- `EXFIL_Train` (shared)
- `Exit2` (scav)
- `reserve_secret_minefield` (pmc)
- `Exit1` (scav)
- `Alpinist` (pmc)
- `EXFIL_vent` (shared)
- `EXFIL_Bunker_D2` (pmc)
- `Exit4` (scav)
- `EXFIL_Bunker` (shared)
- `EXFIL_ScavCooperation` (shared)
- `Exit3` (scav)

### 灯塔
- `EXFIL_Train` (shared)
- `Coastal_South_Road` (pmc)
- `Scav_Coastal_South` (scav)
- `Shorl_free_scav` (scav)
- `Alpinist_light` (pmc)
- `lighthouse_secret_minefield` (pmc)
- `Nothern_Checkpoint` (pmc)
- `Scav_Underboat_Hideout` (scav)
- `Scav_Hideout_at_the_grotto` (scav)
- `Scav_Industrial_zone` (scav)
- `tunnel_shared` (shared)
- `Shorl_free` (pmc)

### 街区
- `E5` (pmc)
- `E4` (pmc)
- `E3` (pmc)
- `scav_e7` (scav)
- `scav_e2` (scav)
- `Exit_E10_coop` (shared)
- `scav_e8` (scav)
- `E1` (pmc)
- `E9_sniper` (pmc)
- `scav_e5` (scav)
- `E8_yard` (pmc)
- `scav_e3` (scav)
- `E7` (pmc)
- `streets_secret_onyx` (pmc)
- `E2` (pmc)
- `E6` (pmc)
- `E7_car` (pmc)
- `scav_e4` (scav)
- `scav_e6` (scav)

### 中心区
- `Nakatani_stairs_free_exit` (shared)
- `Scav_coop_exit` (shared)
- `groundzero_secret_adaptation` (pmc)
- `Exit_E10_coop` (shared)
- `Sniper_exit` (pmc)
- `UN Roadblock` (pmc)
- `Unity_free_exit` (shared)
- `East Gate` (scav)
- `Sandbox_VExit` (pmc)

### 实验室
- `lab_Hangar_Gate` (pmc)
- `lab_Elevator_Med` (shared)
- `lab_Vent` (pmc)
- `lab_Elevator_Cargo` (shared)
- `lab_Elevator_Main` (shared)
- `lab_Parking_Gate` (pmc)
- `lab_Under_Storage_Collector` (pmc)

### 迷宫
- `labir_exit` (pmc)
- `labyrinth_secret_tagilla_key` (pmc)

### 破冰船
- `Heli` (pmc)

### 终端站

## 附录 B：官方 Wiki 逐图清单

### 海关
- Administration Gate — Scav
- Boiler Room Basement (Co-op) — All — 需求: Scav + PMC
- Crossroads — All
- Dorms V-Ex — PMC — 需求: per player
- Gate Near Medblock — Scav
- Old Gas Station — All — 需求: Green flares = Open for PMCs
- Railroad Passage (Flare) — PMC — 需求: Shoot a green flare into the sky while inside the signal fla
- Railroad to Port — Scav
- Railroad to Reserve — All
- Railroad to Tarkov — Scav
- Reserve Checkpoint — Scav
- Smugglers' Boat — All
- Smugglers' Bunker (ZB-1012) — All
- Trailer Park — All
- ZB-1011 — All
- ZB-1013 — PMC — 需求: ; Activate lever in warehouse #4 at the crane yard.; +;

### 工厂
- Camera Bunker Door — Scav
- Cellars — PMC — 需求: ; Used to open the door to the extraction
- Courtyard Gate — PMC
- Gate 0 — PMC
- Gate 3 — All
- Med Tent Gate — PMC — 需求: ; Used to open the door to the extraction
- Office Window — Scav
- Smugglers' Passage — All

### 森林
- Boat — Scav
- Bridge V-Ex — PMC — 需求: per player
- Dead Man's Place — Scav
- Eastern Rocks — Scav
- Friendship Bridge (Co-Op) — All — 需求: Scav + PMC
- Mountain Stash — Scav
- Northern UN Roadblock — PMC
- Old Railway Depot — Scav
- Outskirts — All
- Power Line Passage (Flare) — PMC — 需求: Shoot a green flare into the sky while inside the signal fla
- Railway Bridge to Tarkov — All
- RUAF Gate — PMC — 需求: Green flare = Open
- RUAF Roadblock — Scav
- Scav Bunker — Scav
- Scav House — Scav
- UN Roadblock — All
- ZB-014 — PMC — 需求: Green flares = Open
- ZB-016 — PMC — 需求: Green flares = Open

### 海岸线
- Admin Basement — Scav
- Climber's Trail — PMC — 需求: Red Rebel ice pick; Paracord; No armor vest equipped
- East Wing Gym Entrance — Scav
- Lighthouse — Scav
- Mountain Bunker — All
- Path to Lighthouse — PMC
- Pier Boat — PMC — 需求: Green flare = Open
- Railway Bridge — PMC
- Road to Customs — All
- Road to North V-Ex — PMC — 需求: per player
- Ruined Road — Scav
- Smugglers' Path (Co-op) — All — 需求: Scav + PMC
- Tunnel — PMC

### 立交桥
- Emercom Checkpoint — All
- Path to River (Flare) — PMC — 需求: Shoot a green flare into the sky while inside the signal fla
- Power Station V-Ex — PMC — 需求: per player
- Railway Exfil — All
- Saferoom Exfil — PMC — 需求: 1.Turn on power at the power station; 2.Flush urinal in the 
- Scav Camp (Co-Op) — All — 需求: Scav + PMC
- Smugglers' Tunnel — All

### 储备站
- Armored Train — All
- Bunker Hermetic Door — All — 需求: ; Activate the lever in the shack west of the white pawn bar
- Checkpoint Fence — Scav
- Cliff Descent — PMC — 需求: Red Rebel ice pick; Paracord; No armor vest equipped
- D-2 — PMC — 需求: ; 1.Turn on power with a lever in the; underground bunker sy
- Depot Hermetic Door — Scav
- Exit to Woods — All
- Heating Pipe — Scav
- Hole in the Wall by the Mountains — Scav
- Scav Lands (Co-Op) — All — 需求: Scav + PMC
- Sewer Manhole — All — 需求: No backpack equipped

### 灯塔
- Armored Train — All
- Hideout Under the Landing Stage — Scav
- Industrial Zone Gates — Scav
- Mountain Pass — PMC — 需求: Red Rebel ice pick; Paracord; No armor vest equipped
- Northern Checkpoint — PMC
- Passage by the Lake — All
- Path to Shoreline — All
- Road to Military Base V-Ex — PMC — 需求: per player
- Scav Hideout at the Grotto — Scav
- Side Tunnel (Co-Op) — All — 需求: Scav + PMC
- Southern Road — PMC
- Southern Road Landslide — Scav

### 街区
- Cardinal Apartment Complex Parking — Scav
- Collapsed Crane — PMC
- Courtyard — PMC — 需求: Green flare = Open
- Crash Site — PMC
- Damaged House — PMC
- Entrance to Catacombs — Scav
- Expo Checkpoint — PMC
- Klimov Shopping Mall Exfil — Scav
- Klimov Street (Flare) — PMC — 需求: Shoot a green flare into the sky while inside the signal fla
- Near Kamchatskaya Arch — Scav
- Pinewood Basement (Co-Op) — All — 需求: Scav + PMC
- Primorsky Ave Taxi V-Ex — PMC — 需求: per player
- Sewer Manhole — Scav
- Sewer River — PMC
- Smugglers' Basement — All
- Stylobate Building Elevator — PMC
- Ventilation Shaft — Scav

### 中心区
- Emercom Checkpoint — All
- Mira Ave (Flare) — PMC — 需求: Shoot a green flare into the sky while inside the signal fla
- Nakatani Basement Stairs — All
- Police Cordon V-Ex — PMC — 需求: per player
- Scav Checkpoint (Co-op) — All — 需求: Scav + PMC
- Tartowers Sales Office — All

### 实验室
- Cargo Elevator — ✔ — 需求: Second floor, opposite of room G21.
- Hangar Gate — ✘ — 需求: Sector B11.
- Main Elevator — ✔ — 需求: In the basement, in the corridor between the rooms R6 and R8
- Medical Block Elevator — ✔ — 需求: In the basement between the rooms G3 and G4.
- Parking Gate — ✘ — 需求: Sector Y11.
- Sewage Conduit — ✔ — 需求: Room B1 in the basement.; The switch to sink the water is on
- Ventilation Shaft — ✔ — 需求: In the basement, corridor between the rooms G1 and G8, next 

### 迷宫
- Ariadne's Path — ✔
- The Way Up — ✔ — 需求: When the extraction becomes available, a door opening sound 

### 破冰船
- Helicopter — PMC — 需求: Shoot a green flare into the sky while inside the signal fla

### 终端站


## 修正执行记录（2026-12-08）

准绳顺序：**eftarkov 地图页内联 `#map-config` JSON（带像素坐标）> 官方 Fandom Wiki 撤离点表（带阵营/条件，无坐标）> tarkov.dev（Atlas 上游）**。
上游是超集：海关 16 条 Wiki 撤离点全部能在上游找到，但上游额外挂着 7 条老数据。eftarkov 纠正过一处判断——海关「狙击手路障」仍存在（Scav），不是残留。

**删除（上游残留，eftarkov 与 Wiki 都没有）12 条**
- 海关：RUAF 路障（PMC/Scav 两条）、Old Road Gate、工厂棚屋、4 号仓库、石间小道
- 工厂：2 号门（Gate 2）｜海岸线：岩石通道、峭壁斜坡、Svetliy 死胡同、临时指挥所、毁坏的房屋围栏
- 立交桥：围栏破洞（Hole Exfill）｜街区：Scav 检查站（E6）｜中心区：Pinewood 地下室、UN 路障、Scav 地堡

**改名 20 条**（名字对不上、位置对得上的，按 eftarkov 口径）
- 海关：宿舍载具撤离点（原「老路大门」——ex_customs_pmc_auto 其实是 Dorms V-Ex）、医疗楼外大门、地下室锅炉房（合作撤离）、铁路通道（信号弹）、通往储备站的铁路
- 森林：旧火车站｜灯塔：北部检查站｜海岸线：山边地堡、走私者之路（合作撤离点）
- 立交桥：Scav 营地（合作撤离点）、河畔之路（信号弹）｜储备站：检查站围墙、仓库密闭门
- 街区：Klimov 商场撤离点、Klimov 大街（信号弹）、展览馆检查站、走私者地下室入口、墓穴入口
- 中心区：Emercom 检查站、Mira 大道（信号弹）｜实验室：医疗电梯｜迷宫：向上通路

**新增 2 条**（坐标由 eftarkov 像素经仿射反解，灯塔 RMS 12.5 / 立交桥 2.0 世界单位）
- 灯塔：通往军事基地的载具撤离点（PMC，-340.6 / -783.6）——第七个黑车点，上游整个没有
- 立交桥：走私者隧道（共用，-136.7 / -178.2）

**未处理（需人工/进图确认）**
- 终端站：eftarkov 只有 1 个撤离点（野牛登陆艇），上游 0 条且无同名锚点，无法标定坐标，暂缺
- 迷宫：两条名字与 Wiki（Ariadne's Path / The Way Up）对不上，只把「迷宫出口」改成「向上通路」，另一条保留待确认
- 立交桥「河畔之路（信号弹）」沿用上游坐标（与 eftarkov 差 66 世界单位，名字已改，位置待进图核对）

配置落点：`config/extract_fixes.json`（remove / rename / add 三层，`build.py` 在生成 exts 后套用，`-21` 变体图回退主图规则）。
