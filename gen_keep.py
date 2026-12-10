#!/usr/bin/env python3
"""生成「要不要留」用的数据：web/data/keep.json

数据来源（与 build.py 同源，全部公开）：
  json.tarkov.dev/regular/items   价格 / 跳蚤等级门槛 / 手册基准价
  json.tarkov.dev/regular/crafts  藏身处配方（214 条）
  json.tarkov.dev/regular/barters 商人兑换（888 条）

输出结构（前端一次载入，运行时建索引）：
  names  {itemId: [中文名, 图标相对路径]}
  price  {itemId: [跳蚤均价, 最低挂单价, 挂单数, 跳蚤等级门槛, 手册基准价]}
  crafts [{p:产物id, pc:产物数量, st:设施id, lv:设施等级, t:秒, ing:[[材料id,数量,是否工具]]}]
  barters[{tr:商人id, lv:商人等级, off:换得物品id, oc:数量, tk:解锁任务id|null, req:[[材料id,数量]]}]
  stations {设施id: 中文名}
  traders  {商人id: 中文名}

单独跑：python3 gen_keep.py      （用 data/ 里的缓存，缺就现拉）
build.py 里会调用 build_keep() 保持同一条产线。
"""
import json
import os
import time
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
ROOT = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(ROOT, "data")
WEB = os.path.join(ROOT, "web")
BASE = "https://json.tarkov.dev/regular/"


def _cached(name):
    """优先用 data/ 缓存，没有就下载（只存缓存，不改动原始文件语义）。"""
    path = os.path.join(DATA, name + ".json")
    if os.path.exists(path) and os.path.getsize(path) > 1000:
        return json.load(open(path, encoding="utf-8"))
    req = urllib.request.Request(BASE + name, headers={
        "User-Agent": UA, "Referer": "https://tarkov.dev/",
        "Accept": "application/json, text/plain, */*"})
    with urllib.request.urlopen(req, timeout=180) as r:
        raw = r.read()
    open(path, "wb").write(raw)
    print(f"  fetched {name}.json  {len(raw)/1048576:.1f} MB")
    return json.loads(raw)


def build_keep(items_db, items_zh, hideout_out, traders_zh, out_path=None):
    """items_db: {id: raw item}；items_zh: {key: 中文}；hideout_out: build.py 的设施列表
    traders_zh: {key: 中文}；返回写出的 dict。"""
    crafts_raw = _cached("crafts").get("data") or []
    barters_raw = _cached("barters").get("data") or []

    # 名字键形如 "<id> Name"，图标在 web/items/<id>.webp
    def zh_name(iid, raw=None):
        v = items_zh.get(iid + " Name")
        if v:
            return v
        raw = raw or items_db.get(iid) or {}
        return items_zh.get(raw.get("name")) or raw.get("normalizedName") or iid

    def icon_rel(iid):
        p = os.path.join(WEB, "items", iid + ".webp")
        return ("items/" + iid + ".webp") if os.path.exists(p) else ""

    stations = {}
    for st in hideout_out or []:
        if st.get("id"):
            # [中文名, 图标相对路径] —— 图标由 build.py 下到 web/hideout/
            stations[st["id"]] = [st.get("n") or st["id"], st.get("icon") or ""]

    traders = {}
    for k, v in (traders_zh or {}).items():
        if k.endswith(" Nickname"):
            traders[k[: -len(" Nickname")]] = v

    # ---- 全量名字 + 价格 ----
    names, price = {}, {}
    for iid, raw in (items_db or {}).items():
        n = zh_name(iid, raw)
        ic = icon_rel(iid)
        if n and n != iid:
            names[iid] = [n, ic]
        price[iid] = [
            raw.get("avg24hPrice") or 0,
            raw.get("lastLowPrice") or 0,
            raw.get("lastOfferCount") or 0,
            raw.get("minLevelForFlea") if raw.get("minLevelForFlea") is not None else -1,
            raw.get("basePrice") or 0,
        ]

    # ---- 配方：以「产物」为锚，材料表完整放进同一条 ----
    crafts = []
    for c in crafts_raw:
        prod = (c.get("productItem") or {})
        pid = prod.get("item")
        if not pid:
            continue
        ing = []
        for it in c.get("requiredItems") or []:
            if not it.get("item"):
                continue
            ing.append([it["item"], it.get("count") or 1,
                        1 if (it.get("attributes") or {}).get("tool") else 0])
        crafts.append({
            "p": pid, "pc": prod.get("count") or 1,
            "st": c.get("station"), "lv": c.get("level") or 1,
            "t": c.get("duration") or 0, "ing": ing,
        })

    # ---- 兑换：以「换得物品」为锚 ----
    barters = []
    for b in barters_raw:
        off = (b.get("offeredItem") or {})
        if not off.get("item"):
            continue
        req = [[it["item"], it.get("count") or 1]
               for it in (b.get("requiredItems") or []) if it.get("item")]
        barters.append({
            "tr": b.get("trader"), "lv": b.get("minTraderLevel") or 1,
            "off": off["item"], "oc": off.get("count") or 1,
            "tk": b.get("taskUnlock"), "req": req,
        })

    # 名字表补齐配方/兑换里出现、但 items_db 没覆盖的 id（理论上不会有，防一手）
    for c in crafts:
        for x in [c["p"]] + [i[0] for i in c["ing"]]:
            if x not in names:
                names[x] = [zh_name(x), icon_rel(x)]
    for b in barters:
        for x in [b["off"]] + [i[0] for i in b["req"]]:
            if x not in names:
                names[x] = [zh_name(x), icon_rel(x)]

    out = {"names": names, "price": price, "crafts": crafts,
           "barters": barters, "stations": stations, "traders": traders,
           "price_at": int(time.time() * 1000)}

    p = out_path or os.path.join(WEB, "data", "keep.json")
    with open(p, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(f"   keep.json          {os.path.getsize(p)/1048576:6.2f} MB"
          f"（价格 {len(price)} · 配方 {len(crafts)} · 兑换 {len(barters)}）")
    return out


def _fresh(name):
    """强制下载，不吃 data/ 缓存（价格要新的）。同时回写缓存，别让缓存一直是旧的。"""
    req = urllib.request.Request(BASE + name, headers={
        "User-Agent": UA, "Referer": "https://tarkov.dev/",
        "Accept": "application/json, text/plain, */*"})
    with urllib.request.urlopen(req, timeout=180) as r:
        raw = r.read()
    open(os.path.join(DATA, name + ".json"), "wb").write(raw)
    print(f"  fetched {name}.json  {len(raw)/1048576:.1f} MB")
    return json.loads(raw)


def refresh_prices(out_path=None):
    """只刷新价格段：拉最新 items，替换 keep.json 的 price / price_at，配方与兑换原样不动。
    网页版靠这条 cron 保持最新（桌面版自己按需拉）。"""
    p = out_path or os.path.join(WEB, "data", "keep.json")
    old = json.load(open(p, encoding="utf-8"))
    items_db = _fresh("items")["data"].get("items") or {}
    price = {}
    for iid, raw in items_db.items():
        lv = raw.get("minLevelForFlea")
        price[iid] = [
            raw.get("avg24hPrice") or 0,
            raw.get("lastLowPrice") or 0,
            raw.get("lastOfferCount") or 0,
            -1 if lv is None else lv,
            raw.get("basePrice") or 0,
        ]
    old["price"] = price
    old["price_at"] = int(time.time() * 1000)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(old, f, ensure_ascii=False, separators=(",", ":"))
    print(f"   keep.json 价格已刷新 {os.path.getsize(p)/1048576:6.2f} MB（{len(price)} 种）")
    return old


if __name__ == "__main__":
    import sys
    if "--prices-only" in sys.argv:
        refresh_prices()
        sys.exit(0)
    items_raw = _cached("items")["data"]
    items_db = items_raw.get("items") or {}
    items_zh = _cached("items_zh")["data"]
    hideout_path = os.path.join(WEB, "data", "hideout.json")
    hideout_out = json.load(open(hideout_path, encoding="utf-8")) if os.path.exists(hideout_path) else []
    traders_zh = _cached("traders_zh")["data"]
    build_keep(items_db, items_zh, hideout_out, traders_zh)
