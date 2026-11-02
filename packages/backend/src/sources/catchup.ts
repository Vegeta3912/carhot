// A day the machine was offline leaves a hole no later schedule fills: `sources.schedule` only pushes a
// source's next_fetch_at forward, so a day's news is gone once that day passes (2026-11-01, a Saturday the
// machine was unplugged: 116 runs, all ENOTFOUND, nothing stored). This job looks back over the past few
// days, re-fetches everything once when it finds an empty day, and — after the sweep has analysed the
// new material — re-seats the day's editorial quota so what came back reaches the timeline.
//
// It does not forge the missed day: an article's timeline_at is the day it was collected, so the material
// arrives as today's news. Only the day it belongs to stays empty, which is the truth about that day.
import { sql } from "../db.ts";
import { applyDailyQuota, QUOTA_WINDOW_HOURS } from "../editorial/quota.ts";
import { publishArticle } from "../publication/publish.ts";
import { collectSource } from "./collect.ts";

/** How far back to look. A weekend or a week off is still inside the window. */
const LOOKBACK_DAYS = Number(process.env.CATCHUP_LOOKBACK_DAYS ?? 7);
/** Least time between two full re-fetches, so a machine that just powered on does not refetch every run. */
const MIN_GAP_HOURS = Number(process.env.CATCHUP_MIN_GAP_HOURS ?? 6);
/** Time the content.sweep gets to analyse the new articles before the day is re-seated. */
const RESEAT_DELAY_MINUTES = 25;
/** A day whose re-fetch keeps storing nothing is given up on after this many tries (feeds roll off). */
const MAX_ATTEMPTS = 3;
/** The kinds a re-fetch can pull in one pass; WeChat is reconciled by the mp job, X by its own shards. */
const CATCHUP_KINDS = ["rss", "web_list", "json_list", "bilibili", "autohome"];

export interface CatchupResult {
  /** Days this run judged empty: no run at all, every run failed, or mostly failures with nothing stored. */
  missing: string[];
  /** Articles stored by the re-fetch. */
  created: number;
  /** Sources the re-fetch covered, and how many of them failed. */
  sources: number;
  failedSources: number;
  /** Days whose quota was re-seated in this run, and how many publications that changed. */
  reseated: string[];
  reseatedPublications: number;
  /** Set when this run deliberately did nothing. */
  skipped?: "models-off" | "nothing-missing" | "too-soon" | "reseat-only";
}

interface DayRow {
  day: string;
  runs: number;
  ok: number;
  failed: number;
  created: number;
  stored: number;
}

/**
 * The days in the lookback window that stored nothing: never fetched (the machine was off), fetched but
 * every run failed (no network), or fetched with failures outweighing successes and no material at all.
 * A quiet Sunday that was fetched normally has runs and ok but created 0 — that is not a hole. Days before
 * the first recorded collection are outside the window: the system was not collecting yet, not offline.
 */
async function emptyDays(): Promise<DayRow[]> {
  const rows = await sql<DayRow[]>`
    WITH axis AS (
      SELECT generate_series((current_date - ${LOOKBACK_DAYS}::int)::timestamp, (current_date - 1)::timestamp, interval '1 day')::date AS day
    ), first_day AS (
      SELECT min(started_at)::date AS day FROM fetch_runs
    )
    SELECT to_char(a.day, 'YYYY-MM-DD') AS day,
           count(f.id)::int AS runs,
           count(f.id) FILTER (WHERE f.status = 'ok')::int AS ok,
           count(f.id) FILTER (WHERE f.status = 'failed')::int AS failed,
           coalesce(sum(f.new_count) FILTER (WHERE f.status = 'ok'), 0)::int AS created,
           (SELECT count(*) FROM articles ar WHERE ar.discovered_at >= a.day AND ar.discovered_at < a.day + interval '1 day')::int AS stored
    FROM axis a
    CROSS JOIN first_day fd
    LEFT JOIN fetch_runs f ON f.started_at >= a.day AND f.started_at < a.day + interval '1 day'
    WHERE a.day >= fd.day
    GROUP BY a.day
    ORDER BY a.day`;
  return rows.filter((r) => r.stored === 0 && (r.runs === 0 || r.ok === 0 || (r.created === 0 && r.failed > r.ok)));
}

/** Days already made up for, so a hole is filled once rather than on every run. */
async function handledDays(): Promise<Set<string>> {
  const rows = await sql<{ day: string }[]>`
    SELECT to_char(day, 'YYYY-MM-DD') AS day FROM source_catchups
    WHERE state IN ('collected', 'done') OR (state = 'failed' AND attempts >= ${MAX_ATTEMPTS}::int)`;
  return new Set(rows.map((r) => r.day));
}

async function lastAttemptAt(): Promise<Date | null> {
  const [row] = await sql<{ last: Date | null }[]>`SELECT max(attempted_at) AS last FROM source_catchups`;
  return row?.last ?? null;
}

/**
 * Re-seats the daily quota once the sweep has had time to analyse a re-fetched day, and brings the
 * publication rows in line: the timeline reads publications.selected, not analyses.selected, and a row
 * selected for the first time only becomes visible when its visible_after is stamped.
 */
async function reseatCollected(): Promise<{ days: string[]; changed: number }> {
  const due = await sql<{ day: string }[]>`
    SELECT to_char(day, 'YYYY-MM-DD') AS day FROM source_catchups
    WHERE state = 'collected' AND attempted_at <= now() - make_interval(mins => ${RESEAT_DELAY_MINUTES})
    ORDER BY day`;
  if (!due.length) return { days: [], changed: 0 };
  await applyDailyQuota();
  // Only the rows whose seat actually disagrees with the judgement are republished; that is a handful
  // per day, where republishing the whole window would rewrite hundreds of unchanged projections.
  const rows = await sql<{ article_id: string }[]>`
    SELECT a.id AS article_id
    FROM articles a
    JOIN analyses an ON an.id = (SELECT max(id) FROM analyses WHERE article_id = a.id)
    JOIN publications p ON p.article_id = a.id
    WHERE a.timeline_at > now() - make_interval(hours => ${QUOTA_WINDOW_HOURS}::int)
      AND p.selected IS DISTINCT FROM an.selected`;
  for (const row of rows) await publishArticle(row.article_id);
  await sql`
    UPDATE source_catchups SET state = 'done'
    WHERE state = 'collected' AND attempted_at <= now() - make_interval(mins => ${RESEAT_DELAY_MINUTES})`;
  return { days: due.map((d) => d.day), changed: rows.length };
}

export async function catchupMissedDays(): Promise<CatchupResult> {
  const result: CatchupResult = { missing: [], created: 0, sources: 0, failedSources: 0, reseated: [], reseatedPublications: 0 };

  // A re-fetch whose articles were stored on an earlier run is re-seated first; that is cheap and is
  // what makes the recovered material visible.
  const reseat = await reseatCollected();
  result.reseated = reseat.days;
  result.reseatedPublications = reseat.changed;

  // Fetching would only queue articles for an analysis that is switched off.
  if (process.env.MODEL_CALLS_ENABLED !== "true") return { ...result, skipped: "models-off" };

  const handled = await handledDays();
  const missing = (await emptyDays()).filter((d) => !handled.has(d.day));
  result.missing = missing.map((d) => d.day);
  if (!missing.length) return { ...result, skipped: result.reseated.length ? "reseat-only" : "nothing-missing" };

  const last = await lastAttemptAt();
  if (last && Date.now() - last.getTime() < MIN_GAP_HOURS * 3600_000) return { ...result, skipped: "too-soon" };

  const sources = await sql<{ id: string }[]>`
    SELECT id FROM sources WHERE enabled AND kind IN ${sql(CATCHUP_KINDS)} ORDER BY id`;
  for (const source of sources) {
    try {
      const run = await collectSource(source.id, { force: true });
      if (run.status === "failed") result.failedSources += 1;
      result.created += run.created;
    } catch {
      result.failedSources += 1;
    }
  }
  result.sources = sources.length;

  // Nothing came back at all: record the attempt so the gap is visible, but let a later run retry it
  // (up to MAX_ATTEMPTS — a day whose feeds have rolled off will never come back).
  const state = result.created > 0 ? "collected" : "failed";
  const error = state === "failed" ? "no articles stored" : null;
  for (const day of result.missing) {
    await sql`
      INSERT INTO source_catchups (day, state, sources, created, error)
      VALUES (${day}, ${state}, ${sources.length}, ${result.created}, ${error})
      ON CONFLICT (day) DO UPDATE SET attempted_at = now(), state = ${state},
        attempts = source_catchups.attempts + 1, sources = ${sources.length},
        created = ${result.created}, error = ${error}`;
  }
  return result;
}
