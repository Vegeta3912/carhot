// Autohome's video site (v.autohome.com.cn): the front-page listing and a video's own page.
//
// The listing is server-rendered HTML: titles and /v-<id>.html links, but no timestamps. The
// timestamps, the channel's description and its play counts live in the detail page's __NEXT_DATA__
// JSON, which the body step reads and hands back so the candidate's publication time is filled in.
import { collapseWhitespace, stripTags } from "../lib/text.ts";
import { fetchListing } from "./listing-fetch.ts";
import { FetchError, type Candidate, type SourceRow } from "./types.ts";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const LIST_URL = "https://v.autohome.com.cn/";

/** A title that promises a scandal is selling an ad, not reporting on one. */
const CLICKBAIT = /震惊|炸裂|彻底绝望|悔哭|后悔|内幕|千万别|不看后悔|没想到|吊打|打脸|揭秘|重磅|速看/;

/**
 * Every video the front page offers. The page is editorial selection refreshed through the day, so
 * a candidate carries no publication time yet — the detail read supplies it before anything is judged.
 */
export async function fetchAutohome(source: SourceRow): Promise<Candidate[]> {
  const res = await fetchListing(LIST_URL, {
    headers: { "user-agent": UA, accept: "text/html", "accept-language": "zh-CN,zh;q=0.9" },
    timeoutMs: 20_000,
  });
  if (res.status !== 200) throw new FetchError(`autohome: listing HTTP ${res.status}`);
  const html = res.text();

  const seen = new Set<string>();
  const kept: Candidate[] = [];
  // A card's link carries no title itself: the caption lives in the title attribute of the first
  // element inside the card (the caption anchor's own attribute, or the thumbnail's). The page
  // repeats each link, so the first read of an id wins.
  const re = /<a href="\/v-(\d+)\.html[^"]*"[^>]*>((?:(?!<\/a>)[\s\S]){0,1200}?)<\/a>/g;
  for (const [, id, inner] of html.matchAll(re)) {
    if (seen.has(id)) continue;
    const title = inner.match(/title="([^"]{8,})"/)?.[1];
    if (!title) continue;
    const url = `https://v.autohome.com.cn/v-${id}.html`;
    const clean = collapseWhitespace(stripTags(title));
    if (CLICKBAIT.test(clean)) continue;
    seen.add(id);
    kept.push({
      url,
      title: clean,
      author: null,
      publishedAt: null,
      publicationTime: null,
      excerpt: null,
      bodyStatus: "pending",
      raw: { bizId: id, media: "video" },
    });
  }
  if (kept.length === 0) throw new FetchError("autohome: listing parsed to zero videos");
  return kept;
}

/**
 * What the video offers in text: the channel's own description plus its publication facts. There is
 * no transcript on the site and the comment API needs another host's credentials, so the description
 * is the whole account — short but the uploader's own words.
 */
export async function autohomeBody(video: { url: string }): Promise<{ text: string; publishedAt: Date | null }> {
  const res = await fetchListing(video.url, {
    headers: { "user-agent": UA, accept: "text/html", "accept-language": "zh-CN,zh;q=0.9", referer: LIST_URL },
    timeoutMs: 20_000,
  });
  const html = res.text();
  const match = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) throw new FetchError("autohome: detail page has no __NEXT_DATA__");
  const props = (JSON.parse(match[1]!) as { props?: { pageProps?: { videoContent?: Record<string, unknown> } } }).props?.pageProps?.videoContent;
  if (!props) throw new FetchError("autohome: detail page has no videoContent");

  const title = collapseWhitespace(stripTags(String(props.title ?? "")));
  const description = collapseWhitespace(stripTags(String(props.content ?? props.introduction ?? "")));
  const parts: string[] = [];
  if (description) parts.push(`【视频简介】\n${description}`);

  const meta: string[] = [];
  if (props.authorName) meta.push(`作者：${props.authorName}`);
  const publishedAt = parsePublishDate(props.publishDate);
  if (publishedAt) meta.push(`发布时间：${publishedAt.toISOString().slice(0, 16).replace("T", " ")}（北京时间）`);
  const plays = Number(props.playCount ?? 0);
  if (plays > 0) meta.push(`播放：${plays.toLocaleString("en-US")}`);
  if (meta.length) parts.push(`【发布信息】\n${meta.join("；")}`);

  const text = parts.join("\n\n");
  if (!text.trim() && !title) throw new FetchError("autohome: detail page is empty");
  return { text, publishedAt };
}

/** "2026-10-30 11:30:00" is Beijing time; null when absent or unparseable. */
function parsePublishDate(value: unknown): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(value ?? ""));
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m.map(Number) as unknown as number[];
  return new Date(Date.UTC(y!, mo! - 1, d!, h!, mi!, s!) - 8 * 3600_000);
}
