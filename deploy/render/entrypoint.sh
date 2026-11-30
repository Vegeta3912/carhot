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

# 可公开读取的导入状态标记：写到 web 的静态目录，部署后用
# https://<站点>/render-seed-state.json 即可确认种子是否导入成功（无需容器日志）。
CLIENT_DIR="/app/apps/web/build/client"
SEED_STATE="$CLIENT_DIR/render-seed-state.json"

write_state() {
  # $1 = imported(ok/false/skipped)  $2 = message
  local ok="$1"; local msg="$2"
  local sha="unknown"
  if [ -f /app/seed.sql.gz ]; then
    sha=$(sha256sum /app/seed.sql.gz 2>/dev/null | cut -d' ' -f1) || sha="unknown"
  fi
  mkdir -p "$CLIENT_DIR"
  node -e "const fs=require('fs');fs.writeFileSync(process.argv[1],JSON.stringify({updatedAt:new Date().toISOString(),seedSha:process.argv[2],imported:process.argv[3],message:process.argv[4]},null,2))" "$SEED_STATE" "$sha" "$ok" "$msg" 2>/dev/null || true
}

# 导入镜像内自带的最新种子快照：种子已在构建时 COPY 进镜像（/app/seed.sql.gz），
# 随每次 commit 刷新，不依赖运行时联网下载（jsdelivr/raw 在容器内不可靠，会取到旧快照）。
# 种子用 pg_dump --clean --if-exists 生成，每条建表前自带 DROP TABLE IF EXISTS，
# 所以非空库导入也是安全的，不用区分空库/非空库，也不依赖面板手动加变量。
# 想停掉同步、只保留当前库，把 IMPORT_SEED 设成 false 即可。
# Render 的免费 Postgres 会休眠，冷启动时连接会被拒；先等库可连再导入，避免静默失败。
# `\restrict` 是 pg_dump 16.10+ 输出的元命令，低版本 psql 不认，先剔掉。
# 导入前先 `DROP SCHEMA IF EXISTS pgboss CASCADE`：pgboss（pg-boss 的分区表）用 --clean 逐表删会踩两个坑——
# 分割表主键等约束继承自父表不能直接 DROP、且 job_common/q 分区之间互相 FK 依赖。整片 CASCADE 掉最省事，
# 这样 dump 里所有 pgboss 的 DROP CONSTRAINT/DROP TABLE 都成了空操作。**public 的 FK 约束删除必须保留**：
# 否则 DROP TABLE（如 stories）会因 facts_story_id_fkey 之类依赖失败（这一坑在只导空库时会被掩盖）。
if [ "${IMPORT_SEED:-true}" = "true" ]; then
  SEED_FILE=""
  # 分片种子（GitHub API 对 >10MB 的单文件上传会 401，因此把种子切成 4MB 片逐片提交）。
  # manifest 存在时优先拼接分片并校验 sha256，失败就落到下面的整包种子兜底。
  MANIFEST=""
  for candidate in /app/deploy/render/seed-manifest.json /app/seed-manifest.json deploy/render/seed-manifest.json; do
    if [ -f "$candidate" ]; then MANIFEST="$candidate"; break; fi
  done
  if [ -n "$MANIFEST" ]; then
    CHUNK_DIR="$(dirname "$MANIFEST")/seed-chunks"
    if node -e '
      const fs=require("fs"),crypto=require("crypto");
      const m=JSON.parse(fs.readFileSync(process.argv[1],"utf8"));
      const out=fs.openSync(process.argv[2],"w");
      const hash=crypto.createHash("sha256");
      for(const p of m.parts){
        const buf=fs.readFileSync(process.argv[3]+"/"+p.name);
        hash.update(buf); fs.writeSync(out,buf);
      }
      fs.closeSync(out);
      const got=hash.digest("hex");
      if(got!==m.sha256){console.error("chunk seed sha mismatch",got,m.sha256);process.exit(1);}
      console.log("[entrypoint] chunked seed assembled",m.parts.length,"parts",m.bytes,"bytes");
    ' "$MANIFEST" /tmp/seed-chunks.sql.gz "$CHUNK_DIR"; then
      SEED_FILE=/tmp/seed-chunks.sql.gz
    else
      echo "[entrypoint] chunked seed assembly failed, falling back to single file"
    fi
  fi
  if [ -z "$SEED_FILE" ]; then
    if [ -f /app/seed.sql.gz ]; then
      SEED_FILE=/app/seed.sql.gz
    elif [ -f /app/deploy/render/seed.sql.gz ]; then
      SEED_FILE=/app/deploy/render/seed.sql.gz
    elif [ -f deploy/render/seed.sql.gz ]; then
      SEED_FILE=deploy/render/seed.sql.gz
    fi
  fi
  if [ -n "$SEED_FILE" ] && [ -f "$SEED_FILE" ]; then
    for n in $(seq 1 30); do
      if psql "$DATABASE_URL" -Atc "select 1" >/dev/null 2>&1; then break; fi
      echo "[entrypoint] database not ready yet, waiting ($n/30)"; sleep 4
    done
    echo "[entrypoint] importing bundled seed: $SEED_FILE"
    if { echo "DROP SCHEMA IF EXISTS pgboss CASCADE;"; gunzip -c "$SEED_FILE" | sed -e '/^\\restrict /d' -e '/^\\unrestrict /d'; } | psql "$DATABASE_URL" -q -v ON_ERROR_STOP=1 2>/tmp/seed_import.err; then
      echo "[entrypoint] seed imported"
      write_state "true" "seed imported from $SEED_FILE"
    else
      echo "[entrypoint] seed import failed:"; tail -20 /tmp/seed_import.err 2>/dev/null
      write_state "false" "seed import failed: $(tail -3 /tmp/seed_import.err 2>/dev/null | tr '\n' ' ')"
    fi
  else
    echo "[entrypoint] no seed available, skipping import"
    write_state "false" "no seed file found in image"
  fi
else
  echo "IMPORT_SEED != true, skipping"
  write_state "skipped" "IMPORT_SEED disabled"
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
