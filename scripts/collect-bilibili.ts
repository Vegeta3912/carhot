// Collects the Bilibili video sources now, for a one-off run or a first backfill.
// node --env-file=.env scripts/collect-bilibili.ts
import { closeDb, sql } from "@aihot/backend/db";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { collectSource } from "@aihot/backend/sources/collect";

const sources = await sql<{ id: string; name: string }[]>`
  SELECT id, name FROM sources WHERE enabled AND kind = 'bilibili' ORDER BY id`;

let created = 0;
for (const source of sources) {
  const started = performance.now();
  try {
    const result = await collectSource(source.id, { force: true });
    created += result.created;
    console.log(JSON.stringify({ id: source.id, ...result, ms: Math.round(performance.now() - started) }));
  } catch (e) {
    console.log(JSON.stringify({ id: source.id, error: String(e).slice(0, 400), ms: Math.round(performance.now() - started) }));
  }
}
console.log(JSON.stringify({ level: "info", msg: "collect-bilibili finished", sources: sources.length, created }));
await stopBoss();
await closeDb();
