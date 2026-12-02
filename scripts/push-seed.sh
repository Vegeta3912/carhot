#!/usr/bin/env bash
# 把本地数据库导成瘦身种子，然后推到仓库分片并让 GitHub Actions 把它导进线上 Neon 库。
# 为什么不在本机直接导：本机上行 ~100KB/s，190MB 的 SQL 要摊一个多小时，白天跑会把办公网占满；
# GitHub 托管 runner 和 Neon（us-east-2）同区，几分钟导完。
# 用法：bash scripts/push-seed.sh                    （automation 每天 17:00 调用，默认 ci 模式）
#       NEON_SYNC=local bash scripts/push-seed.sh    （本机直连写 Neon，仅应急/没 runner 时）
# 背景：git push 与 GitHub API 的 >10MB 单文件上传在本机都会失败（408/401），
#       所以切成 4MB 分片逐片上传，导入端按 seed-manifest.json 拼接校验。
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

DB_URL="${LOCAL_DB_URL:-postgres://p30040430206@127.0.0.1:5432/carhot}"
OWNER_REPO="Vegeta3912/carhot"
BRANCH="main"
CHUNK_DIR="$REPO/deploy/render/seed-chunks"
MANIFEST="$REPO/deploy/render/seed-manifest.json"
# Neon 线上库连接串（直连端点，勿用 -pooler）。放在仓库根 .neon-url，已 gitignore。
NEON_URL_FILE="$REPO/.neon-url"
SHA_FILE="$REPO/.neon-last-sha"
NEON_SYNC="${NEON_SYNC:-ci}"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

log() { printf '[push-seed] %s\n' "$*"; }

# 全量导入会重建 Neon 的表。先把云端采集、但本机还没有的稿子收回来，
# 否则这部分只存在于 Neon 的新闻会被下一次导入抹掉。失败就中止，宁可不推。
if [ -f "$REPO/scripts/cloud-ingest.mjs" ]; then
  log "回收云端采集的稿件"
  node --env-file-if-exists=.env "$REPO/scripts/cloud-ingest.mjs"
fi

# 只排除纯运维日志表；analyses / publications / selected_ledger 等线上展示依赖的表必须保留。
EXCLUDE=(receipt_attempts receipts job_runs fetch_runs ingest_events delivery_leases deliveries \
         audit_log admin_sessions article_discoveries article_revisions grouping_decisions \
         selectbench_results selectbench_runs translation_attempts source_catchups)
ARGS=()
for t in "${EXCLUDE[@]}"; do ARGS+=(--exclude-table-data="public.$t"); done

log "导出数据库"
pg_dump "$DB_URL" --clean --if-exists --no-owner --no-privileges --no-comments "${ARGS[@]}" \
  | gzip -9 > "$TMP/seed.sql.gz"
SIZE=$(stat -f%z "$TMP/seed.sql.gz")
LOCAL_SHA=$(shasum -a 256 "$TMP/seed.sql.gz" | awk '{print $1}')
log "种子 $SIZE bytes sha=$LOCAL_SHA"

# 与上次同步的种子完全一致就没必要重导：线上库导入一次要几分钟，天天白跑没必要。
if [ -f "$SHA_FILE" ] && [ "$(cat "$SHA_FILE")" = "$LOCAL_SHA" ]; then
  log "种子与上次同步一致，跳过"
  exit 0
fi

if [ "$NEON_SYNC" = "local" ]; then
  NEON_URL=""
  if [ -n "${NEON_DATABASE_URL:-}" ]; then NEON_URL="$NEON_DATABASE_URL"
  elif [ -f "$NEON_URL_FILE" ]; then NEON_URL="$(tr -d '[:space:]' < "$NEON_URL_FILE")"
  fi
  [ -n "$NEON_URL" ] || { log "缺少 Neon 连接串（$NEON_URL_FILE）"; exit 1; }
  # 导入前先 DROP SCHEMA pgboss CASCADE：分区表用 --clean 逐表删会踩
  # 「约束继承自父表不能直接 DROP」与分区互 FK 两个坑，整片 CASCADE 最省事。
  # 期间站点会报错几分钟（表被重建）。
  log "本机直连写 Neon（上行 100KB/s 时约 1 小时）"
  { echo "DROP SCHEMA IF EXISTS pgboss CASCADE;"
    gunzip -c "$TMP/seed.sql.gz" | sed -e '/^\\restrict /d' -e '/^\\unrestrict /d'
  } | psql "$NEON_URL" -q -v ON_ERROR_STOP=1
  printf '%s' "$LOCAL_SHA" > "$SHA_FILE"
  log "Neon 已更新"
  exit 0
fi

# 远端 manifest 里记录了上次的 sha256；一样就跳过，避免无意义地重传 40MB。
REMOTE_SHA=$(gh api "repos/$OWNER_REPO/contents/deploy/render/seed-manifest.json?ref=$BRANCH" \
  --jq '.content' 2>/dev/null | base64 -d 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("sha256",""))' 2>/dev/null || true)
if [ "$REMOTE_SHA" = "$LOCAL_SHA" ]; then
  log "仓库种子已是最新 ($LOCAL_SHA)，跳过推送"
  exit 0
fi

log "切分 4MB 分片"
rm -rf "$CHUNK_DIR" && mkdir -p "$CHUNK_DIR"
split -b 4m "$TMP/seed.sql.gz" "$CHUNK_DIR/part-"

log "逐片上传 GitHub"
declare -a TREE_ENTRIES=()
for f in "$CHUNK_DIR"/part-*; do
  name=$(basename "$f")
  json=$(python3 -c '
import json,base64,sys
print(json.dumps({"content":base64.b64encode(open(sys.argv[1],"rb").read()).decode(),"encoding":"base64"}))
' "$f")
  sha=$(gh api "repos/$OWNER_REPO/git/blobs" --method POST --input <(printf '%s' "$json") --jq '.sha')
  [ -n "$sha" ] || { log "上传失败: $name"; exit 1; }
  TREE_ENTRIES+=("{\"path\":\"deploy/render/seed-chunks/$name\",\"mode\":\"100644\",\"type\":\"blob\",\"sha\":\"$sha\"}")
  log "  $name $sha"
done

SHA256="$LOCAL_SHA"
python3 - "$SHA256" "$SIZE" "$CHUNK_DIR" "$MANIFEST" <<'PY'
import json, os, sys
sha, size, chunk_dir, manifest = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
parts = sorted(f for f in os.listdir(chunk_dir) if f.startswith("part-"))
json.dump({"format":"chunked-seed-v1","parts":[{"name":p} for p in parts],"sha256":sha,"bytes":size},
          open(manifest,"w"), indent=2)
PY
MANIFEST_SHA=$(python3 -c '
import json,sys
print(json.dumps({"content":open(sys.argv[1]).read(),"encoding":"utf-8"}))
' "$MANIFEST" | gh api "repos/$OWNER_REPO/git/blobs" --method POST --input /dev/stdin --jq '.sha')
TREE_ENTRIES+=("{\"path\":\"deploy/render/seed-manifest.json\",\"mode\":\"100644\",\"type\":\"blob\",\"sha\":\"$MANIFEST_SHA\"}")

# entrypoint 的拼接逻辑也一并推上去（只在首次或改动时变；无变化则 blob sha 相同，无害）。
ENTRYSHA=$(python3 -c '
import json,sys
print(json.dumps({"content":open(sys.argv[1]).read(),"encoding":"utf-8"}))
' deploy/render/entrypoint.sh | gh api "repos/$OWNER_REPO/git/blobs" --method POST --input /dev/stdin --jq '.sha')
TREE_ENTRIES+=("{\"path\":\"deploy/render/entrypoint.sh\",\"mode\":\"100755\",\"type\":\"blob\",\"sha\":\"$ENTRYSHA\"}")

log "创建 tree / commit"
BASE=$(gh api "repos/$OWNER_REPO/git/ref/heads/$BRANCH" --jq '.object.sha')
TREE_JSON=$(printf '%s\n' "${TREE_ENTRIES[@]}" | python3 -c '
import sys,json
print(json.dumps({"base_tree":sys.argv[1],"tree":[json.loads(l) for l in sys.stdin if l.strip()]}))
' "$BASE")
NEWTREE=$(gh api "repos/$OWNER_REPO/git/trees" --method POST --input <(printf '%s' "$TREE_JSON") --jq '.sha')
COMMIT=$(python3 -c '
import json,sys
print(json.dumps({"message":"chore: 刷新 Render 种子 "+sys.argv[1],"tree":sys.argv[2],"parents":[sys.argv[3]]}))
' "$(date +%F)" "$NEWTREE" "$BASE" | gh api "repos/$OWNER_REPO/git/commits" --method POST --input /dev/stdin --jq '.sha')
gh api "repos/$OWNER_REPO/git/refs/heads/$BRANCH" --method POST --input <(printf '{"sha":"%s"}' "$COMMIT") >/dev/null

log "完成 commit ${COMMIT}"

# 种子进了仓库，让 runner 把数据导进 Neon（站点读的就是这个库，不需要重新部署）。
log "触发 GitHub Actions 导入 Neon"
gh workflow run sync-neon.yml --repo "$OWNER_REPO" --ref "$BRANCH" || {
  log "触发失败，可手动：gh workflow run sync-neon.yml --repo $OWNER_REPO"
  exit 1
}
log "已触发；进度看 https://github.com/$OWNER_REPO/actions/workflows/sync-neon.yml"
