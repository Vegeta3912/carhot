#!/bin/bash
# Stops and removes CarHOT's LaunchAgents. The database, logs and repository stay untouched.
set -euo pipefail

AGENTS="$HOME/Library/LaunchAgents"
for label in api web worker collect; do
  launchctl bootout "gui/$UID/com.carhot.$label" 2>/dev/null || true
  rm -f "$AGENTS/com.carhot.$label.plist"
  echo "已移除 com.carhot.$label"
done
echo "进程已停止。要重新启用：bash deploy/launchd/install.sh"
