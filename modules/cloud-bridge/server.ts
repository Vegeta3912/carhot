// 混合模式的本机一端：云端（GitHub Actions）只采集并写 Neon，本机开机后把新稿收回本地库，
// 保留云端采集时的 discovered_at，避免超过 48 小时被判 backfill。之后由本机原有的
// content.sweep 做模型分析、发布，再随每日种子把结果写回 Neon。
// 本机不再自己采集：.env 的 COLLECT_ENABLED=false，sources.* 定时项不会注册。
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { defineServerModule } from "@aihot/backend/modules";
import { sql } from "@aihot/backend/db";

const LOOKBACK_DAYS = Number(process.env.CLOUD_INGEST_LOOKBACK_DAYS ?? 5);
const BATCH = Number(process.env.CLOUD_INGEST_BATCH ?? 300);

interface CloudArticle {
  id: string;
  source_id: string;
  identity_key: string;
  url: string;
  title: string;
  author: string | null;
  language: string | null;
  published_at: Date | null;
  published_at_claim: Date | null;
  publication_time: string | null;
  discovered_at: Date;
  source_updated_at: Date | null;
  timeline_at: Date;
  backfill: boolean;
  backfill_reason: string | null;
  revision: number;
  content_hash: string | null;
  excerpt: string | null;
  body_text: string | null;
  body_html: string | null;
  body_status: string;
  media: unknown;
  x_post: unknown;
  raw: unknown;
  x_article: unknown;
  created_at: Date;
  updated_at: Date;
}

export interface IngestResult {
  pulled: number;
  inserted: number;
  revisions: number;
  discoveries: number;
  skipped?: string;
}

function cloudUrl(): string {
  if (process.env.CLOUD_DATABASE_URL) return process.env.CLOUD_DATABASE_URL;
  // 和 scripts/push-seed.sh 用同一个文件，不重复保存连接串。
  const file = new URL("../../.neon-url", import.meta.url);
  return readFileSync(file, "utf8").trim();
}

/** 云端采集条目在本地的身份键；只取近几天，避免每次扫全库。 */
async function localKeys(): Promise<Set<string>> {
  const rows = await sql<{ identity_key: string }[]>`
    SELECT identity_key FROM articles WHERE discovered_at > now() - make_interval(days => ${LOOKBACK_DAYS})`;
  return new Set(rows.map((r) => r.identity_key));
}

export async function ingestCloudArticles(): Promise<IngestResult> {
  const url = cloudUrl();
  if (!url) return { pulled: 0, inserted: 0, revisions: 0, discoveries: 0, skipped: "no-cloud-url" };

  const cloud = postgres(url, {
    max: 1, idle_timeout: 10, connect_timeout: 10, onnotice: () => {},
    connection: { jit: "off" },
  });
  try {
    const rows = await cloud<CloudArticle[]>`
      SELECT * FROM articles
      WHERE discovered_at > now() - make_interval(days => ${LOOKBACK_DAYS})
      ORDER BY discovered_at DESC LIMIT ${BATCH}`;
    const known = await localKeys();
    const missing = rows.filter((r) => !known.has(r.identity_key));
    const result: IngestResult = { pulled: rows.length, inserted: 0, revisions: 0, discoveries: 0 };

    for (const a of missing) {
      await sql`
        INSERT INTO articles (
          id, source_id, identity_key, url, title, author, language,
          published_at, published_at_claim, publication_time, discovered_at, source_updated_at,
          timeline_at, backfill, backfill_reason, revision, content_hash, excerpt,
          body_text, body_html, body_status, media, x_post, raw, x_article,
          created_at, updated_at, processing_state, processing_attempts, grouping_status
        ) VALUES (
          ${a.id}, ${a.source_id}, ${a.identity_key}, ${a.url}, ${a.title}, ${a.author}, ${a.language},
          ${a.published_at}, ${a.published_at_claim}, ${a.publication_time}, ${a.discovered_at}, ${a.source_updated_at},
          ${a.timeline_at}, ${a.backfill}, ${a.backfill_reason}, ${a.revision}, ${a.content_hash}, ${a.excerpt},
          ${a.body_text}, ${a.body_html}, ${a.body_status},
          ${a.media == null ? null : sql.json(a.media as never)},
          ${a.x_post == null ? null : sql.json(a.x_post as never)},
          ${a.raw == null ? null : sql.json(a.raw as never)},
          ${a.x_article == null ? null : sql.json(a.x_article as never)},
          ${a.created_at}, ${a.updated_at}, 'new', 0, 'pending'
        ) ON CONFLICT (identity_key) DO NOTHING`;
      result.inserted += 1;
    }

    if (missing.length) {
      const ids = missing.map((a) => a.id);
      const revisions = await cloud<{ article_id: string; revision: number; content_hash: string | null; title: string; body_text: string | null; created_at: Date }[]>`
        SELECT * FROM article_revisions WHERE article_id IN ${sql(ids)}`;
      for (const r of revisions) {
        await sql`
          INSERT INTO article_revisions (article_id, revision, content_hash, title, body_text, created_at)
          VALUES (${r.article_id}, ${r.revision}, ${r.content_hash}, ${r.title}, ${r.body_text}, ${r.created_at})
          ON CONFLICT DO NOTHING`;
        result.revisions += 1;
      }
      const discoveries = await cloud<{ article_id: string; source_id: string; via: string; discovered_at: Date }[]>`
        SELECT * FROM article_discoveries WHERE article_id IN ${sql(ids)}`;
      for (const d of discoveries) {
        await sql`
          INSERT INTO article_discoveries (article_id, source_id, via, discovered_at)
          VALUES (${d.article_id}, ${d.source_id}, ${d.via}, ${d.discovered_at})
          ON CONFLICT DO NOTHING`;
        result.discoveries += 1;
      }
    }
    return result;
  } finally {
    await cloud.end({ timeout: 5 });
  }
}

export default defineServerModule({
  name: "cloud-bridge",
  schedules: [
    { name: "cloud.ingest", cron: "*/15 * * * *", missed: "once", run: ingestCloudArticles },
  ],
});
