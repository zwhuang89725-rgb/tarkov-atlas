#!/usr/bin/env bash
# 把本机 web/ 热修进 Windows 的 app.asar（打包版）。
# 用法：bash scripts/hotfix-asar.sh
# 前置：先 python3 build.py 重新生成 web/data；本脚本只做「基线拉取 → 覆盖 renderer/ → 重打包 → 推送 + 哈希校验 + 备份」。
# 基线永远取对方机器上当前的 app.asar（不要用本地 dist/），并在覆盖前把旧包按版本号备份成 app.asar.v<版本>.<序号>.bak。
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ -f "$ROOT/scripts/sync.local.env" ] && . "$ROOT/scripts/sync.local.env"
WIN="${WIN:?请指定 WIN=user@host}"
ASAR_DIR='C:\Users\zwhuang\TarkovAtlas\resources'
ASAR_REL="C:/Users/zwhuang/TarkovAtlas/resources/app.asar"
TMP="$(mktemp -d /tmp/atlas_hotfix.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
NODE_MOD="$ROOT/desktop/node_modules/@electron/asar"

echo "==> 1/6 拉当前 app.asar 当基线"
scp -o ConnectTimeout=8 "$WIN:$ASAR_REL" "$TMP/base.asar" >/dev/null 2>&1 || { echo "拉 app.asar 失败"; exit 1; }
BASE_SHA=$(sha256sum "$TMP/base.asar" | cut -d' ' -f1)
echo "    base sha256=$BASE_SHA"

node -e "
const asar=require('$NODE_MOD');
asar.extractAll('$TMP/base.asar','$TMP/base');
const v=JSON.parse(asar.extractFile('$TMP/base.asar','package.json').toString()).version;
const app=asar.extractFile('$TMP/base.asar','renderer/app.js').toString();
console.log('    base version='+v+' entries='+asar.listPackage('$TMP/base.asar').length);
" | tee "$TMP/baseinfo.txt"

echo "==> 2/6 覆盖 web/ 到 stage/renderer"
cp -a "$TMP/base" "$TMP/stage"
rsync -a "$ROOT/web/" "$TMP/stage/renderer/"
# 上游已下架的疫区变体图：老 asar 里可能还带着
rm -f "$TMP/stage/renderer/data/markers/infected-lab.json" "$TMP/stage/renderer/data/markers/infected-factory.json"

echo "==> 3/6 差异清单"
diff -rq "$TMP/base/renderer" "$TMP/stage/renderer" | sed "s#$TMP/##" | head -40 || true

echo "==> 4/6 重打包 + 自检"
node -e "
const asar=require('$NODE_MOD');
(async()=>{
  await asar.createPackage('$TMP/stage','$TMP/new.asar');
  const b=asar.listPackage('$TMP/base.asar').length, n=asar.listPackage('$TMP/new.asar').length;
  console.log('    entries base', b, 'new', n);
  const app=asar.extractFile('$TMP/new.asar','renderer/app.js').toString();
  console.log('    app.js 新特征: xmas=', app.includes('xmas_tree'), '| EX_NEAR(等同层错开)=', app.includes('EX_NEAR'), '| pinDump(旧功能)=', app.includes('pinDump'));
})();
" | tee "$TMP/newinfo.txt"
NEW_SHA=$(sha256sum "$TMP/new.asar" | cut -d' ' -f1)
echo "    new sha256=$NEW_SHA"

echo "==> 5/6 上传 + 校验"
ssh -o ConnectTimeout=8 "$WIN" "cmd /c mkdir C:\\hermes-work\\atlas-hotfix" >/dev/null 2>&1 || true
scp -o ConnectTimeout=8 "$TMP/new.asar" "$WIN:C:/hermes-work/atlas-hotfix/app.asar" >/dev/null
RSHA=$(ssh -o ConnectTimeout=8 "$WIN" "cmd /c certutil -hashfile C:\\hermes-work\\atlas-hotfix\\app.asar SHA256" 2>/dev/null | tr -d '\r' | grep -oE '[0-9a-fA-F]{64}' | head -1)
[ "$(echo $RSHA | tr 'A-F' 'a-f')" = "$NEW_SHA" ] || { echo "上传哈希不一致: $RSHA"; exit 1; }
echo "    上传校验 OK"

echo "==> 6/6 备份旧包 + 覆盖 + 复核"
VER=$(sed -n 's/.*base version=\([0-9.]*\) entries.*/\1/p' "$TMP/baseinfo.txt")
MAXBAK=$(ssh -o ConnectTimeout=8 "$WIN" "cmd /c dir /b $ASAR_DIR\\app.asar.v$VER.*.bak" 2>/dev/null | tr -d '\r' | sed -n 's/.*v[0-9.]*\.\([0-9]*\)\.bak/\1/p' | sort -n | tail -1 || true)
NEXT=$(( ${MAXBAK:-0} + 1 ))
BAK="app.asar.v${VER}.${NEXT}.bak"
ssh -o ConnectTimeout=8 "$WIN" "cmd /c copy /Y $ASAR_DIR\\app.asar $ASAR_DIR\\$BAK" >/dev/null
ssh -o ConnectTimeout=8 "$WIN" "cmd /c copy /Y C:\\hermes-work\\atlas-hotfix\\app.asar C:\\Users\\zwhuang\\TarkovAtlas\\resources\\app.asar" >/dev/null
ISHA=$(ssh -o ConnectTimeout=8 "$WIN" "cmd /c certutil -hashfile C:\\Users\\zwhuang\\TarkovAtlas\\resources\\app.asar SHA256" 2>/dev/null | tr -d '\r' | grep -oE '[0-9a-fA-F]{64}' | head -1)
[ "$(echo $ISHA | tr 'A-F' 'a-f')" = "$NEW_SHA" ] || { echo "安装后哈希不一致: $ISHA"; exit 1; }
echo "    已备份为 $BAK，覆盖完成且哈希一致"
echo "    完成。重启 Windows 上的 TarkovAtlas.exe 生效。"
