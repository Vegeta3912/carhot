// Collects every enabled feed source now — the daily run of a site whose machine is only online
// during working hours (COLLECT_ENABLED=false, so no fetch is scheduled; see deploy/launchd).
// node --env-file=.env scripts/collect-all.ts
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { collectSource } from "@aihot/backend/sources/collect";

const sources = await sql<{ id: string; name: string }[]>`
  SELECT id, name FROM sources
  WHERE enabled AND kind IN ('rss', 'web_list', 'json_list', 'bilibili', 'autohome')
  ORDER BY id`;

// 模型调用关着时不去抓：抓回来的文章只会排队等分析、然后失败，留下没用的失败任务。
// 打开 MODEL_CALLS_ENABLED 并填好 LLM_API_KEY 之后，下一次运行才会真正采集。
const modelsOn = process.env.MODEL_CALLS_ENABLED === "true";

if (!modelsOn) {
  console.log(JSON.stringify({
    level: "warn",
    msg: "collect-all skipped: MODEL_CALLS_ENABLED 不是 true（在 .env 填好 LLM_API_KEY 并打开它后才会采集）",
    sources: sources.length,
  }));
} else {
  let created = 0;
  for (const source of sources) {
    const started = performance.now();
    const result = await collectSource(source.id, { force: true });
    created += result.created;
    console.log(JSON.stringify({ ...result, ms: Math.round(performance.now() - started) }));
  }
  console.log(JSON.stringify({ level: "info", msg: "collect-all finished", sources: sources.length, created }));
}

await stopBoss();
await closeDb();
