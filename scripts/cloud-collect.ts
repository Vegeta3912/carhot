// 云端只做采集：在 GitHub Actions 上直接对 Neon 抓取到点信源，不跑模型、不发布。
// 本机开机后由 modules/cloud-bridge 把这些稿子按原 discovered_at 收回本地，再做分析。
// 必需环境变量：DATABASE_URL（Neon 直连串）、MODEL_CALLS_ENABLED=false。
import { closeDb, sql } from "../packages/backend/src/db.ts";
import { stopBoss } from "../packages/backend/src/jobs/queue.ts";
import { collectSource } from "../packages/backend/src/sources/collect.ts";

const KINDS = ["rss", "web_list", "json_list", "bilibili", "autohome"];
const LIMIT = Number(process.env.CLOUD_COLLECT_LIMIT ?? 80);
const CONCURRENCY = Number(process.env.CLOUD_COLLECT_CONCURRENCY ?? 10);
/**
 * 单个信源最长 90 秒。境外 runner 抓国内列表页偶尔会卡住，不能让一次采集拖满 workflow。
 * 仓库 2026-12-02 转公开后 Actions 分钟数不再受限，超时从 60 秒放宽到 90 秒以减少边缘失败，
 * 但仍然要封顶：一条挂死的请求足以把整批并发拖成空转。
 */
const SOURCE_TIMEOUT_MS = Number(process.env.CLOUD_SOURCE_TIMEOUT_MS ?? 90_000);

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required (Neon direct connection string)");

const due = await sql<{ id: string; kind: string }[]>`
  SELECT id, kind FROM sources
  WHERE enabled AND kind IN ${sql(KINDS)}
    AND (next_fetch_at IS NULL OR next_fetch_at <= now())
  ORDER BY next_fetch_at ASC NULLS FIRST LIMIT ${LIMIT}`;

function collectWithTimeout(sourceId: string) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`source timeout after ${SOURCE_TIMEOUT_MS}ms`)), SOURCE_TIMEOUT_MS);
  });
  return Promise.race([collectSource(sourceId), timeout])
    .finally(() => clearTimeout(timer))
    .catch((error) => ({
      sourceId, status: "failed" as const, found: 0, created: 0, revised: 0,
      error: String(error instanceof Error ? error.message : error).slice(0, 300),
    }));
}

const results = [];
for (let i = 0; i < due.length; i += CONCURRENCY) {
  const batch = due.slice(i, i + CONCURRENCY);
  const got = await Promise.all(batch.map((s) => collectWithTimeout(s.id)));
  results.push(...got);
}

// collectSource 会给新稿入分析队，但云端没有 worker 消费；队列留着只会占用 pgboss 表，
// 本机回收时会把 processing_queued_at 清掉重新入队，所以这里直接清掉 created 状态的旧任务。
const purged = await sql`
  DELETE FROM pgboss.job
  WHERE name IN ('content.analyze', 'content.extract-body', 'events.group') AND state = 'created'`;

const summary = {
  due: due.length,
  ok: results.filter((r) => r.status === "ok").length,
  failed: results.filter((r) => r.status === "failed").length,
  found: results.reduce((n, r) => n + r.found, 0),
  created: results.reduce((n, r) => n + r.created, 0),
  revised: results.reduce((n, r) => n + r.revised, 0),
  purgedJobs: purged.count,
  failedSources: results.filter((r) => r.status === "failed").map((r) => ({ id: r.sourceId, error: r.error })),
};
console.log("CLOUD_COLLECT", JSON.stringify(summary));

await stopBoss();
await closeDb();
process.exit(summary.failed > due.length / 2 ? 1 : 0);
