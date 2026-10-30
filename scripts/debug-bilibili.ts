// Prints what each Bilibili mode actually returns, for debugging risk control or signing.
// node --env-file=.env scripts/debug-bilibili.ts
import { closeDb } from "@aihot/backend/db";
import { fetchBilibili } from "@aihot/backend/sources/bilibili";

const configs = [
  { id: "ranking", config: { mode: "ranking", rid: 223 } },
  { id: "space", config: { mode: "space", mids: [97503781, 383489051] } },
  { id: "search", config: { mode: "search", keywords: ["电池 拆解"], rid: 223, pages: 1 } },
];
for (const { id, config } of configs) {
  try {
    const list = await fetchBilibili({ config } as any);
    console.log(JSON.stringify({ id, found: list.length, first: list.slice(0, 2).map((c) => ({ url: c.url, title: c.title, pub: c.publishedAt?.toISOString()?.slice(0, 10) })) }));
  } catch (e) {
    console.log(JSON.stringify({ id, error: String(e).slice(0, 300) }));
  }
}
await closeDb();
