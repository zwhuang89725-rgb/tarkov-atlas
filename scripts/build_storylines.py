#!/usr/bin/env python3
"""生成「剧情」数据（web/data/storylines.json）。

两个数据源都在 eftarkov.com：

1. 剧情线：/storyline 列表页给出 10 条线的 id，每条 /storyline/<id> 内含目标清单
   （data-target="obj-<hex>" + 序号 + 标题）。注意页面同时输出桌面版和移动版两份
   导航，必须按 objective id 去重，否则步数会翻倍。
2. 地图点位：各图 /map/<mapId> 的内联 JSON 里 category="剧情地点" 的 marker，
   自带 storyline_id / objective_id / 楼层 / 所需钥匙。坐标是图片像素，
   用 build_dolls.py 的同一套配准矩阵换算成游戏坐标。

输出：{ "lines":[{id,name,steps:[{oid,i,t}]}], "points":{<mapNorm>:[{x,z,f,sl,slName,oid,t,rel}]} }
"""
import json
import os
import re
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_dolls import MATRICES, MAPS, extract  # 复用配准矩阵与解析

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "web", "data", "storylines.json")

STORYLINES = [
    ("塔科夫之旅", "68cbd33676fe74b1e80bfd91"),
    ("陨落星辰", "68cbcdc4c964ab83cc0c928e"),
    ("无名者", "6900927ab7d28358f80b9421"),
    ("神秘蓝焰", "68e784b7fa3f1fa3770094ba"),
    ("他们已经来了", "6903d779fdfc4078740a4bd0"),
    ("意外证人", "69052e18e680c2d3e3034d3a"),
    ("探秘迷宫", "68e3a35002661eb2d30ce387"),
    ("Batya", "68da36cf7cff54fc6109874a"),
    ("Boreas", "69d38381cea4b428690ea1d9"),
    ("门票", "68da33fe00868edcb6025ac4"),
]


def fetch(url, tries=3):
    for _ in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=90) as r:
                html = r.read().decode("utf-8", "replace")
            if len(html) > 20000:
                return html
        except Exception as e:
            print("fetch fail", url, e, file=sys.stderr)
    return None


def parse_steps(html):
    objs = {}
    for m in re.finditer(
        r'data-target="obj-([0-9a-f]+)".*?<span class="nav-index[^"]*">(\d+)</span>'
        r'.*?<span class="nav-title[^"]*">([^<]*)</span>', html, re.S):
        oid, idx, title = m.group(1), int(m.group(2)), m.group(3).strip()
        if oid not in objs:
            objs[oid] = {"oid": oid, "i": idx, "t": title}
    return sorted(objs.values(), key=lambda s: s["i"])


def load_key_names():
    p = os.path.join(ROOT, "web", "data", "keep.json")
    try:
        with open(p, encoding="utf-8") as f:
            names = json.load(f).get("names") or {}
        return {k: v[0] for k, v in names.items() if isinstance(v, list) and v}
    except Exception:
        return {}


KEY_NAMES = {}


def parse_unlock(html):
    """剧情解锁方式：页面里 id="unlockListFront" 的区块，story-unlock-count 是方式数，
    每种的标题在 .obj-title 里。多方式时页头有「满足以下任一方式」。
    部分方式的面板是懒加载的，HTML 里可能只渲染前几种，items 会少于 count。"""
    i = html.find('id="unlockListFront"')
    if i < 0:
        return None
    j = html.find("<section", i + 30)
    seg = html[i: j if j > 0 else i + 12000]
    m = re.search(r'story-unlock-count">\s*(\d+)\s*种', seg[:2000])
    cnt = int(m.group(1)) if m else 0
    anyhint = "满足以下任一方式" in seg
    items = []
    for mm in re.finditer(r'class="obj-title[^"]*">([^<]*)</h3>', seg):
        t = re.sub(r"\s+", " ", mm.group(1)).strip()
        if t and t not in items:
            items.append(t)
    items = items[:cnt] if cnt else items
    return {"any": anyhint, "count": cnt, "items": items}


def main():
    global KEY_NAMES
    KEY_NAMES = load_key_names()
    lines = []
    for name, sid in STORYLINES:
        html = fetch(f"https://www.eftarkov.com/storyline/{sid}")
        if not html:
            print("skip", name)
            continue
        steps = parse_steps(html)
        rec = {"id": sid, "name": name, "steps": steps}
        unl = parse_unlock(html)
        if unl:
            rec["unlock"] = unl
        lines.append(rec)
        print(f"{name:12} {len(steps):3} 步")

    points = {}
    for mid, norm in MAPS.items():
        html = fetch(f"https://www.eftarkov.com/map/{mid}")
        if not html:
            continue
        d = extract(html) or {}
        M = MATRICES[norm]
        arr = []
        for mk in d.get("markers", []):
            if mk.get("category") != "剧情地点":
                continue
            sr = (mk.get("story_relations") or [{}])[0]
            px, py = float(mk["x"]), float(mk["y"])
            x = M[0][0] * px + M[0][1] * py + M[2][0]
            z = M[1][0] * px + M[1][1] * py + M[2][1]
            rec = {
                "x": round(x, 1), "z": round(z, 1), "f": str(mk["floor_key"]),
                "sl": sr.get("storyline_id"), "slName": sr.get("storyline_title"),
                "oid": sr.get("objective_id") or sr.get("unlock_id"),
                "t": sr.get("objective_title") or sr.get("unlock_title") or mk.get("title"),
                "rel": sr.get("relation_type"),
            }
            # 需要钥匙的步骤：required_keys 是物品 id 数组，中文名从 keep.json 的 names 查
            ks = json.loads(sr.get("required_keys") or "[]")
            if ks:
                rec["keys"] = [{"id": k, "n": KEY_NAMES.get(k, "钥匙 " + k[:6])} for k in ks]
            arr.append(rec)
        if arr:
            points[norm] = arr
        print(f"{norm:18} 剧情点 {len(arr):3}")

    # 步骤回填「需要钥匙」：同一 objective 可能挂在多个地图点位上
    oid_keys = {}
    for arr in points.values():
        for pt in arr:
            if pt.get("keys") and pt.get("oid"):
                oid_keys.setdefault(pt["oid"], pt["keys"])
    for L in lines:
        for s in L["steps"]:
            if s["oid"] in oid_keys:
                s["keys"] = oid_keys[s["oid"]]

    # 封面图标：每条剧情线的 /uploads/storyline/<id>.webp（约 3-4KB，直接当图标用）
    cover_dir = os.path.join(ROOT, "web", "storylines")
    os.makedirs(cover_dir, exist_ok=True)
    for name, sid in STORYLINES:
        dst = os.path.join(cover_dir, sid + ".webp")
        if os.path.exists(dst):
            continue
        try:
            req = urllib.request.Request(
                "https://www.eftarkov.com/uploads/storyline/" + sid + ".webp",
                headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=60) as r, open(dst, "wb") as f:
                f.write(r.read())
            print("cover", name)
        except Exception as e:
            print("cover fail", name, e, file=sys.stderr)

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump({"lines": lines, "points": points}, f, ensure_ascii=False, separators=(",", ":"))
    total = sum(len(v) for v in points.values())
    print(f"saved {OUT}：{len(lines)} 条线 / {sum(len(l['steps']) for l in lines)} 步 / {total} 个点位")


if __name__ == "__main__":
    main()
