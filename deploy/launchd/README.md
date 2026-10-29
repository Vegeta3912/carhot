# 定时运行（macOS launchd）

这台机器只在工作日上班时间开机联网，所以不用框架的常驻采集调度，改成：

| 任务 | 时间 | 做什么 |
|---|---|---|
| `com.carhot.api` | 登录即起，常驻 | API，:3001 |
| `com.carhot.web` | 登录即起，常驻 | 站点，:3000 |
| `com.carhot.worker` | 登录即起，常驻 | 队列、日报编排、翻译、热度计算 |
| `com.carhot.collect` | 工作日 08:40 | 抓 11 个信源并交给 worker 分析 |

配合的开关（`.env`）：

- `COLLECT_ENABLED=false`：不注册框架自带的采集调度（它会每分钟检查、并把抓取间隔改成 15–60 分钟），抓取只由 08:40 这个任务触发
- `MODEL_CALLS_ENABLED=true`：允许模型调用；关掉时 worker 只排队不分析

日报出刊 10:00（`site/site.ts` 的 `EDITION_TIMES.daily`），留在 08:40 采集之后的处理时间里。

## 安装

```bash
bash deploy/launchd/install.sh
```

脚本会把四个 plist 写到 `~/Library/LaunchAgents/`，日志写到 `~/Library/Logs/CarHOT/`，并立刻加载。重复执行是安全的（先卸载再加载），移动仓库后要重跑一次。

node 必须是 ≥ 24.11 的版本，默认用 `/opt/homebrew/bin/node`，其他位置用 `NODE_BIN=/path/to/node bash deploy/launchd/install.sh`。

## 检查

```bash
launchctl list | grep carhot                       # 三个常驻进程应有 PID，collect 的 PID 是 "-"
tail -f ~/Library/Logs/CarHOT/worker.log
tail -20 ~/Library/Logs/CarHOT/collect.log         # 08:40 那次采集的结果
```

手动采集一次（不用等到明天）：

```bash
/opt/homebrew/bin/node --env-file=.env scripts/collect-all.ts
```

## 卸载

```bash
bash deploy/launchd/uninstall.sh
```

## 周末与缺期

周末不排任务，机器关机期间也不会有进程。周一 08:40 的采集会一次补上周末的三天内容（框架把"发现时已超过 48 小时"的文章标为 backfill：仍会分析，但不进"今天"、不推送），周一的 worker 起来后会把周六、周日、周一缺的日报一次补写出来。窗口里一条判定内容都没有的那天不会写空刊。
