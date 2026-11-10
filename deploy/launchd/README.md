# 定时运行（macOS launchd）

机器只在工作日 08:30–19:30 上线，五个 LaunchAgent 覆盖常驻服务、每日归档和每周汇总。采集**不需要**单独定时：`.env` 里 `COLLECT_ENABLED=true` 时 worker 自己按各信源的 `interval_minutes` 抓取。

| 任务 | 触发 | 做什么 |
|---|---|---|
| `com.carhot.api` | 登录即起，常驻 | API，:3001 |
| `com.carhot.web` | 登录即起，常驻 | 站点，:3000 |
| `com.carhot.worker` | 登录即起，常驻 | 采集调度、分析队列、日报编排、翻译、热度计算 |
| `com.carhot.archive` | 工作日 10:20 | 导出当天数据到 `../CarHOT归档` |
| `com.carhot.weekly` | 周一 10:40 | 用上周归档生成创新线索周报 |

出刊时间写在 `site/site.ts` 的 `EDITION_TIMES`：日报每天 10:00、周报周一 10:00、月报每月 1 日 10:30。`archive` 和 `weekly` 只在触发点运行，平时 `state = not running` 是正常的。

## 开关（`.env`）

- `COLLECT_ENABLED=true`：**不要关掉**。正文抽取的处理器只在采集任务注册时才挂上，关掉后手工采进来的文章会永远卡在 `content.extract-body`、不进入分析，而且没有报错。只想省模型钱就关下面那个。
- `MODEL_CALLS_ENABLED=true`：允许模型调用；关掉时 worker 只排队不分析。

## 安装

```bash
bash deploy/launchd/install.sh
```

脚本按 `*.plist.in` 模板生成五个 plist 到 `~/Library/LaunchAgents/`，日志写到 `~/Library/Logs/CarHOT/`，并立刻加载。重复执行是安全的（先卸载再加载），移动仓库后要重跑一次。

node 必须 ≥ 24.11，默认 `/opt/homebrew/bin/node`；其他位置用 `NODE_BIN=/path/to/node bash deploy/launchd/install.sh`。

## 检查

```bash
launchctl print gui/$(id -u)/com.carhot.worker     # state = running；受限会话里 launchctl list 看不到 GUI 域
tail -f ~/Library/Logs/CarHOT/worker.log
tail -20 ~/Library/Logs/CarHOT/archive.log
```

改了 `.env` 后必须重启进程才生效（`--env-file` 在启动时固化）：

```bash
launchctl kickstart -k gui/$(id -u)/com.carhot.worker
```

手动采一轮（不用等下一轮）：

```bash
/opt/homebrew/bin/node --env-file=.env scripts/collect-all.ts
```

## 卸载

```bash
bash deploy/launchd/uninstall.sh
```

## 周末与缺期

周末不排任务，机器关机期间也没有进程。周一开机后 worker 会补采周末内容（框架把「发现时已超过 48 小时」的文章标为 `backfill`：仍会分析，但不进「今天」、不推送），并把缺的日报依次补写。窗口里一条判定都没有的那天不会写空刊。
