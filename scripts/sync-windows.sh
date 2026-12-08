#!/usr/bin/env bash
# 把最新数据与界面同步到 Windows 桌面版
# 用法：WIN=user@host APPDIR='C:/Users/<you>/TarkovAtlas/resources/app' bash scripts/sync-windows.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# 本地私有配置（不进仓库）：WIN=... / APPDIR=...
[ -f "$ROOT/scripts/sync.local.env" ] && . "$ROOT/scripts/sync.local.env"

WIN="${WIN:?请用 WIN=user@host 指定目标机}"
APPDIR="${APPDIR:?请用 APPDIR=... 指定桌面版 resources/app 目录}"
SSH_OPTS="-o ConnectTimeout=8"

echo "==> 1/3 重新编译数据"
( cd "$ROOT" && python3 build.py )

echo "==> 2/3 同步渲染层到 $WIN"
scp $SSH_OPTS -r "$ROOT/web/." "$WIN:$APPDIR/renderer/" >/dev/null

echo "==> 3/3 同步主进程与说明"
# 按 desktop/*.js 枚举，别手写白名单：漏拷一个模块就是运行时 Cannot find module
for f in "$ROOT"/desktop/*.js; do
  scp $SSH_OPTS "$f" "$WIN:$APPDIR/$(basename "$f")" >/dev/null
done
scp $SSH_OPTS "$ROOT/desktop/package.json" "$WIN:$APPDIR/package.json" >/dev/null
scp $SSH_OPTS "$ROOT/desktop/README.txt" "$WIN:$(dirname "$APPDIR")/README.txt" >/dev/null

echo "完成。重启 Windows 上的 TarkovAtlas.exe 生效。"
