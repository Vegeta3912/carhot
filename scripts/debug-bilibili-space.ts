// Reproduces the space-mode call chain (cookie -> nav -> signed arc search) and prints each hop.
// node --env-file=.env scripts/debug-bilibili-space.ts
import { closeDb } from "@aihot/backend/db";
import { fetchListing } from "@aihot/backend/sources/listing-fetch";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const BASE = { "user-agent": UA, referer: "https://www.bilibili.com/", accept: "application/json, text/html;q=0.9" };

const home = await fetchListing("https://www.bilibili.com/", { headers: BASE, timeoutMs: 20_000 });
const jar = new Map<string, string>();
for (const line of (home.headers as any).getSetCookie?.() ?? []) {
  const pair = line.split(";")[0] ?? ""; const eq = pair.indexOf("=");
  if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
}
const spi = await fetchListing("https://api.bilibili.com/x/frontend/finger/spi", { headers: { ...BASE, cookie: [...jar].map(([k,v])=>`${k}=${v}`).join("; ") }, timeoutMs: 15_000 });
const sd = (JSON.parse(spi.text()) as any).data;
jar.set("buvid3", sd.b_3); jar.set("buvid4", sd.b_4);
jar.set("b_nut", String(Math.floor(Date.now()/1000)));
const hex = Math.floor(Date.now()/1000).toString(16);
jar.set("_uuid", `${hex}${"A".repeat(4)}${"B".repeat(4)}${"C".repeat(4)}-${"D".repeat(4)}-${"E".repeat(12)}`.toUpperCase());
const cookie = [...jar].map(([k,v])=>`${k}=${v}`).join("; ");
console.log("cookies:", [...jar.keys()].join(","));

const get = async (path: string, params: Record<string,string|number>) => {
  const q = Object.entries(params).map(([k,v])=>`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
  const res = await fetchListing(`https://api.bilibili.com${path}?${q}`, { headers: { ...BASE, cookie }, timeoutMs: 20_000 });
  return JSON.parse(res.text());
};

const nav = await get("/x/web-interface/nav", {});
const keys = [nav.data.wbi_img.img_url, nav.data.wbi_img.sub_url].map((u: string) => u.slice(u.lastIndexOf("/")+1).split(".")[0]).join("");
const TAB = [46,47,18,2,53,8,23,32,15,50,10,31,58,3,45,35,27,43,5,49,33,9,42,19,29,28,14,39,12,38,41,13,37,48,7,16,24,55,40,61,26,17,0,1,60,51,30,4,22,25,54,21,56,59,6,63,57,62,11,36,20,34,44,52];
const mixin = TAB.map((i)=>keys[i]).join("").slice(0,32);
const { createHash } = await import("node:crypto");
const wts = Math.floor(Date.now()/1000);
const params = { mid: 97503781, ps: 5, pn: 1, order: "pubdate", platform: "web", wts: String(wts) };
const query = Object.keys(params).sort().map((k)=>`${encodeURIComponent(k)}=${encodeURIComponent((params as any)[k])}`).join("&").replace(/[!'()*]/g, "");
const w_rid = createHash("md5").update(query + mixin).digest("hex");
try {
  const r = await get("/x/space/wbi/arc/search", { ...params, w_rid });
  console.log("space code:", r.code, r.message ?? "", "n:", r.data?.list?.vlist?.length ?? 0);
} catch (e) { console.log("space fetch error:", String(e).slice(0, 200)); }
await closeDb();
