// Bilibili: the car partition's ranking, its keyword search and a channel's uploads.
//
// Every call goes to a public JSON endpoint read with a browser user agent and the visitor cookies the
// site hands out; no account is needed for listings, descriptions or comments. BILIBILI_SESSDATA is
// optional: it raises the rate limit and unlocks subtitle reads (see bilibiliBody).
import { createHash } from "node:crypto";
import { credential } from "../config.ts";
import { collapseWhitespace, stripTags } from "../lib/text.ts";
import { fetchListing } from "./listing-fetch.ts";
import { FetchError, type Candidate, type SourceRow } from "./types.ts";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const REFERER = "https://www.bilibili.com/";
const BASE_HEADERS = { "user-agent": UA, referer: REFERER, accept: "application/json, text/html;q=0.9" };

interface BiliResponse<T> { code: number; message?: string; data?: T }

/** Codes the endpoints answer a visitor whose fingerprint looks stale: read once more with new cookies. */
const RISK_CONTROL = new Set([-352, -412, -401]);
/** The car section: its ranking and search cover 汽车生活 / 购车攻略 / 新能源车 / 改装玩车. */
export const CAR_RID = 223;
const COOKIE_TTL_MS = 6 * 3600_000;
const WBI_TTL_MS = 1800_000;
/** A comment longer than this is a reposted essay, not a reaction. */
const COMMENT_MAX = 160;

let cookie: { value: string; at: number } | null = null;

/**
 * The visitor cookies: what the site sets on its home page (b_lsid, _uuid, buvid_fp) plus the
 * buvid pair its finger endpoint hands out. The home page is read first because the ranking endpoint
 * refuses a visitor that never loaded it.
 */
async function bootstrapCookie(): Promise<string> {
  const jar = new Map<string, string>();
  const home = await fetchListing("https://www.bilibili.com/", { headers: BASE_HEADERS, timeoutMs: 20_000 });
  const stored = (home.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  for (const line of stored) {
    const pair = line.split(";")[0] ?? "";
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
  const header = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  try {
    const spi = await fetchListing("https://api.bilibili.com/x/frontend/finger/spi", { headers: { ...BASE_HEADERS, cookie: header() }, timeoutMs: 15_000 });
    const data = (JSON.parse(spi.text()) as BiliResponse<{ b_3?: string; b_4?: string }>).data;
    if (data?.b_3) jar.set("buvid3", data.b_3);
    if (data?.b_4) jar.set("buvid4", data.b_4);
  } catch {
    // The home page's own buvid3 is enough when the finger endpoint is down.
  }
  if (!jar.has("buvid3")) throw new FetchError("bilibili: no visitor cookie");
  if (!jar.has("b_nut")) jar.set("b_nut", String(Math.floor(Date.now() / 1000)));
  // The signed space endpoints reject a visitor without a device identity: the site's own scripts
  // mint one per browser, so mint the same shape here.
  if (!jar.has("_uuid")) {
    const hex = Math.floor(Date.now() / 1000).toString(16);
    const pad = (n: number, c: string) => c.repeat(n);
    jar.set("_uuid", `${hex}${pad(4, "A")}${pad(4, "B")}${pad(4, "C")}-${pad(4, "D")}-${pad(12, "E")}`.toUpperCase());
  }
  const session = credential("collectors", "BILIBILI_SESSDATA");
  if (session) jar.set("SESSDATA", session);
  return header();
}

async function cookieHeader(refresh = false): Promise<string> {
  if (!refresh && cookie && Date.now() - cookie.at < COOKIE_TTL_MS) return cookie.value;
  cookie = { value: await bootstrapCookie(), at: Date.now() };
  return cookie.value;
}

async function biliFetch(path: string, params: Record<string, string | number | undefined> = {}, retried = false): Promise<any> {
  const query = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
  const res = await fetchListing(`https://api.bilibili.com${path}${query ? `?${query}` : ""}`, {
    headers: { ...BASE_HEADERS, cookie: await cookieHeader(retried) },
    timeoutMs: 20_000,
  });
  let body: BiliResponse<unknown>;
  try {
    body = JSON.parse(res.text()) as BiliResponse<unknown>;
  } catch {
    throw new FetchError(`bilibili ${path}: response is not JSON (HTTP ${res.status})`);
  }
  if (RISK_CONTROL.has(body.code)) {
    // A rejected fingerprint is replaced once; a second rejection is the endpoint refusing this host.
    cookie = null;
    wbi = null;
    if (!retried) return biliFetch(path, params, true);
    throw new FetchError(`bilibili ${path}: risk control (${body.code})`);
  }
  if (body.code !== 0) throw new FetchError(`bilibili ${path}: ${body.code} ${body.message ?? ""}`.trim());
  return body.data;
}

/** The tab list that reorders the two key halves into the mixin key the wbi endpoints sign with. */
const MIXIN_TAB = [46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52];

let wbi: { mixin: string; at: number } | null = null;

async function mixinKey(): Promise<string> {
  if (wbi && Date.now() - wbi.at < WBI_TTL_MS) return wbi.mixin;
  const nav = await biliFetch("/x/web-interface/nav");
  const keys = [String(nav?.wbi_img?.img_url ?? ""), String(nav?.wbi_img?.sub_url ?? "")]
    .map((u) => u.slice(u.lastIndexOf("/") + 1).split(".")[0])
    .join("");
  if (keys.length < 64) throw new FetchError("bilibili nav: wbi keys missing");
  wbi = { mixin: MIXIN_TAB.map((i) => keys[i]).join("").slice(0, 32), at: Date.now() };
  return wbi.mixin;
}

/** wbi-signed read: params + wts, sorted, stripped of !'()* and closed with w_rid. */
async function signedFetch(path: string, params: Record<string, string | number | undefined>): Promise<any> {
  const mixin = await mixinKey();
  const all: Record<string, string> = { ...(params as Record<string, string>) };
  all.wts = String(Math.floor(Date.now() / 1000));
  const query = Object.keys(all)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(all[k]!)}`)
    .join("&")
    .replace(/[!'()*]/g, "");
  return biliFetch(path, { ...all, w_rid: createHash("md5").update(query + mixin).digest("hex") });
}

/** "MM:SS" / "HH:MM:SS" as the listings render it, in seconds. */
function durationSeconds(value: unknown): number {
  if (typeof value === "number") return value;
  const parts = String(value ?? "").split(":").map(Number);
  if (parts.length === 0 || parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

/** The search endpoint highlights matches with <em>; titles and descriptions arrive as markup. */
function plain(text: unknown): string {
  return collapseWhitespace(stripTags(String(text ?? "")));
}

/** A title that promises a scandal is selling an ad, not reporting on one. */
const CLICKBAIT = /震惊|炸裂|彻底绝望|悔哭|后悔|内幕|千万别|不看后悔|没想到|吊打|打脸|揭秘|重磅|速看/;

function videoCandidate(v: any): Candidate | null {
  const bvid = String(v?.bvid ?? "");
  const title = plain(v?.title);
  if (!bvid || !title) return null;
  const created = Number(v?.pubdate ?? v?.created ?? 0);
  const publishedAt = created > 0 ? new Date(created * 1000) : null;
  const desc = plain(v?.desc ?? v?.description ?? "");
  return {
    url: `https://www.bilibili.com/video/${bvid}`,
    title,
    author: plain(v?.author ?? v?.owner?.name) || null,
    publishedAt,
    publicationTime: publishedAt ? publishedAt.toISOString() : null,
    excerpt: desc ? desc.slice(0, 500) : null,
    bodyStatus: "pending",
    raw: {
      bvid,
      aid: Number(v?.aid ?? v?.id ?? 0) || null,
      mid: Number(v?.mid ?? v?.owner?.mid ?? 0) || null,
      duration: durationSeconds(v?.duration ?? v?.length),
      play: Number(v?.play ?? v?.stat?.view ?? 0) || 0,
      like: Number(v?.like ?? v?.stat?.like ?? 0) || 0,
      reply: Number(v?.video_review ?? v?.stat?.reply ?? 0) || 0,
      tid: Number(v?.typeid ?? v?.tid ?? 0) || null,
      tname: plain(v?.typename ?? v?.tname) || null,
      media: "video",
    },
  };
}

/**
 * Every car video the source's mode offers, filtered by the pack's floor: a video too short or too
 * little watched carries no technical account, and a clickbait title is an ad.
 */
export async function fetchBilibili(source: SourceRow): Promise<Candidate[]> {
  const c = source.config;
  const mode = String(c.mode ?? "ranking");
  const rid = Number(c.rid ?? CAR_RID);
  const minDuration = Number(c.minDurationSeconds ?? 180);
  const minPlay = Number(c.minPlay ?? 0);
  const pages = Math.max(1, Math.min(5, Number(c.pages ?? 1)));
  const found: Array<Candidate | null> = [];

  if (mode === "ranking") {
    const data = await biliFetch("/x/web-interface/ranking/v2", { rid, type: "all" });
    for (const v of data?.list ?? []) found.push(videoCandidate(v));
  } else if (mode === "space") {
    const mids = (Array.isArray(c.mids) ? c.mids : []).map(Number).filter((n: number) => n > 0);
    if (mids.length === 0) throw new FetchError("bilibili space mode needs config.mids");
    // One channel the risk-control layer refuses must not cost the others their read, but a read
    // where every channel was refused is a failure of the source, not an empty listing.
    const failures: string[] = [];
    let reads = 0;
    for (const mid of mids) {
      try {
        const data = await signedFetch("/x/space/wbi/arc/search", { mid, ps: 30, pn: 1, order: "pubdate", platform: "web" });
        reads++;
        for (const v of data?.list?.vlist ?? []) found.push(videoCandidate({ ...v, mid }));
      } catch (e) {
        failures.push(`mid=${mid}: ${String(e).slice(0, 120)}`);
      }
    }
    if (reads === 0) throw new FetchError(`bilibili space: all ${mids.length} channels failed; ${failures[0] ?? "no error recorded"}`);
  } else if (mode === "search") {
    const keywords: string[] = (Array.isArray(c.keywords) ? c.keywords : []).map(String).filter(Boolean);
    if (keywords.length === 0) throw new FetchError("bilibili search mode needs config.keywords");
    const failures: string[] = [];
    let reads = 0;
    for (const keyword of keywords) {
      for (let page = 1; page <= pages; page++) {
        try {
          const data = await biliFetch("/x/web-interface/search/type", { search_type: "video", keyword, order: "pubdate", page, tids: rid });
          reads++;
          const results: any[] = Array.isArray(data?.result) ? data.result : [];
          for (const v of results) found.push(videoCandidate(v));
          if (results.length === 0) break;
        } catch (e) {
          failures.push(`"${keyword}" p${page}: ${String(e).slice(0, 120)}`);
          break;
        }
      }
    }
    if (reads === 0) throw new FetchError(`bilibili search: every keyword failed; ${failures[0] ?? "no error recorded"}`);
  } else {
    throw new FetchError(`bilibili: unknown mode ${mode}`);
  }

  const seen = new Set<string>();
  const kept: Candidate[] = [];
  for (const candidate of found) {
    if (!candidate) continue;
    const raw = (candidate.raw ?? {}) as Record<string, unknown>;
    if (seen.has(candidate.url)) continue;
    if (Number(raw.duration ?? 0) < minDuration) continue;
    if (Number(raw.play ?? 0) < minPlay) continue;
    if (CLICKBAIT.test(candidate.title)) continue;
    seen.add(candidate.url);
    kept.push(candidate);
  }
  return kept;
}

/**
 * What the video says, as far as it can be read without an account: the uploader's own description,
 * their subtitle file when BILIBILI_SESSDATA is set, then the most-liked reactions. The sections are
 * labelled, so the writer can tell the uploader's account from the audience's.
 */
export async function bilibiliBody(video: Pick<Candidate, "url" | "excerpt" | "raw">): Promise<{ text: string; comments: number; subtitles: boolean }> {
  const raw = (video.raw ?? {}) as Record<string, unknown>;
  const aid = Number(raw.aid ?? 0);
  const parts: string[] = [];
  const description = collapseWhitespace(video.excerpt ?? "");
  if (description) parts.push(`【视频简介】\n${description}`);

  let subtitles = false;
  const bvid = String(video.url).split("/video/")[1] ?? "";
  if (bvid && credential("collectors", "BILIBILI_SESSDATA")) {
    const text = await subtitleBody(bvid).catch(() => "");
    if (text) {
      parts.push(`【视频字幕（机器转写）】\n${text}`);
      subtitles = true;
    }
  }

  let comments = 0;
  if (aid > 0) {
    // sort=1 is by likes: the reactions the audience itself voted up.
    const data = await biliFetch("/x/v2/reply", { type: 1, oid: aid, sort: 1, ps: 8, pn: 1 }).catch(() => null);
    const lines = ((data?.replies ?? []) as any[])
      .map((r) => collapseWhitespace(String(r?.content?.message ?? "")).slice(0, COMMENT_MAX))
      .filter((line) => line.length >= 6)
      .slice(0, 8);
    if (lines.length) {
      parts.push(`【热门评论（观众观点，不是视频内容）】\n${lines.map((line) => `- ${line}`).join("\n")}`);
      comments = lines.length;
    }
  }
  return { text: parts.join("\n\n"), comments, subtitles };
}

/** The player's subtitle list and its JSON body, joined. Only an account gets past the player's gate. */
async function subtitleBody(bvid: string): Promise<string> {
  const view = await biliFetch("/x/web-interface/view", { bvid });
  const aid = Number(view?.aid ?? 0);
  const cid = Number(view?.cid ?? 0);
  if (!aid || !cid) return "";
  const player = await biliFetch("/x/player/v2", { aid, cid, bvid });
  const track = (player?.subtitle?.subtitles ?? [])[0];
  if (!track?.subtitle_url) return "";
  const url = String(track.subtitle_url).startsWith("//") ? `https:${track.subtitle_url}` : String(track.subtitle_url);
  const res = await fetchListing(url, { headers: { ...BASE_HEADERS, cookie: await cookieHeader() }, timeoutMs: 20_000 });
  const body = JSON.parse(res.text()) as { body?: Array<{ content?: string }> };
  const lines = (body.body ?? []).map((line) => collapseWhitespace(String(line.content ?? ""))).filter(Boolean);
  // Subtitle cues carry no punctuation of their own; one line per cue keeps the writer's paragraphs.
  return lines.join("\n").slice(0, 20_000);
}
