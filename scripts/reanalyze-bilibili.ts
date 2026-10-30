// Re-runs the analysis of the collected Bilibili videos, for one-off backfills after a prompt change.
// node --env-file=.env scripts/reanalyze-bilibili.ts [limit]
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { analyzeArticle } from "@aihot/backend/editorial/analyze";

const limit = Number(process.argv[2] ?? 8);
const rows = await sql<{ id: string; title: string }[]>`
  SELECT a.id, a.title FROM articles a
  WHERE a.source_id LIKE 'bilibili%' AND a.body_status = 'ok'
  ORDER BY a.updated_at DESC LIMIT ${limit}`;

for (const [i, row] of rows.entries()) {
  try {
    const res = await analyzeArticle(row.id, { attemptTag: `reanalyze-bili-${Date.now()}-${i}` });
    const digest = res?.output ? ("videoDigest" in (res.output as Record<string, unknown>)) : false;
    console.log(JSON.stringify({ id: row.id, title: row.title.slice(0, 30), stale: res?.stale, digest }));
  } catch (e) {
    console.log(JSON.stringify({ id: row.id, title: row.title.slice(0, 30), error: String(e).slice(0, 200) }));
  }
}
await stopBoss();
await closeDb();
