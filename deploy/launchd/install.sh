#!/bin/bash
# Installs CarHOT's LaunchAgents: api, web, worker (kept running while you are logged in)
# archive (10:20 weekdays, exports the day's data to ../CarHOT归档) and
# weekly (Monday 10:40, turns last week's archive into 创新线索周报).
# 采集不需要单独的定时任务：.env 里 COLLECT_ENABLED=true 时，worker 自己按各信源的
# interval_minutes 抓取（sources.json 里是 1440 分钟，即每天一次）。
# 不要再加「每天定时手工采集」那种任务：COLLECT_ENABLED=false 时 worker 不会注册正文抽取
# （registerExtractionJobs 只在 registerSourceJobs 里被调用），文章会一直停在 content.extract-body。
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NODE="${NODE_BIN:-/opt/homebrew/bin/node}"
LOGDIR="$HOME/Library/Logs/CarHOT"
AGENTS="$HOME/Library/LaunchAgents"
LABELS=(api web worker archive weekly)

if [ ! -x "$NODE" ]; then
  echo "找不到 node：${NODE}（用 NODE_BIN=/path/to/node 指定）" >&2
  exit 1
fi
NODE_VERSION="$("$NODE" -p 'process.versions.node')"
if [ "$(printf '%s\n' "$NODE_VERSION" 24.11 | sort -V | head -1)" != "24.11" ]; then
  echo "node $NODE_VERSION 低于框架要求的 24.11：$NODE" >&2
  exit 1
fi
if [ ! -f "$REPO/.env" ]; then
  echo "$REPO/.env 不存在，先跑 npm run init:env 或手动创建" >&2
  exit 1
fi

mkdir -p "$LOGDIR" "$AGENTS"
echo "仓库：$REPO"
echo "node：${NODE}（${NODE_VERSION}）"
echo "日志：$LOGDIR"

FAILED=()
for label in "${LABELS[@]}"; do
  template="$REPO/deploy/launchd/carhot-$label.plist.in"
  target="$AGENTS/com.carhot.$label.plist"
  sed -e "s|__NODE__|$NODE|g" -e "s|__REPO__|$REPO|g" -e "s|__LOGDIR__|$LOGDIR|g" \
    "$template" > "$target"
  launchctl bootout "gui/$UID/com.carhot.$label" 2>/dev/null || true
  # bootout 之后立刻 bootstrap 同一个 label，launchd 偶尔会返回
  # "Bootstrap failed: 5: Input/output error"；等一拍再试一次即可。
  sleep 1
  if ! launchctl bootstrap "gui/$UID" "$target" 2>/dev/null; then
    sleep 2
    if ! launchctl bootstrap "gui/$UID" "$target" 2>"$LOGDIR/boot-$label.err"; then
      echo "⚠️  com.carhot.$label 加载失败：$(cat "$LOGDIR/boot-$label.err" 2>/dev/null)" >&2
      FAILED+=("$label")
      continue
    fi
  fi
  echo "已加载 com.carhot.$label"
done

echo
if [ ${#FAILED[@]} -gt 0 ]; then
  echo "以下服务没装上：${FAILED[*]}" >&2
  echo "单独重试：launchctl bootstrap gui/\$UID ~/Library/LaunchAgents/com.carhot.<名称>.plist" >&2
  exit 1
fi
echo "完成。检查："
echo "  launchctl list | grep carhot"
echo "  日志：tail -f \"$LOGDIR/worker.log\""
echo "  立即采集一次：cd \"$REPO\" && $NODE --env-file=.env scripts/collect-all.ts"
