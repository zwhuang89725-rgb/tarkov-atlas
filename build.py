#!/usr/bin/env python3
"""把 tarkov.dev 公开数据编译成前端可直接使用的静态数据包。

数据来源（全部为公开数据）：
  - json.tarkov.dev/regular/maps      地图标记（撤离点/刷新点/容器/锁/危险区/转移点）
  - json.tarkov.dev/regular/tasks     任务 + 任务目标区域（含坐标）
  - json.tarkov.dev/regular/tasks_zh  任务中文名/描述
  - json.tarkov.dev/regular/maps_zh   地图中文名
  - json.tarkov.dev/regular/traders_zh 商人中文名
  - 站点渲染配置（transform/rotation/bounds/svgPath）取自 the-hideout/tarkov-dev (MIT)
  - 底图 SVG 取自 assets.tarkov.dev（作者 Shebuka / tarkov-dev-svg-maps）
"""
import copy, json, os, re, subprocess, sys, urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")
WEB = os.path.join(ROOT, "web")
os.makedirs(DATA, exist_ok=True)
os.makedirs(os.path.join(WEB, "data"), exist_ok=True)
os.makedirs(os.path.join(WEB, "maps"), exist_ok=True)
os.makedirs(os.path.join(WEB, "icons"), exist_ok=True)

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
# BOSS 中文/通用名（locale 里只有部分，其余用社区常用写法）
BOSS_CN = {
    "bossKojaniy": "Shturman（森林之王）", "bossKnight": "Knight", "bossPartisan": "Partisan",
    "sectantPriest": "邪教徒牧师", "sectantWarrior": "邪教徒战士",
    "bossKilla": "Killa", "bossGluhar": "Glukhar", "bossBully": "Reshala",
    "bossSanitar": "Sanitar", "bossTagilla": "Tagilla", "bossKolontay": "Kollontay",
    "bossZryachiy": "Zryachiy", "bossBoar": "Boar", "bossKaban": "Kaban", "bossStorm": "Storm",
    "exUsecFree": "前 USEC", "PmcBot": "PMC 机器人", "Sentry": "哨兵",
    # 三狗（The Goons）：数据里只挂 bossKnight 一个 mob，实际是 Knight + Big Pipe + Bird Eye 一起刷
    "bossKnight": "三狗（Knight / Big Pipe / Bird Eye）",
    "ExUsec": "前 USEC", "pmcBotBlackDiv": "黑师 PMC",
    "bossBullyBlackDiv": "黑师头目", "bossWedge": "Wedge",
    # 1.4.0（Season 2 UNTAR Control）+ 圣诞活动：新增 mob
    "gifter": "圣诞老人", "blackDivision": "黑色军团", "vsRF": "俄军", "vsRFSniper": "俄军狙击手",
    "bossTagillaAgro": "Shadow of Tagilla", "bossWedgeLab": "Wedge（暗实验室）",
    "bossPovadyr": "Povodyr", "followerPovadyr": "Povodyr 的信徒",
}

# 变体图（夜间工厂/暗实验室/中心区21+）与主图共用同一张底图和坐标：
# 上游没给这些图单独发撤离点等标记，缺字段时从主图继承（见 markers / landmarks 两处）
# 注：infected-lab / infected-factory（疫区两张）1.4.0 已从上游下架，别再放回来
SHARED_VARIANT = {"night-factory": "factory",
                  "the-lab-dark": "the-lab",
                  "ground-zero-21": "ground-zero"}

BASE = "https://json.tarkov.dev/regular/"
FILES = ["maps", "maps_zh", "tasks", "tasks_zh", "items_zh", "traders_zh"]

# 撤离点中文名：游戏本体简中 locale（SPT 项目从游戏文件提取的 global/ch.json）
ICON_BASE = "https://raw.githubusercontent.com/the-hideout/tarkov-dev/main/public/maps/interactive/"
ICON_FILES = [
    "btr_stop.png",
    "container_buried-barrel-cache.png",
    "container_cash-register.png",
    "container_crate.png",
    "container_dead-scav.png",
    "container_drawer.png",
    "container_duffle-bag.png",
    "container_festive-airdrop-supply-crate.png",
    "container_grenade-box.png",
    "container_ground-cache.png",
    "container_jacket.png",
    "container_medbag.png",
    "container_medcase.png",
    "container_pc-block.png",
    "container_plastic-suitcase.png",
    "container_safe.png",
    "container_toolbox.png",
    "container_weapon-box.png",
    "container_wooden-ammo-box.png",
    "container_wooden-crate.png",
    "extract_pmc.png",
    "extract_scav.png",
    "extract_shared.png",
    "extract_transit.png",
    "hazard.png",
    "hazard_mortar.png",
    "key.png",
    "keycard.png",
    "lock.png",
    "loose_loot.png",
    "player-position-no-rotation.png",
    "player-position.png",
    "quest_item.png",
    "quest_objective.png",
    "spawn_af.png",
    "spawn_black-div.png",
    "spawn_bloodhound.png",
    "spawn_boss.png",
    "spawn_cultist-priest.png",
    "spawn_pmc.png",
    "spawn_rogue.png",
    "spawn_scav.png",
    "spawn_sniper_scav.png",
    "stationarygun.png",
    "switch.png",
]

CH_LOCALE_URL = ("https://raw.githubusercontent.com/sp-tarkov/server/master/"
                 "project/assets/database/locales/global/ch.json")

# 游戏里直接用内部 id 当名字的撤离点，locale 里没有对应条目，按游戏内常用中文补
EXTRACT_ZH = {
    # 海关
    "ex_customs_pmc_crossroads": "十字路口",
    "ex_customs_scav_crossroads": "十字路口",
    "ex_customs_pmc_gasstation": "老加油站",
    "ex_customs_scav_gasstation": "老加油站",
    "ex_customs_pmc_rail_milbase": "通往军事基地的铁路",
    "ex_customs_scav_rail_milbase": "通往军事基地的铁路",
    "ex_customs_scav_rail_port": "通往港口的铁路",
    "ex_customs_scav_rail_tarkov": "通往塔科夫的铁路",
    "ex_customs_pmc_trailerpark": "拖车停车场",
    "ex_customs_scav_trailerpark": "拖车停车场",
    "ex_customs_pmc_zb1011": "ZB-1011",
    "ex_customs_scav_zb1011": "ZB-1011",
    "ex_customs_pmc_zb1013": "ZB-1013",
    "ex_customs_scav_medgate": "医疗帐篷大门",
    "ex_customs_scav_admin": "行政区大门",
    "ex_customs_scav_milbase_cp": "Scav检查站",
    "ex_customs_pmc_auto": "老路大门",
    "ex_customs_pmc_flare": "信号弹撤离点",
    "ex_customs_coop_boiler": "锅炉水箱",
    "ex_customs_secret_voron_boat": "走私者的船",
    "ex_customs_secret_voron_bunker": "走私者的地堡（ZB-1012）",
    # 立交桥
    "ex_interchange_pmc_railway": "铁路撤离点",
    "ex_interchange_scav_railway": "铁路撤离点",
    "ex_interchange_pmc_saferoom": "安全屋撤离点",
    "ex_interchange_pmc_emercom": "Emercom检查站",
    "ex_interchange_scav_emercom": "Emercom检查站",
    "ex_interchange_coop_basement": "地下室",
    "ex_interchange_pmc_sniper": "狙击手撤离点",
    "ex_interchange_pmc_auto": "车辆撤离点",
    # 迷宫 / 破冰船
    "labir_exit": "迷宫出口",
    "labyrinth_secret_tagilla_key": "塔吉拉钥匙密室（秘密撤离点）",
    "Heli": "直升机撤离点",
}


def fetch_ch_locale():
    """游戏简中 locale，本地缓存到 data/ch_zh.json（离线可复用）。"""
    path = os.path.join(DATA, "ch_zh.json")
    if os.path.exists(path) and os.path.getsize(path) > 10000:
        return json.load(open(path, encoding="utf-8"))
    req = urllib.request.Request(CH_LOCALE_URL, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=180) as r:
        raw = r.read()
    open(path, "wb").write(raw)
    print(f"  fetched ch_zh.json  {len(raw)/1048576:.1f} MB")
    return json.loads(raw)



def fetch(name, force=False):
    """下载并缓存原始 JSON。"""
    path = os.path.join(DATA, name + ".json")
    if os.path.exists(path) and not force and os.path.getsize(path) > 1000:
        return json.load(open(path, encoding="utf-8"))
    req = urllib.request.Request(BASE + name, headers={
        "User-Agent": UA, "Referer": "https://tarkov.dev/",
        "Accept": "application/json, text/plain, */*"})
    with urllib.request.urlopen(req, timeout=180) as r:
        raw = r.read()
    open(path, "wb").write(raw)
    print(f"  fetched {name}.json  {len(raw)/1048576:.1f} MB")
    return json.loads(raw)


def fetch_bytes(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://tarkov.dev/"})
    with urllib.request.urlopen(req, timeout=180) as r:
        return r.read()


def main():
    print("[1/4] 拉取公开数据")
    maps = fetch("maps")["data"]["maps"]
    maps_zh = fetch("maps_zh")["data"]
    tasks = fetch("tasks")["data"]["tasks"]
    tasks_zh = fetch("tasks_zh")["data"]
    tasks_en = fetch("tasks_en")["data"]
    traders_zh = fetch("traders_zh")["data"]
    items_zh = fetch("items_zh")["data"]

    # 站点渲染配置：随仓库分发（config/），没有就退回 data/ 里的旧缓存
    site_cfg_path = os.path.join(ROOT, "config", "site_maps.json")
    if not os.path.exists(site_cfg_path):
        site_cfg_path = os.path.join(DATA, "site_maps.json")
    site_cfg = json.load(open(site_cfg_path, encoding="utf-8"))

    # 撤离点中文：游戏简中 locale 里 108/138 个名字能直译，剩下的用 EXTRACT_ZH
    try:
        loc_zh = fetch_ch_locale()
    except Exception as e:
        print("   简中 locale 拉取失败，撤离点回退英文：", e)
        loc_zh = {}

    def _lk(s):
        return (s or "").replace("_", " ").replace("-", " ").lower().strip()

    loc_idx = {}
    for k, v in loc_zh.items():
        loc_idx.setdefault(_lk(k), v)

    def extract_cn(name):
        if not name:
            return name
        keys = [name]
        if _lk(name).startswith("ex "):
            keys.append(name[3:])
        for cand in keys:
            v = loc_idx.get(_lk(cand))
            if v:
                return v
        if EXTRACT_ZH.get(name):
            return EXTRACT_ZH[name]
        # 游戏 locale 没有的新点名（1.4.0 赛季那批 UN 撤离点等）：用 tarkov.dev 自己的
        # maps_zh 翻译，比如 ex_customs_pmc_auto_UN -> "UN Dorms V-Ex"
        if maps_zh.get(name):
            return maps_zh[name]
        return name

    # 地图 id -> 中文名
    def map_cn(mid):
        return maps_zh.get(mid + " Name") or maps[mid]["normalizedName"]

    # 容器 id -> 中文名（只取本图用到的）
    items_raw = fetch("items")["data"]
    items_en = items_raw
    items_db = items_raw.get("items") or {}

    def item_cn(iid):
        return (items_zh.get(iid + " Name")
                or items_en.get(iid + " Name")
                or "容器")

    _ICON_CACHE = {}
    def item_icon(iid):
        """下载物品小图标到 web/items/<id>.webp，返回相对路径。
        目标物品会反复引用同一批 id，必须缓存，否则任务编译阶段会变成几百次下载。"""
        if iid in _ICON_CACHE:
            return _ICON_CACHE[iid]
        it = items_db.get(iid) or {}
        link = it.get("iconLink")
        if not link:
            _ICON_CACHE[iid] = None
            return None
        rel = "items/" + iid + ".webp"
        dst = os.path.join(WEB, rel.replace("/", os.sep))
        # 编译阶段只查本地，不在循环里下载（几百个目标物品会把 build 拖死）；
        # 缺的图标由 ensure_obj_icons() 在最后统一补
        if os.path.exists(dst) and os.path.getsize(dst) > 100:
            _ICON_CACHE[iid] = rel
            return rel
        _ICON_CACHE[iid] = None
        return None

    # ---------- 任务奖励 ----------
    def rw_items(rs):
        out = []
        for r in (rs or {}).get("items") or []:
            out.append({"n": item_cn(r.get("item")), "c": r.get("count", 1),
                        "i": item_icon(r.get("item")) if r.get("item") else None})
        return out

    def rw_standing(rs):
        out = []
        for r in (rs or {}).get("traderStanding") or []:
            name = (traders_zh.get(r.get("trader") + " Nickname")
                    or traders_zh.get(r.get("trader") + " name") or r.get("trader"))
            out.append({"n": name, "v": round(r.get("standing", 0), 2)})
        return out

    def rw_skills(rs):
        return [{"n": loc_idx.get(_lk(x.get("skill"))) or x.get("skill"), "l": x.get("level", 0)}
                for x in (rs or {}).get("skillLevelReward") or []]

    # 渲染配置：projection == interactive 的条目
    cfg_by_key = {}
    for entry in site_cfg:
        for m in entry["maps"]:
            if m.get("projection") == "interactive":
                cfg_by_key[m["key"]] = m
                for alt in (m.get("altMaps") or []):
                    cfg_by_key.setdefault(alt, m)

    print("[2/4] 编译地图与标记")
    # 战利品容器按「玩家叫法」归组（tarkov.dev 数据里是 43 种 id，图层面板按这十几类分）
    CONTAINER_GROUPS = [
        ("保险箱", ("保险箱", "保险柜")),
        ("夹克衫", ("夹克",)),
        ("机箱", ("电脑机箱", "机箱")),
        ("尸体", ("尸体", "死去的")),
        ("抽屉", ("抽屉",)),
        ("旅行包", ("旅行包",)),
        ("彩蛋点", ("埋藏", "stash", "Stash")),
        ("医疗物资", ("医疗", "医药")),
        ("物资箱", ("物资箱", "板条箱", "手提箱")),
        ("工具箱", ("工具箱",)),
        ("收银机", ("收银",)),
        ("手雷箱", ("手榴弹", "弹药箱")),
        ("武器箱", ("武器箱",)),
    ]
    loot_meta = (fetch("maps")["data"].get("lootContainers") or {})

    def container_name(cid):
        v = loot_meta.get(cid) or {}
        nm = v.get("name") if isinstance(v, dict) else None
        if not nm:
            return None
        return loc_idx.get(_lk(nm)) or loc_idx.get(nm)

    def container_group(cn_name):
        if not cn_name:
            return "其他"
        for gname, kws in CONTAINER_GROUPS:
            if any(k in cn_name for k in kws):
                return gname
        return "其他"

    # BOSS 刷率：每个战局该 BOSS 出现的概率（来自 eftarkov /spawn 表），
    # 不能用 spawnLocations[].chance —— 那是「刷新点权重」，不是出现概率
    rates_path = os.path.join(ROOT, "config", "boss_rates.json")
    boss_rates = {}
    if os.path.exists(rates_path):
        boss_rates = json.load(open(rates_path, encoding="utf-8")).get("rates") or {}

    # 赛季文件（第一赛季通行证文件）刷点：改用 tarkov.dev 的 lootLoose。
    # 物品名带 "(Season 1)" 后缀的文档就是这批（8 类文档；公文包不在 lootLoose 里）。
    # 旧版取自 eftarkov 地图页的「第一赛季通行证文件」（config/eft_season.json），仅留档不再读。
    season_items = {}
    for k, v in items_zh.items():
        if k.endswith(" Name") and isinstance(v, str) and "(Season 1)" in v:
            season_items[k[: -len(" Name")]] = v.replace(" (Season 1)", "")

    # 圣诞树点位：年度活动，上游没有这份数据，来自主公实测（config/christmas_trees.json）
    xmas_path = os.path.join(ROOT, "config", "christmas_trees.json")
    xmas_all = {}
    if os.path.exists(xmas_path):
        xmas_all = json.load(open(xmas_path, encoding="utf-8")).get("points") or {}

    # 撤离点人工修正：上游 tarkov.dev 混着已移除的老点位、也缺少数新点，
    # 以 eftarkov 地图页内联 marker（PMC/SCAV/转移点 分类）+ 官方 Wiki 为准。
    # 表在 config/extract_fixes.json，只记录差异条目，不动其余数据。
    fixes_path = os.path.join(ROOT, "config", "extract_fixes.json")
    extract_fixes = {}
    if os.path.exists(fixes_path):
        extract_fixes = json.load(open(fixes_path, encoding="utf-8"))

    # 撤离点/转移点条件说明（拉闸/钥匙/信号弹/费用…）：
    # 文字取自 eftarkov 地图页 marker description（config/extract_notes.json），
    # 「需上交 xxx」由 tarkov.dev 的 transferItem 自动补。
    notes_path = os.path.join(ROOT, "config", "extract_notes.json")
    notes_raw = {}
    if os.path.exists(notes_path):
        notes_raw = json.load(open(notes_path, encoding="utf-8"))
    note_alias = notes_raw.get("alias") or {}
    transit_alias = notes_raw.get("transit_alias") or {}

    def _note_key(s):
        return re.sub(r"[\s（）()]", "", s or "").lower()

    def _note_strip_paren(s):
        return re.sub(r"[（(].*?[）)]", "", s or "").strip()

    # 名字 → 说明 的索引（每张图；括号后缀的另存一份去括号版，如「输电通道（信号弹）」→「输电通道」）
    def _note_index(d):
        idx = {}
        for t, v in (d or {}).items():
            idx[_note_key(t)] = v
            st = _note_strip_paren(t)
            if st:
                idx.setdefault(_note_key(st), v)
        return idx

    note_ex = {k: _note_index(d) for k, d in (notes_raw.get("extracts") or {}).items()}
    note_tr = {k: _note_index(d) for k, d in (notes_raw.get("transits") or {}).items()}

    out_maps, markers = [], {}
    for mid, m in maps.items():
        norm = m["normalizedName"]
        cfg = cfg_by_key.get(norm)
        if not cfg:
            continue
        # 出生点：把 bosses[].spawnLocations 的 zone 与 spawn 的 zoneName 对上，
        # 就能知道这个点是哪个 BOSS 刷的（tarkov.dev 的 spawn 本身只有 boss/bot 这种粗分类）
        zone2mob = {}
        for b in (m.get("bosses") or []):
            for loc in (b.get("spawnLocations") or []):
                if loc.get("name"):
                    zone2mob[loc["name"]] = b.get("mob")

        exts = []
        for e in (m.get("extracts") or []):
            nm = extract_cn(e.get("name"))
            # 游戏名里自带「（合作撤离点）」的，去重（界面上会按阵营补「合作撤离点」）
            if nm and nm.endswith("（合作撤离点）"):
                nm = nm[: -len("（合作撤离点）")]
            exts.append({
                "n": nm, "en": e.get("name"), "f": e.get("faction"),
                "x": e["position"]["x"], "z": e["position"]["z"],
                "o": [[p["x"], p["z"]] for p in (e.get("outline") or [])][:24],
                "_ti": e.get("transferItem"),
            })
        # 撤离点人工修正：删残留 → 改名 → 补缺失（ground-zero-21 这类变体图回退到主图规则）
        base = norm.replace("-21", "")
        def _fx(kind):
            tbl = extract_fixes.get(kind) or {}
            return tbl.get(norm) or tbl.get(base) or ([] if kind != "rename" else {})
        drop = set(_fx("remove"))
        ren = _fx("rename")
        if drop or ren or _fx("add"):
            exts = [e for e in exts if e.get("en") not in drop]
            for e in exts:
                if e.get("en") in ren:
                    e["n"] = ren[e["en"]]
            for a in (_fx("add") or []):
                exts.append({"n": a["n"], "en": a.get("en") or ("manual:" + a["n"]),
                             "f": a.get("f") or "pmc", "x": a["x"], "z": a["z"], "o": []})
        # 条件说明：名称对齐 eftarkov（原名 → 别名 → 去括号），再补 tarkov.dev 的 transferItem
        alt = SHARED_VARIANT.get(norm)   # 夜间工厂↔工厂、暗实验室↔实验室 共用说明
        ex_notes = note_ex.get(norm) or note_ex.get(base) or note_ex.get(alt) or {}
        ex_alias = note_alias.get(norm) or note_alias.get(base) or note_alias.get(alt) or {}
        for e in exts:
            ti = e.pop("_ti", None)
            note = ""
            nm0 = e.get("n") or ""
            for cand in (nm0, ex_alias.get(nm0, "")):
                if not cand:
                    continue
                note = ex_notes.get(_note_key(cand)) or ex_notes.get(_note_key(_note_strip_paren(cand))) or ""
                if note:
                    break
            parts = []
            if note:
                parts.append(note)
            if isinstance(ti, dict) and ti.get("item"):
                pay = f"需上交：{item_cn(ti['item'])} ×{ti.get('count') or 1}"
                if pay not in note:
                    parts.append(pay)
            if parts:
                e["c"] = "\n".join(parts)
        # BOSS 点位：bosses[].spawnLocations[].positions 本身带 mob，比 spawn 的
        # boss/bot 粗分类准得多（每个点都知道是哪个 BOSS 刷的）
        boss_pts = []
        for b in (m.get("bosses") or []):
            mob = b.get("mob")
            nm = BOSS_CN.get(mob) or mob
            rate = (boss_rates.get(norm) or {}).get(mob)
            for loc in (b.get("spawnLocations") or []):
                for pos in (loc.get("positions") or []):
                    boss_pts.append({"x": round(pos["x"], 1), "z": round(pos["z"], 1),
                                     "b": mob, "bn": nm, "ch": rate})

        spawns = []
        for s in (m.get("spawns") or []):
            cats = s.get("categories") or []
            mob = zone2mob.get(s.get("zoneName"))
            kind = "boss" if "boss" in cats else ("pmc" if "botpmc" in cats else "scav")
            if mob in ("sectantPriest", "sectantWarrior"):
                kind = "cultist"          # 邪教徒单独一类
            if s.get("sides") and "all" in s["sides"]:
                kind = "all"
            spawns.append({"k": kind, "x": round(s["position"]["x"], 1), "z": round(s["position"]["z"], 1),
                           "b": mob or None,
                           "bn": BOSS_CN.get(mob) if (mob and kind in ("boss", "cultist")) else None})
        # 容器按「玩家叫法」分组，图层面板里一组一个开关
        containers = {}
        for c in (m.get("lootContainers") or []):
            cid = c.get("lootContainer")
            gname = container_group(container_name(cid))
            containers.setdefault(gname, []).append(
                [round(c["position"]["x"], 1), round(c["position"]["z"], 1)])
        # 开关（电闸/拉杆）
        switches = [{"x": round(w["position"]["x"], 1), "z": round(w["position"]["z"], 1),
                     "t": w.get("switchType")} for w in (m.get("switches") or [])]
        # 固定武器（机枪/榴弹发射器）
        sweap = (fetch("maps")["data"].get("stationaryWeapons") or {})
        stationary = []
        for w in (m.get("stationaryWeapons") or []):
            wid = w.get("stationaryWeapon")
            meta = sweap.get(wid) or {}
            nm = loc_idx.get(_lk(meta.get("name") or "")) or meta.get("normalizedName") or "固定武器"
            stationary.append({"x": round(w["position"]["x"], 1), "z": round(w["position"]["z"], 1), "n": nm})
        # 高价值散落物资：同一处可能是一堆物品，取最贵的那件，10 万卢布以上才算
        loose = []
        for lp in (m.get("lootLoose") or []):
            best, best_price = None, 0
            for iid in (lp.get("items") or []):
                it = items_db.get(iid) or {}
                pr = it.get("avg24hPrice") or 0
                if pr > best_price:
                    best, best_price = it, pr
            if best and best_price >= 500000:   # 散落点上限很高，取 50 万以上才是真的“值得绕路”
                nm = loc_idx.get(_lk(best.get("name") or "")) or (best.get("shortName") or "")
                loose.append({"x": round(lp["position"]["x"], 1), "z": round(lp["position"]["z"], 1),
                              "n": nm, "p": best_price})
        # 赛季文件（第一赛季文档）刷点：同一个 lootLoose 点可能出多种文档，名字用 / 拼起来
        season_pts = []
        for lp in (m.get("lootLoose") or []):
            hit = [season_items[i] for i in (lp.get("items") or []) if i in season_items]
            if not hit:
                continue
            season_pts.append({"n": " / ".join(hit),
                               "x": round(lp["position"]["x"], 1),
                               "z": round(lp["position"]["z"], 1)})
        locks = [{"x": l["position"]["x"], "z": l["position"]["z"], "t": l.get("lockType"),
                  "k": item_cn(l["key"]) if l.get("key") else None,
                  "pw": l.get("needsPower")} for l in (m.get("locks") or [])]
        hazards = [{"x": h["position"]["x"], "z": h["position"]["z"], "t": h.get("hazardType"),
                    "o": [[p["x"], p["z"]] for p in (h.get("outline") or [])][:24]}
                   for h in (m.get("hazards") or [])]
        tr_notes = note_tr.get(norm) or note_tr.get(base) or {}
        transits = []
        for t in (m.get("transits") or []):
            to = map_cn(t["map"]) if t.get("map") in maps else t.get("map")
            row = {"x": t["position"]["x"], "z": t["position"]["z"], "to": to}
            tc = tr_notes.get(_note_key("前往" + transit_alias.get(to, to or "")))
            if tc:
                row["c"] = tc
            transits.append(row)
        # BTR 停靠点（只有森林 8 个、街区 6 个）：名字是 locale key，如
        # Trading/Dialog/PlayerTaxi/Woods/p5/Name，游戏简中里是「USEC检查站」这种
        btr = []
        for b in (m.get("btrStops") or []):
            raw = b.get("name") or ""
            nm = loc_idx.get(_lk(raw)) or loc_idx.get(raw) or raw
            btr.append({"n": nm, "x": round(b["x"], 1), "z": round(b["z"], 1)})
        markers[norm] = {"extracts": exts, "spawns": spawns, "containers": containers,
                         "locks": locks, "hazards": hazards, "transits": transits,
                         "btrStops": btr, "switches": switches, "stationary": stationary,
                         "loose": loose, "season": season_pts,
                         "xmas": xmas_all.get(norm) or [],
                         "bossSpawns": boss_pts}

        # 下载 SVG 底图
        svg_file = None
        if cfg.get("svgPath"):
            svg_name = re.sub(r"[^A-Za-z0-9_.-]", "", cfg["svgPath"].rsplit("/", 1)[-1])
            dst = os.path.join(WEB, "maps", svg_name)
            if not os.path.exists(dst):
                try:
                    open(dst, "wb").write(fetch_bytes(cfg["svgPath"]))
                except Exception as e:
                    print("   SVG 失败", norm, e)
            if os.path.exists(dst):
                svg_file = svg_name

        out_maps.append({
            "key": cfg["key"], "mapId": mid, "name": map_cn(mid), "norm": norm,
            "svg": svg_file, "tilePath": cfg.get("tilePath"),
            "transform": cfg.get("transform"), "rotation": cfg.get("coordinateRotation", 0),
            "bounds": cfg.get("bounds"), "minZoom": cfg.get("minZoom", 1),
            "maxZoom": cfg.get("maxZoom", 5), "heightRange": cfg.get("heightRange"),
            "layers": [{"name": l.get("name"), "svgLayer": l.get("svgLayer"),
                        "tile": l.get("tilePath"),
                        "extents": l.get("extents", []), "show": l.get("show", False)}
                       for l in (cfg.get("layers") or [])],
            "tileSize": cfg.get("tileSize", 256),
            "hasSvg": bool(svg_file),
        })

    # 去重（一个 svg 配置对应多张图时保留各自 key）
    out_maps.sort(key=lambda x: x["name"])

    # 变体图缺的标记层从主图继承：上游 tarkov.dev 对夜间工厂/中心区21+ 给了全套数据，
    # 但疫区/暗实验室/感染工厂是空数组——不继承的话这些图上一条撤离点都没有
    INHERIT_FIELDS = ("extracts", "transits", "locks", "containers", "hazards",
                      "switches", "stationary", "btrStops")
    for key, src in SHARED_VARIANT.items():
        if key not in markers or src not in markers:
            continue
        for f in INHERIT_FIELDS:
            if not markers[key].get(f) and markers[src].get(f):
                markers[key][f] = copy.deepcopy(markers[src][f])
        n_from = sum(1 for f in INHERIT_FIELDS if markers[key].get(f) == markers[src].get(f) and markers[src].get(f))
        if n_from:
            print(f"   {key:16} 继承主图 {src} 的 {n_from} 类标记（撤离点 {len(markers[key]['extracts'])}）")

    print("[3/4] 编译任务（含目标区域坐标）")
    # tarkov.dev 的 taskRequirements 只覆盖 203 个任务，且 minPlayerLevel 对部分任务是 0；
    # SPT 导出的 quests.json 里 conditions.AvailableForStart 才是完整的解锁条件（等级/商人/前置）
    def load_spt_quests():
        p = os.path.join(DATA, "spt_quests.json")
        if not (os.path.exists(p) and os.path.getsize(p) > 1000):
            url = ("https://raw.githubusercontent.com/sp-tarkov/server/master/"
                   "project/assets/database/templates/quests.json")
            with open(p, "wb") as f:
                f.write(fetch_bytes(url))
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    spt = load_spt_quests()

    # 任务依赖：以 tarkov.dev 的 taskRequirements 为骨架，用 eftarkov.com/task-tree 的边补充。
    # 它的数据更新（含 2026 新任务），但有 13 对「互为前置」的双向环和一批非标准 id，
    # 所以逐条加入并做环检测：会把 A→B 变成成环的就丢掉。
    def build_edges():
        base = {}
        for tid, t in tasks.items():
            for r in (t.get("taskRequirements") or []):
                if r.get("task"):
                    base.setdefault(r["task"], set()).add(tid)
        ef_path = os.path.join(ROOT, "config", "ef_edges.json")
        if not os.path.exists(ef_path):
            return base, 0, 0
        with open(ef_path, encoding="utf-8") as f:
            cand = [(a, b) for a, b in json.load(f).get("edges") or []
                    if a in tasks and b in tasks and a != b]
        def reach(src, dst):
            stack, seen = [src], set()
            while stack:
                n = stack.pop()
                if n == dst:
                    return True
                if n in seen:
                    continue
                seen.add(n)
                for m in base.get(n, ()):
                    stack.append(m)
            return False
        added = skipped = 0
        for a, b in cand:
            if a in base and b in base[a]:
                continue                      # 已有 a→b，重复
            if b in base and a in base[b]:
                skipped += 1                  # 已有 b→a，方向相反，保留我们的
                continue
            if reach(b, a):
                skipped += 1                  # 加进去会成环
                continue
            base.setdefault(a, set()).add(b)
            added += 1
        return base, added, skipped

    merged_edges, ef_added, ef_skipped = build_edges()
    _reqs_map = {}
    for _a, _bset in merged_edges.items():
        for _b in _bset:
            _reqs_map.setdefault(_b, []).append(_a)
    def reqs_of(tid):
        return _reqs_map.get(tid, [])
    print(f"   任务依赖：游戏数据 {sum(len(v) for v in merged_edges.values()) - ef_added} 条"
          f" + eftarkov 补充 {ef_added} 条（跳过冲突/成环 {ef_skipped} 条）")
    def tnorm(tid):
        return (traders_zh.get(tid + " Nickname") or traders_zh.get(tid + " name") or tid)
    # mapId -> norm 映射，供任务点位挂到对应地图
    id2norm = {mid: maps[mid]["normalizedName"] for mid in maps}
    out_tasks = []
    for tid, t in tasks.items():
        zones = []
        for ob in (t.get("objectives") or []):
            for z in (ob.get("zones") or []):
                if not z.get("position"):
                    continue
                zones.append({
                    "mapId": z.get("map"), "map": id2norm.get(z.get("map")),
                    "x": round(z["position"]["x"], 1), "z": round(z["position"]["z"], 1),
                    "type": ob.get("type"),
                    "o": [[round(p["x"], 1), round(p["z"], 1)] for p in (z.get("outline") or [])][:32],
                })
        # --- 解锁条件（SPT AvailableForStart） ---
        conds = ((spt.get(tid) or {}).get("conditions") or {}).get("AvailableForStart") or []
        unl = {"lv": 0, "trader": [], "standing": [], "quests": [], "other": []}
        for c in conds:
            ct = c.get("conditionType")
            if ct == "Level":
                unl["lv"] = max(unl["lv"], int(c.get("value") or 0))
            elif ct == "Quest":
                st = c.get("status") or []
                if 4 in st and c.get("target"):
                    unl["quests"].append(c["target"])
            elif ct == "TraderLoyalty":
                unl["trader"].append({"n": tnorm(c.get("target")), "ll": int(c.get("value") or 0)})
            elif ct == "TraderStanding":
                unl["standing"].append({"n": tnorm(c.get("target")),
                                        "v": c.get("value"), "m": c.get("compareMethod") or ">="})
            elif ct:
                unl["other"].append(ct)
        # 前置任务只信 tarkov.dev：SPT 的 quests.json 是旧版本，而且 BSG 内部任务 id 与
        # 显示编号顺序不一致（SPT 说「惩罚者-1」的前置是「惩罚者-3」，明显错位），
        # 合并会把错误的依赖写进任务链。SPT 只用来补等级/商人等级/声望这些标量条件。
        reqs = reqs_of(tid)
        # 任务涉及的完整地图集合：坐标点位 ∪ 目标声明的 maps ∪ 任务主图。
        # 很多目标（找物品/击杀/撤离）没有 zones 但有 maps，只看 zones 会让这些任务
        # 在任何地图上都不出现（例：「罪证」要找的文件夹在海关，但坐标只有工厂办公区）。
        tmaps = {z["map"] for z in zones if z.get("map")}
        for ob in (t.get("objectives") or []):
            for m in (ob.get("maps") or []):
                n = id2norm.get(m)
                if n:
                    tmaps.add(n)
        if id2norm.get(t.get("map")):
            tmaps.add(id2norm[t.get("map")])
        out_tasks.append({
            "id": tid,
            "n": tasks_zh.get(tid + " name") or tid,
            "d": (tasks_zh.get(tid + " description")
                  or tasks_en.get(tid + " description") or "")[:300],
            "tr": t.get("trader"),
            "m": id2norm.get(t.get("map")),
            "ms": sorted(tmaps),
            "unl": unl,
            "lv": max(t.get("minPlayerLevel") or 0, unl["lv"]),
            "k": bool(t.get("kappaRequired")),
            "lk": bool(t.get("lightkeeperRequired")),
            "f": t.get("factionName"),
            "req": reqs,
            "obj": [{"t": o.get("type"),
                     # 目标文案的翻译键是「纯 objective id」，不是 "<id> description"
                     "d": (tasks_zh.get(o.get("description") or "")
                           or tasks_zh.get(o.get("id", "") + " description") or "")[:200],
                     "c": o.get("count"),
                     # 目标涉及的物品（tarkov.dev 的 objectives[].items 是物品 id 数组）
                     # id 必须一起输出：物品用途反查要按 id 关联藏身处材料，只靠名字会对不上
                     "it": [{"id": x, "n": item_cn(x), "i": item_icon(x)} for x in (o.get("items") or [])][:6],
                     "opt": bool(o.get("optional"))}
                    for o in (t.get("objectives") or [])],
            "z": zones,
            "wiki": t.get("wikiLink") or "",
            # neededKeys 是 [{map: 地图id, keys: [物品id]}]，直接塞给前端只会显示 [object Object]
            "keys": [{"map": map_cn(k.get("map")) or "",
                      "keys": [item_cn(x) for x in (k.get("keys") or [])]}
                     for k in (t.get("neededKeys") or [])],
            "exp": t.get("experience") or 0,
            "rw": (lambda rs: {
                "items": rw_items(rs),
                "standing": rw_standing(rs),
                "skills": rw_skills(rs),
                "unlock": sum(len(rs.get(k) or []) for k in
                              ("traderUnlock", "offerUnlock", "craftUnlock", "achievement")),
            })(t.get("finishRewards") or {}),
        })

    # 合并 eftarkov 攻略点位（人工标注的刷新点，本地私有数据，不进开源仓库）
    gp_path = os.path.join(ROOT, "config", "eft_points.json")
    if os.path.exists(gp_path):
        try:
            gp = json.load(open(gp_path, encoding="utf-8")).get("points") or {}
        except Exception as exc:
            gp = {}
            print(f"[3.5/4] 攻略点位读取失败，跳过：{exc}")
        by_id = {t["id"]: t for t in out_tasks}
        added, touched = 0, set()
        for tid, pts in gp.items():
            t = by_id.get(tid)
            if not t:
                continue
            for p in pts:
                t["z"].append({"map": p["map"], "x": p["x"], "z": p["z"],
                               "type": "guide", "obj": p.get("obj") or ""})
                added += 1
                touched.add(tid)
        print(f"[3.5/4] 合并攻略点位 {added} 个，涉及 {len(touched)} 个任务")

    traders = {tid: (traders_zh.get(tid + " Nickname") or traders_zh.get(tid + " name") or tid)
               for tid in {t["tr"] for t in out_tasks if t.get("tr")}}
    print("[3.6/4] 编译藏身处")
    hideout_raw = fetch("hideout")["data"]
    hz_station_name = {}
    for sid, st in hideout_raw.items():
        hz_station_name[sid] = loc_idx.get(_lk(st.get("name"))) or st["normalizedName"]
    icon_dir = os.path.join(WEB, "hideout")
    os.makedirs(icon_dir, exist_ok=True)
    hideout_out = []
    for sid, st in hideout_raw.items():
        levels = []
        for lv in st.get("levels") or []:
            items = []
            for r in lv.get("itemRequirements") or []:
                attrs = r.get("attributes") or {}
                items.append({
                    "id": r["item"], "n": item_cn(r["item"]), "c": r.get("count", 1),
                    "fir": bool(attrs.get("foundInRaid")),
                    "i": item_icon(r["item"]),
                })
            sts = [{"n": hz_station_name.get(r["station"], r["station"]), "l": r["level"]}
                   for r in lv.get("stationLevelRequirements") or []]
            trs = []
            for r in lv.get("traderRequirements") or []:
                tname = (traders_zh.get(r["trader"] + " Nickname")
                         or traders_zh.get(r["trader"] + " name") or r.get("trader"))
                trs.append({
                    "n": tname,
                    "t": r.get("requirementType") or "level",
                    "op": r.get("compareMethod") or ">=",
                    "v": r.get("value", r.get("level", 0)),
                })
            sks = [{"n": loc_idx.get(_lk(r.get("skill"))) or r.get("skill"), "l": r["level"]}
                   for r in lv.get("skillRequirements") or []]
            levels.append({
                "l": lv["level"], "t": lv.get("constructionTime") or 0,
                "items": items, "st": sts, "tr": trs, "sk": sks,
            })
        # 图标下载（离线可用）
        icon_file = None
        link = st.get("imageLink")
        if link:
            icon_file = "hideout/" + os.path.basename(link)
            dst = os.path.join(WEB, icon_file.replace("/", os.sep))
            if not os.path.exists(dst):
                try:
                    open(dst, "wb").write(fetch_bytes(link))
                except Exception as e:
                    print("   藏身处图标失败", st["normalizedName"], e)
                    icon_file = None
        hideout_out.append({
            "id": sid, "n": hz_station_name.get(sid), "norm": st["normalizedName"],
            "icon": icon_file, "lv": levels,
        })
    hideout_out.sort(key=lambda x: (len(x["lv"]), x["n"]))
    print(f"   {len(hideout_out)} 个设施 / {sum(len(x['lv']) for x in hideout_out)} 个等级")

    print("[3.5/4] 补齐图标")
    def ensure_icons():
        dst_dir = os.path.join(WEB, "icons")
        os.makedirs(dst_dir, exist_ok=True)
        missing = [f for f in ICON_FILES if not os.path.exists(os.path.join(dst_dir, f))]
        for f in missing:
            try:
                open(os.path.join(dst_dir, f), "wb").write(fetch_bytes(ICON_BASE + f))
            except Exception as e:
                print("   图标失败", f, e)
        # 圣诞树图标：复用藏身处「圣诞树」设施图（不是 tarkov.dev 的图标集，单独拷一份）
        xm = os.path.join(dst_dir, "xmas_tree.png")
        src_xm = os.path.join(WEB, "hideout", "station-christmas-tree.png")
        if not os.path.exists(xm) and os.path.exists(src_xm):
            open(xm, "wb").write(open(src_xm, "rb").read())
        print(f"   icons 已有 {len(ICON_FILES) - len(missing)} / 新增 {len(missing)}")
    ensure_icons()

    # 商人头像（任务页顶部的头像条）：tarkov.dev 的 https://assets.tarkov.dev/<traderId>.webp
    def ensure_trader_icons():
        dst = os.path.join(WEB, "traders")
        os.makedirs(dst, exist_ok=True)
        ids = sorted({t.get("tr") for t in out_tasks if t.get("tr")})
        miss = []
        for tid in ids:
            fp = os.path.join(dst, tid + ".webp")
            if os.path.exists(fp) and os.path.getsize(fp) > 500:
                continue
            try:
                with open(fp, "wb") as f:
                    f.write(fetch_bytes("https://assets.tarkov.dev/" + tid + ".webp"))
            except Exception:
                miss.append(tid)
        print(f"   商人头像 {len(ids) - len(miss)}/{len(ids)}")
    ensure_trader_icons()

    # 目标物品图标：编译阶段只查本地，这里统一补齐（带"已存在"判断，二次 build 很快）
    def ensure_obj_icons():
        want = set()
        # 直接从原始任务数据收集物品 id，避免依赖已编译字段
        for tid, t in tasks.items():
            for o in (t.get("objectives") or []):
                for x in (o.get("items") or []):
                    if x in items_db:
                        want.add(x)
        got = 0
        todo = 0
        for iid in sorted(want):
            fp = os.path.join(WEB, "items", iid + ".webp")
            if os.path.exists(fp) and os.path.getsize(fp) > 100:
                got += 1
                continue
            link = (items_db.get(iid) or {}).get("iconLink")
            if not link:
                continue
            todo += 1
            if todo % 50 == 0:
                print(f"      图标补到 {got} 张（第 {todo} 个待下）", flush=True)
            try:
                os.makedirs(os.path.dirname(fp), exist_ok=True)
                with open(fp, "wb") as f:
                    f.write(fetch_bytes(link))
                got += 1
            except Exception:
                pass
        print(f"   目标物品图标 {got}/{len(want)}")
    ensure_obj_icons()

    print("[4/4] 写出前端数据")
    def dump(name, obj, compact=True):
        p = os.path.join(WEB, "data", name)
        with open(p, "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":") if compact else None)
        print(f"   {name:<18} {os.path.getsize(p)/1048576:6.2f} MB")

    dump("maps.json", out_maps)
    dump("tasks.json", out_tasks)
    dump("traders.json", traders)
    dump("hideout.json", hideout_out)

    # ---- 物品用途反查：itemId -> {n, i, hideout[], tasks[]} ----
    # 「这件东西有啥用」是纯数据问题，不需要任何截图识别：
    #   hideout：哪个设施的哪一级要几个、是否必须战局内找到
    #   tasks：  哪个任务的哪个目标要它、要几个
    uses = {}
    def _use(iid, name, icon):
        u = uses.get(iid)
        if not u:
            u = uses[iid] = {"n": name, "i": icon, "hideout": [], "tasks": []}
        return u
    for st in hideout_out:
        for lv in st["lv"]:
            for it in lv["items"]:
                iid = it.get("id")
                if not iid:
                    continue
                u = _use(iid, it.get("n") or "", it.get("i"))
                u["hideout"].append({"id": st["id"], "s": st["n"], "l": lv["l"],
                                     "c": it.get("c", 1), "fir": bool(it.get("fir"))})
    for t in out_tasks:
        # 同一任务的同一物品常同时出现在「找到 X 个」和「上交 X 个」两个目标里，
        # 那是同一批东西的两个阶段，相加会翻倍（实测「本事不是喝出来的」金项链 10+10=20）。
        # 规则：giveItem（上交）优先；同类型取最大值；findItem 在已有 giveItem 时忽略。
        per_task = {}
        for o in t["obj"]:
            is_give = o.get("t") == "giveItem"
            c = o.get("c") or 0
            for it in (o.get("it") or []):
                iid = it.get("id")
                if not iid:
                    continue
                cur = per_task.get(iid)
                if cur is None:
                    per_task[iid] = [c, is_give, it]
                elif is_give and not cur[1]:
                    cur[0], cur[1] = c, True
                elif is_give == cur[1]:
                    cur[0] = max(cur[0], c)
        for iid, (c, _, it) in per_task.items():
            u = _use(iid, it.get("n") or "", it.get("i"))
            # id 是给前端排除「已完成任务」用的，不能只存任务名
            u["tasks"].append({"id": t["id"], "t": t["n"], "tr": t.get("tr"), "c": c})
    # 只留真有用途的（藏身处或任务至少一边命中），去掉纯装饰条目
    uses = {k: v for k, v in uses.items() if v["hideout"] or v["tasks"]}
    both = sum(1 for v in uses.values() if v["hideout"] and v["tasks"])
    print(f"   物品用途 {len(uses)} 种（藏身处+任务都用 {both} 种）")
    dump("item_uses.json", uses)

    # ---- 要不要留：价格 / 藏身处配方 / 商人兑换 ----
    try:
        import sys as _sys
        if ROOT not in _sys.path:
            _sys.path.insert(0, ROOT)
        from gen_keep import build_keep
        build_keep(items_db, items_zh, hideout_out, traders_zh)
    except Exception as e:
        print("   keep.json 生成失败（前端会退回只有任务/藏身处）：", e)

    # 中文地名层：撤离点名自动生成（坐标权威）+ config/landmarks.json 的人工地名（r=1，优先）
    manual_path = os.path.join(ROOT, "config", "landmarks.json")
    manual = {}
    if os.path.exists(manual_path):
        with open(manual_path, encoding="utf-8") as f:
            manual = {k: v for k, v in json.load(f).items() if not k.startswith("_")}
    landmarks = {}
    for key, mk in markers.items():
        seen, items = set(), []
        extract_names = {(e.get("n") or "").strip() for e in mk.get("extracts") or []}
        for e in mk.get("extracts") or []:
            n = (e.get("n") or "").strip()
            if not n or n in seen:
                continue
            seen.add(n)
            # f="*"：撤离点不分楼层，任何一层都显示（否则切到 2F 出口全消失）
            items.append({"n": n, "x": round(e["x"], 1), "z": round(e["z"], 1), "r": 2, "f": "*"})
        # 人工地名 18 游戏单位以内的「撤离点名」让位（同一个门口挂两行字会叠在一起）。
        # 注意：只能删自动项，人工地名之间不能互相删——曾经把灯塔的「度假村」被后来的
        # 「网球场」（相距 8 单位）挤掉了，图上的主要地名凭空消失
        mins = list(manual.get(key) or [])
        items = [x for x in items
                 if all(x["n"] != m["n"] and (x["x"] - m["x"]) ** 2 + (x["z"] - m["z"]) ** 2 > 18 * 18
                        for m in mins)]
        for it in mins:
            seen.add(it["n"])
            row = {"n": it["n"], "x": it["x"], "z": it["z"], "r": it.get("r", 1)}
            if it.get("k"):
                row["k"] = it["k"]          # 社区俗称，前端用不同样式渲染
            if it.get("f"):
                row["f"] = str(it["f"])     # 楼层：2=2F、u=地下，不填=地面
            elif it["n"] in extract_names:
                row["f"] = "*"              # 人工地名与撤离点同名 → 同样不分楼层
            items.append(row)
        landmarks[key] = items
    # 变体图（夜间工厂/疫区/暗实验室/中心区21+）与主图共用同一套坐标，地主名直接继承，
    # 否则这些图要么一片空白、要么只有零星撤离点名
    for key, src in SHARED_VARIANT.items():
        if key not in landmarks or src not in landmarks:
            continue
        merged = {x["n"]: dict(x) for x in landmarks[src]}
        for x in landmarks[key]:
            merged.setdefault(x["n"], x)      # 自己独有的（如夜间工厂的监控地堡大门）保留
        landmarks[key] = list(merged.values())
    dump("landmarks.json", landmarks)

    os.makedirs(os.path.join(WEB, "data", "markers"), exist_ok=True)
    total = 0
    for k, v in markers.items():
        p = os.path.join(WEB, "data", "markers", k + ".json")
        with open(p, "w", encoding="utf-8") as f:
            json.dump(v, f, ensure_ascii=False, separators=(",", ":"))
        total += os.path.getsize(p)
    print(f"   markers/*.json     {total/1048576:6.2f} MB  ({len(markers)} 张图)")
    print(f"\n完成：{len(out_maps)} 张图 / {len(out_tasks)} 个任务 / "
          f"{sum(len(v['extracts']) for v in markers.values())} 个撤离点")


if __name__ == "__main__":
    main()
