#!/usr/bin/env python3
"""生成「玩偶刷点」数据（web/data/dolls.json）。

数据来源：eftarkov.com 的地图页（每张图页面内联一段 JSON，含 markers）。
tarkov.dev 的 lootLoose 只收录 320 种散落物品，不含这 9 种玩偶，故只能用 eftarkov。

坐标：eftarkov 的 marker 是它自己底图的像素坐标，和游戏坐标(x,z)不同源，
必须配准。做法是用「任务地点」标记锚定：eftarkov 的 marker 带 task_id，
Atlas 的 tasks.json 里同一任务有精确的游戏坐标；用最近邻 + 阈值逐级收紧的
ICP 迭代拟合仿射矩阵，最终中位误差 0.05~0.3 米（中心区 3 米）。

矩阵已固化在 MATRICES 里——eftarkov 重画底图时才需要重跑配准。
重跑：python3 scripts/build_dolls.py            # 会重新抓页面并只用固化矩阵
      python3 scripts/build_dolls.py --refit    # 重新拟合矩阵（需要 tasks.json）

输出结构：{ "<地图norm>": [ {"x":..,"z":..,"f":"<楼层>"} ] }
楼层 f：-1 地下、1 起往上，与 Atlas 的 floorList 用 floorNumOf() 对齐。
"""
import json
import os
import re
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
OUT = os.path.join(ROOT, "web", "data", "dolls.json")

MAPS = {
    "653e6760052c01c1c805532f": "ground-zero",
    "55f2d3fd4bdc2d5f408b4567": "factory",
    "56f40101d2720b2a4d8b45d6": "customs",
    "5704e3c2d2720bac5b8b4567": "woods",
    "5704e4dad2720bb55b8b4567": "lighthouse",
    "5704e554d2720bac5b8b456e": "shoreline",
    "5714dbc024597771384a510d": "interchange",
    "5704e5fad2720bc05b8b4567": "reserve",
    "5714dc692459777137212e12": "streets-of-tarkov",
}

# 像素 -> 游戏坐标：[ [a,b],[c,d],[e,f] ]  (x = a*px + b*py + e ; z = c*px + d*py + f)
MATRICES = {
    "ground-zero": [[-0.479840, 0.006434], [0.012152, 0.494939], [282.062, -148.912]],
    "factory": [[0.002528, -0.100307], [-0.102261, -0.000841], [83.451, 81.785]],
    "customs": [[-0.500182, -0.001601], [0.002446, 0.502851], [799.412, -299.695]],
    "woods": [[-0.503544, -0.000331], [0.000905, 0.503379], [602.575, -924.106]],
    "lighthouse": [[-1.006677, -0.004351], [0.002600, 1.002412], [552.435, -1047.599]],
    "shoreline": [[-0.998765, 0.002821], [-0.002027, 0.995608], [568.641, -450.479]],
    "interchange": [[-0.498606, -0.009988], [0.004020, 0.496920], [576.145, -470.384]],
    "reserve": [[-0.480575, 0.128482], [0.129420, 0.477210], [222.412, -324.323]],
    "streets-of-tarkov": [[-0.497317, 0.000768], [0.002642, 0.497127], [326.565, -307.183]],
}   # 配准残差：中位 0.05~0.3 米（中心区 3 米、工厂 1.3~2.6 米）


def fetch(mid, tries=3):
    url = f"https://www.eftarkov.com/map/{mid}"
    for _ in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=90) as r:
                html = r.read().decode("utf-8", "replace")
            if len(html) > 50000:
                return html
        except Exception as e:
            print("fetch fail", mid, e, file=sys.stderr)
    return None


def extract(html):
    i = html.find('{"mapId"')
    if i < 0:
        return None
    depth, ins, esc = 0, False, False
    for j in range(i, len(html)):
        c = html[j]
        if ins:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                ins = False
        else:
            if c == '"':
                ins = True
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
                if depth == 0:
                    return json.loads(html[i:j + 1])
    return None


def convert(html, M):
    d = extract(html)
    dolls = [m for m in d["markers"] if m.get("category") == "塔科夫玩偶"]
    out = []
    for m in dolls:
        px, py = float(m["x"]), float(m["y"])
        x = M[0][0] * px + M[0][1] * py + M[2][0]
        z = M[1][0] * px + M[1][1] * py + M[2][1]
        out.append({"x": round(x, 1), "z": round(z, 1), "f": str(m["floor_key"])})
    return out


def main():
    refit = "--refit" in sys.argv
    if refit:
        raise SystemExit("--refit 需要 numpy 与 tasks.json；见 tarkov-atlas-ops 技能里的 ICP 流程")
    if not MATRICES:
        raise SystemExit("MATRICES 为空：先把配准结果填进本脚本")
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    data = {}
    for mid, norm in MAPS.items():
        html = fetch(mid)
        if not html:
            print("skip", norm)
            continue
        pts = convert(html, MATRICES[norm])
        data[norm] = pts
        print(f"{norm:18} {len(pts):3} 点")
    # 「中心区 21+」与「中心区」是同一张图（玩家等级门槛不同，刷点一样），
    # Atlas 里两张图用不同 norm（ground-zero / ground-zero-21），数据必须都有键
    if "ground-zero" in data:
        data["ground-zero-21"] = list(data["ground-zero"])
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    print("saved", OUT, sum(len(v) for v in data.values()), "points")


if __name__ == "__main__":
    main()
