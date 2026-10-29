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
