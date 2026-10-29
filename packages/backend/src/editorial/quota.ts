// The day's editorial quota: a percentile rule instead of an absolute threshold. The threshold
// (industry/selection.ts) still decides what is worth writing up properly, but how many items the day
// actually shows is the top N of the window by score. It runs just before the daily edition is composed,
// so the edition, the front page and the archive read one answer.
//
// The quota both seats and unseats: an item the threshold refused can be shown when the day is thin
// (that is the point of a percentile rule), and an item the threshold passed can drop back to the
// archive when the day is crowded. `quotaFloor` keeps a thin day from showing weak items.
//
// One event takes one seat: articles already grouped into the same fact compete for a single place,
// so a launch covered by five outlets cannot fill a third of the day (the edition's own seating then
// picks the representative among them). Every analysis row of an article follows its article, so a
// re-analysed piece cannot keep a stale seat on an older row.
import { SELECTION } from "@aihot/industry/selection";
import { sql } from "../db.ts";

/** How far back the quota looks, matching the daily edition's own window. */
export const QUOTA_WINDOW_HOURS = 24;

export interface QuotaResult {
  limit: number;
  floor: number;
  windowHours: number;
  /** Events seated by the quota. */
  kept: number;
  /** Events that were selected and are now only in the archive. */
  demoted: number;
  /** Events the threshold had refused and the quota seats anyway. */
  promoted: number;
}

/**
 * Re-seats the window: the `limit` highest scores at or above `floor` are selected, one article per
 * event, and the rest of the window's judged articles are not.
 */
export async function applyDailyQuota(
  limit: number = SELECTION.dailyQuota,
  floor: number = SELECTION.quotaFloor,
  windowHours = QUOTA_WINDOW_HOURS,
): Promise<QuotaResult> {
  if (!Number.isInteger(limit) || limit < 1) return { limit, floor, windowHours, kept: 0, demoted: 0, promoted: 0 };
  const [row] = await sql<{ kept: number; demoted: number; promoted: number }[]>`
    WITH judged AS (
      SELECT DISTINCT ON (an.article_id)
             an.article_id, an.selected AS was, an.score, a.timeline_at,
             coalesce(fa.fact_id::text, an.article_id) AS event_key
      FROM analyses an
      JOIN articles a ON a.id = an.article_id
      LEFT JOIN fact_articles fa ON fa.article_id = an.article_id AND fa.role IN ('primary', 'report')
      WHERE an.relevance = 'pass' AND an.score IS NOT NULL
        AND a.timeline_at > now() - make_interval(hours => ${windowHours}::int)
      ORDER BY an.article_id, an.id DESC
    ), one_per_event AS (
      SELECT DISTINCT ON (event_key) article_id, was, score, timeline_at
      FROM judged
      ORDER BY event_key, score DESC, timeline_at DESC
    ), ranked AS (
      SELECT article_id, row_number() OVER (ORDER BY score DESC, timeline_at DESC) AS place
      FROM one_per_event
      WHERE score >= ${floor}
    ), updated AS (
      UPDATE analyses an SET selected = (an.article_id IN (SELECT article_id FROM ranked WHERE place <= ${limit}::bigint))
      WHERE an.article_id IN (SELECT article_id FROM judged)
      RETURNING an.article_id, an.selected
    )
    SELECT
      (SELECT count(DISTINCT article_id) FROM updated WHERE selected)::int AS kept,
      (SELECT count(DISTINCT article_id) FROM judged WHERE was)::int AS demoted,
      (SELECT count(DISTINCT article_id) FROM updated WHERE selected
         AND article_id NOT IN (SELECT article_id FROM judged WHERE was))::int AS promoted`;
  const was = row?.demoted ?? 0;
  const kept = row?.kept ?? 0;
  return { limit, floor, windowHours, kept, demoted: Math.max(0, was - kept), promoted: row?.promoted ?? 0 };
}
