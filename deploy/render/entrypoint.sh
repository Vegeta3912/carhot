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

mkdir -p "$AIHOT_DATA_DIR"

# 空库时导入种子快照：库里已经有表就跳过，重复启动是安全的。
# `\restrict` 是 pg_dump 16.10+ 输出的元命令，低版本 psql 不认，先剔掉。
if [ "${IMPORT_SEED:-true}" = "true" ] && [ -f deploy/render/seed.sql.gz ]; then
  tables=$(psql "$DATABASE_URL" -Atc "select count(*) from information_schema.tables where table_schema = 'public'" 2>/dev/null || echo unknown)
  if [ "$tables" = "0" ]; then
    echo "[entrypoint] empty database, importing seed"
    gunzip -c deploy/render/seed.sql.gz \
      | sed -e '/^\\restrict /d' -e '/^\\unrestrict /d' \
      | psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 \
      && echo "[entrypoint] seed imported" \
      || echo "[entrypoint] seed import failed; migrations will try to build the schema instead"
  else
    echo "[entrypoint] database has ${tables} tables, skipping seed"
  fi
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
