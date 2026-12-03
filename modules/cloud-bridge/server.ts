// 混合模式的本机一端：云端（GitHub Actions）只采集并写 Neon，本机开机后把新稿收回本地库，
// 保留云端采集时的 discovered_at，避免超过 48 小时被判 backfill。之后由本机原有的
// content.sweep 做模型分析、发布，再随每日种子把结果写回 Neon。
// 本机不再自己采集：.env 的 COLLECT_ENABLED=false，sources.* 定时项不会注册。
//
// 2026-12-02 起另加一个 watchdog：GitHub 的 schedule 在两个仓库上都不触发（12 小时跨 12 个整点 0 次），
// 云端采集会整段静默。watchdog 每 30 分钟看一眼 Neon 里最新稿的年龄，超过阈值就本机调一次
// workflow_dispatch 把云端踢起来——本机只负责踢，抓取仍然在 runner 上做，数据链路不变。
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import postgres from "postgres";
import { defineServerModule } from "@aihot/backend/modules";
import { sql } from "@aihot/backend/db";
import { collectSource } from "@aihot/backend/sources/collect";

const LOOKBACK_DAYS = Number(process.env.CLOUD_INGEST_LOOKBACK_DAYS ?? 5);
const BATCH = Number(process.env.CLOUD_INGEST_BATCH ?? 300);
const WATCHDOG_STALE_MINUTES = Number(process.env.CLOUD_WATCHDOG_STALE_MINUTES ?? 120);
const WATCHDOG_COOLDOWN_MS = Number(process.env.CLOUD_WATCHDOG_COOLDOWN_MINUTES ?? 45) * 60_000;
const DISPATCH_OWNER_REPO = process.env.CLOUD_DISPATCH_REPO ?? "Vegeta3912/carhot";
const DISPATCH_WORKFLOW = process.env.CLOUD_DISPATCH_WORKFLOW ?? "cloud-collect.yml";

/**
 * 境外 runner 长期抓不到的内地源（每轮固定 90 秒超时或选择器失效），本机直连这些站是正常的。
 * 由 watchdog 在本机顺带补抓，写本地库后随每日种子合入 Neon。
 */
const MAINLAND_FALLBACK = (process.env.CLOUD_MAINLAND_SOURCES
  ?? "web-autohome-news,web-gasgoo,web-ithome-auto,web-d1ev-news,bilibili-car-channels")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const FALLBACK_CONCURRENCY = Number(process.env.CLOUD_MAINLAND_CONCURRENCY ?? 3);
const FALLBACK_TIMEOUT_MS = Number(process.env.CLOUD_MAINLAND_TIMEOUT_MS ?? 120_000);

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

export interface WatchdogResult {
  newest: string | null;
  staleMinutes: number | null;
  kicked: boolean;
  reason: string;
}

/** 本机的 GitHub token：优先环境变量，其次调 gh CLI（凭据在 macOS Keychain，hosts.yml 里没有）。 */
function githubToken(): string | null {
  if (process.env.GH_DISPATCH_TOKEN) return process.env.GH_DISPATCH_TOKEN.trim();
  // launchd 的 PATH 只有 /usr/bin:/bin:/usr/sbin:/sbin，gh 通常不在里面，逐个探。
  for (const bin of ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"]) {
    try {
      const out = execFileSync(bin, ["auth", "token"], { encoding: "utf8", timeout: 5_000 }).trim();
      if (out) return out;
    } catch {
      // 换下一个候选
    }
  }
  return null;
}

/** 距上次成功踢云端的时间；进程内有效，重启后重新计时。 */
let lastKickAt = 0;

/**
 * 云端采集的看门狗：Neon 里最新稿超过 WATCHDOG_STALE_MINUTES 分钟没动，就调一次 workflow_dispatch。
 * 冷却期内不重复踢，避免云端真挂时每 30 分钟堆一堆排队运行。
 */
export async function watchdogCloudCollect(): Promise<WatchdogResult> {
  const url = cloudUrl();
  if (!url) return { newest: null, staleMinutes: null, kicked: false, reason: "no-cloud-url" };

  const cloud = postgres(url, {
    max: 1, idle_timeout: 10, connect_timeout: 10, onnotice: () => {},
    connection: { jit: "off" },
  });
  try {
    const [row] = await cloud<{ newest: Date | null }[]>`SELECT max(discovered_at) AS newest FROM articles`;
    const newest = row?.newest ?? null;
    if (!newest) return { newest: null, staleMinutes: null, kicked: false, reason: "no-articles" };

    const staleMinutes = Math.round((Date.now() - newest.getTime()) / 60_000);
    if (staleMinutes <= WATCHDOG_STALE_MINUTES) {
      return { newest: newest.toISOString(), staleMinutes, kicked: false, reason: "fresh" };
    }
    if (Date.now() - lastKickAt < WATCHDOG_COOLDOWN_MS) {
      return { newest: newest.toISOString(), staleMinutes, kicked: false, reason: "cooldown" };
    }
    const token = githubToken();
    if (!token) return { newest: newest.toISOString(), staleMinutes, kicked: false, reason: "no-token" };

    const resp = await fetch(
      `https://api.github.com/repos/${DISPATCH_OWNER_REPO}/actions/workflows/${DISPATCH_WORKFLOW}/dispatches`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ ref: "main" }),
      },
    );
    if (resp.ok) lastKickAt = Date.now();
    return {
      newest: newest.toISOString(),
      staleMinutes,
      kicked: resp.ok,
      reason: resp.ok ? "dispatched" : `http-${resp.status}`,
    };
  } catch (error) {
    return {
      newest: null,
      staleMinutes: null,
      kicked: false,
      reason: `error: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`,
    };
  } finally {
    await cloud.end({ timeout: 5 });
  }
}

export interface FallbackResult {
  due: number;
  ok: number;
  failed: number;
  created: number;
  errors: string[];
}

/**
 * 本机补抓内地源：只处理 MAINLAND_FALLBACK 名单里到点的源。
 * collectSource 自己会推进 next_fetch_at，所以不会每 20 分钟重复抓同一批。
 */
export async function collectMainlandFallback(): Promise<FallbackResult> {
  const due = await sql<{ id: string }[]>`
    SELECT id FROM sources
    WHERE enabled AND id IN ${sql(MAINLAND_FALLBACK)}
      AND (next_fetch_at IS NULL OR next_fetch_at <= now())
    ORDER BY next_fetch_at ASC NULLS FIRST`;

  const result: FallbackResult = { due: due.length, ok: 0, failed: 0, created: 0, errors: [] };

  for (let i = 0; i < due.length; i += FALLBACK_CONCURRENCY) {
    const batch = due.slice(i, i + FALLBACK_CONCURRENCY);
    const got = await Promise.all(batch.map(async (s) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const run = await Promise.race([
          collectSource(s.id),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(`source timeout after ${FALLBACK_TIMEOUT_MS}ms`)), FALLBACK_TIMEOUT_MS);
          }),
        ]);
        return { id: s.id, ok: run.status === "ok", created: run.created ?? 0, error: null as string | null };
      } catch (error) {
        return {
          id: s.id, ok: false, created: 0,
          error: String(error instanceof Error ? error.message : error).slice(0, 200),
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    }));
    for (const g of got) {
      if (g.ok) {
        result.ok += 1;
        result.created += g.created;
      } else {
        result.failed += 1;
        result.errors.push(`${g.id}: ${g.error}`);
      }
    }
  }
  return result;
}

export default defineServerModule({
  name: "cloud-bridge",
  schedules: [
    { name: "cloud.ingest", cron: "*/15 * * * *", missed: "once", run: ingestCloudArticles },
    { name: "cloud.watchdog", cron: "*/30 * * * *", missed: "once", run: watchdogCloudCollect },
    { name: "cloud.mainland", cron: "*/20 * * * *", missed: "once", run: collectMainlandFallback },
  ],
});
