    # BTR 追踪：站点坐标 + 各路线的到站时刻表（时刻以「战局剩余秒数」表示）。
    # 站点坐标来自 tarkov.dev 的 btrStops（与地图同一坐标系统），时刻表是游戏固有数据。
    btr_path = os.path.join(ROOT, "config", "btr_schedule.json")
    if os.path.exists(btr_path):
        with open(btr_path, encoding="utf-8") as f:
            btr = json.load(f)
        dump("btr.json", btr.get("maps") or {})
    else:
        print("   跳过 BTR：config/btr_schedule.json 不存在")

