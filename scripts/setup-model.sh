#!/usr/bin/env bash
# 把模型 key 写进 .env、打开模型调用开关，然后立刻自检。
#
#   bash scripts/setup-model.sh sk-xxxxxxxx
#   bash scripts/setup-model.sh sk-xxxxxxxx --collect   # 自检通过后顺手采一轮
#
# 只改 .env，不碰数据库、不重启服务（改 MODEL_CALLS_ENABLED 需要重启 worker 才生效，脚本会提示）。
set -euo pipefail

KEY="${1:-}"
MODE="${2:-}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$REPO/.env"
NODE="${NODE_BIN:-/opt/homebrew/bin/node}"

if [ -z "$KEY" ]; then
  echo "用法：bash scripts/setup-model.sh <你的 API Key> [--collect]" >&2
  echo "  key 从模型平台控制台复制（DeepSeek: https://platform.deepseek.com/api_keys）" >&2
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "找不到 $ENV_FILE" >&2
  exit 1
fi

cp "$ENV_FILE" "$ENV_FILE.bak"

# key 里可能含 shell 特殊字符，用 node 做字面量替换，不用 sed。
KEY="$KEY" "$NODE" -e '
const fs = require("node:fs");
const file = process.argv[1];
const key = process.env.KEY;
const lines = fs.readFileSync(file, "utf8").split("\n");
const set = (name, value) => {
  const i = lines.findIndex(l => l.startsWith(name + "="));
  const row = `${name}=${value}`;
  if (i >= 0) lines[i] = row; else lines.push(row);
};
set("LLM_API_KEY", key);
set("MODEL_CALLS_ENABLED", "true");
fs.writeFileSync(file, lines.join("\n"));
console.log(`已写入 LLM_API_KEY（${key.length} 字符）并把 MODEL_CALLS_ENABLED 改成 true`);
' "$ENV_FILE"

echo
echo "== 自检 =="
if ! "$NODE" --env-file="$ENV_FILE" "$REPO/scripts/check-model.ts"; then
  echo >&2
  echo "自检没过。修好 .env 再跑一次这个脚本；改之前的老 .env 在 .env.bak" >&2
  exit 1
fi

echo
echo "自检通过。MODEL_CALLS_ENABLED 是 worker 启动时读的，必须重启 worker 才生效："
UID_NUM="$(id -u)"
if launchctl print "gui/$UID_NUM/com.carhot.worker" >/dev/null 2>&1; then
  if launchctl kickstart -k "gui/$UID_NUM/com.carhot.worker" 2>/dev/null; then
    echo "  已重启 launchd 托管的 worker ✓"
    RESTARTED=1
  else
    echo "  自动重启失败（可能需要在你自己的终端里跑，或重新登录）" >&2
    RESTARTED=0
  fi
else
  echo "  worker 没有交给 launchd 托管，先按第五节的命令手动启动它"
  RESTARTED=0
fi

if [ "$MODE" = "--collect" ]; then
  if [ "$RESTARTED" = "1" ]; then
    echo
    echo "== 采一轮（17 个源）=="
    "$NODE" --env-file="$ENV_FILE" "$REPO/scripts/collect-all.ts"
  else
    echo
    echo "worker 没重启前采集只会把文章入队、不会分析，所以这次不采。"
    echo "重启 worker 后再跑：$NODE --env-file=.env scripts/collect-all.ts"
  fi
fi

