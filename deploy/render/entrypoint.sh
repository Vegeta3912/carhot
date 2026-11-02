#!/bin/sh
# Render 上只起 api 与 web：迁移在这里跑（Render 免费层没有 preDeployCommand），
# 采集与模型分析留在本地机器，不在此容器内运行。
set -eu

export WEB_HOST="${WEB_HOST:-0.0.0.0}"
export WEB_PORT="${PORT:-3000}"
export API_HOST="${API_HOST:-127.0.0.1}"
export API_PORT="${API_PORT:-3001}"
export API_BASE_URL="${API_BASE_URL:-http://127.0.0.1:${API_PORT}}"
export AIHOT_DATA_DIR="${AIHOT_DATA_DIR:-/tmp/data}"
# Render 的托管 Postgres 强制 SSL；裸 psql 不带 sslmode 会被拒，导致 seed import 静默失败。
export PGSSLMODE="${PGSSLMODE:-require}"

mkdir -p "$AIHOT_DATA_DIR"

# 导入种子快照：IMPORT_SEED=true（默认）时，每次部署都把远端库同步成本地最新快照。
# 种子优先从 GitHub 拉取最新版（绕过镜像构建缓存，避免一直导入旧快照），
# 拉取失败再回退到镜像内自带的 seed.sql.gz。
# 种子用 pg_dump --clean --if-exists 生成，每条建表前自带 DROP TABLE IF EXISTS，
# 所以非空库导入也是安全的，不用区分空库/非空库，也不依赖面板手动加变量。
# 想停掉同步、只保留当前库，把 IMPORT_SEED 设成 false 即可。
# Render 的免费 Postgres 会休眠，冷启动时连接会被拒；先等库可连再导入，避免静默失败。
# `\restrict` 是 pg_dump 16.10+ 输出的元命令，低版本 psql 不认，先剔掉。
# 启动诊断写进 web 静态目录，部署后 curl https://<站>/render-boot.txt 即可看到容器内实况。
BOOT_LOG=/app/build/client/render-boot.txt
mkdir -p "$(dirname "$BOOT_LOG")"
echo "boot $(date -u +%FT%TZ) IMPORT_SEED=${IMPORT_SEED:-true}" > "$BOOT_LOG"

if [ "${IMPORT_SEED:-true}" = "true" ]; then
  SEED_URL="${SEED_URL:-https://raw.githubusercontent.com/Vegeta3912/carhot/main/deploy/render/seed.sql.gz}"
  SEED_FILE=""
  echo "[entrypoint] fetching latest seed from $SEED_URL" | tee -a "$BOOT_LOG"
  if node -e 'const u=process.env.SEED_URL;fetch(u).then(r=>{if(!r.ok)throw new Error("HTTP "+r.status);return r.arrayBuffer()}).then(b=>require("fs").writeFileSync("/tmp/seed.sql.gz",Buffer.from(b))).catch(e=>{console.error("download failed:",e.message);process.exit(1)})' 2>/dev/null && [ -s /tmp/seed.sql.gz ]; then
    SEED_FILE=/tmp/seed.sql.gz
    echo "[entrypoint] downloaded seed ($(wc -c < /tmp/seed.sql.gz) bytes) from $SEED_URL" | tee -a "$BOOT_LOG"
  elif [ -f deploy/render/seed.sql.gz ]; then
    SEED_FILE=deploy/render/seed.sql.gz
    echo "[entrypoint] download failed, falling back to bundled seed $(wc -c < deploy/render/seed.sql.gz) bytes" | tee -a "$BOOT_LOG"
  else
    echo "[entrypoint] no seed available, skipping import" | tee -a "$BOOT_LOG"
  fi
  if [ -n "$SEED_FILE" ] && [ -f "$SEED_FILE" ]; then
    READY="no"
    for n in $(seq 1 30); do
      if psql "$DATABASE_URL" -Atc "select 1" >/dev/null 2>&1; then READY="yes"; break; fi
      echo "[entrypoint] database not ready yet, waiting ($n/30)" | tee -a "$BOOT_LOG"; sleep 4
    done
    echo "db_ready=$READY before import" | tee -a "$BOOT_LOG"
    if gunzip -c "$SEED_FILE" \
      | sed -e '/^\\restrict /d' -e '/^\\unrestrict /d' \
      | psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 2>>"$BOOT_LOG"; then
      echo "seed imported OK, articles=$(psql "$DATABASE_URL" -Atc "select count(*) from articles" 2>/dev/null)" | tee -a "$BOOT_LOG"
    else
      echo "seed import FAILED" | tee -a "$BOOT_LOG"
    fi
  fi
else
  echo "IMPORT_SEED != true, skipping" | tee -a "$BOOT_LOG"
fi

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "[entrypoint] applying migrations"
  node scripts/migrate.ts || echo "[entrypoint] migrations failed; starting anyway so the logs stay readable"
fi

echo "[entrypoint] api :$API_PORT, web :$WEB_PORT"
node apps/api/src/main.ts &
api_pid=$!
node apps/web/server.ts &
web_pid=$!

shutdown() {
  kill -TERM "$web_pid" "$api_pid" 2>/dev/null || true
  wait 2>/dev/null || true
  exit 0
}
trap shutdown TERM INT

while kill -0 "$api_pid" 2>/dev/null && kill -0 "$web_pid" 2>/dev/null; do
  sleep 5
done

echo "[entrypoint] a child exited; shutting the container down"
shutdown
