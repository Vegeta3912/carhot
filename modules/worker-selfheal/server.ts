// worker 长驻几天后，macOS 休眠/网络切换会让进程内的 DNS 解析器卡住：
// 所有抓取报 getaddrinfo ENOTFOUND，但系统和新进程都正常。这里是本站的自愈：
// 每小时探一次，主进程解析失败而新进程成功，就发 SIGTERM 优雅退出，
// launchd 的 KeepAlive 会拉起新进程，resolver 随之刷新。
import { defineServerModule } from "@aihot/backend/modules";
import { lookup } from "node:dns/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const PROBE_HOST = "www.autohome.com.cn";

/** 新进程里解析同一域名，用来区分"进程内失效"和"真的断网"。 */
async function lookupInFreshProcess(): Promise<boolean> {
  try {
    const code = `
      require('node:dns').lookup(${JSON.stringify(PROBE_HOST)}, (e) => process.exit(e ? 1 : 0));
    `;
    await execFileAsync(process.execPath, ["-e", code], { timeout: 10000 });
    return true;
  } catch {
    return false;
  }
}

async function lookupHere(): Promise<boolean> {
  try {
    await lookup(PROBE_HOST);
    return true;
  } catch {
    return false;
  }
}

/** 状态记在 settings，重启后计数归零（新进程 resolver 已刷新）。 */
let consecutiveFails = 0;

export async function checkDns(): Promise<Record<string, unknown>> {
  const here = await lookupHere();
  if (here) {
    if (consecutiveFails) console.log(JSON.stringify({ level: "info", msg: "dns recovered", retries: consecutiveFails }));
    consecutiveFails = 0;
    return { action: "ok" };
  }

  consecutiveFails++;
  const freshOk = await lookupInFreshProcess();
  console.log(JSON.stringify({ level: "warn", msg: "dns lookup failed in worker", consecutiveFails, freshProcessOk: freshOk }));

  // 新进程也失败 = 真断网，重启没用；只有连续两次且新进程正常才判定进程内失效。
  if (consecutiveFails >= 2 && freshOk) {
    console.log(JSON.stringify({ level: "warn", msg: "worker resolver stuck; requesting graceful restart" }));
    setTimeout(() => process.kill(process.pid, "SIGTERM"), 1000).unref();
    return { action: "restart", consecutiveFails, freshProcessOk: freshOk };
  }
  return { action: "watch", consecutiveFails, freshProcessOk: freshOk };
}

export default defineServerModule({
  name: "worker-selfheal",
  schedules: [{ name: "worker.dns-check", cron: "*/15 * * * *", run: checkDns, missed: "once" }],
});
