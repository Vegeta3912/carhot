import pg from "pg";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const ROOT = process.cwd();
const OUT = path.resolve(process.env.MIRROR_OUT || "build/static-mirror");
const CONNECTION = process.env.DATABASE_URL || (await readFile(path.join(ROOT, ".neon-url"), "utf8")).trim();
const SITE_URL = process.env.MIRROR_SITE_URL || "https://vegeta.yoga";

const CAT = {
  industry: "行业",
  "new-models": "新车",
  opinion: "观点",
  research: "研究",
  review: "评测",
  tech: "技术",
};
const KIND = { daily: "日报", weekly: "周报", monthly: "月报" };

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[c]);
const safeUrl = (v) => {
  try {
    const u = new URL(String(v));
    return ["http:", "https:"].includes(u.protocol) ? u.href : "";
  } catch {
    return "";
  }
};
const dtf = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false,
});
const df = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
});
const fmt = (v) => (v ? dtf.format(new Date(v)).replace(/\//g, "-") : "时间未记");
const day = (v) => (v ? df.format(new Date(v)).replace(/\//g, "-") : "日期未记");

const client = new pg.Client({ connectionString: CONNECTION });
await client.connect();

const { rows: items } = await client.query(`
  select p.article_id, p.title, p.summary, p.reason, p.category, p.tags,
         p.score, p.channel, p.first_party, p.url, p.published_at,
         p.discovered_at, p.sort_at, p.body_mode,
         coalesce(s.name, p.source_id) as source_name
  from publications p
  left join sources s on s.id = p.source_id
  where p.visibility = 'public' and p.selected and p.seat
  order by p.sort_at desc
`);
const { rows: reports } = await client.query(`
  select kind, key, window_start, window_end, generated_at, content
  from reports order by generated_at desc
`);
await client.end();

const byId = new Map(items.map((r) => [r.article_id, r]));
const cats = [...new Set(items.map((r) => r.category).filter(Boolean))].sort();
const css = `:root{--paper:#f3efe6;--ink:#211f1a;--ink3:#726d61;--red:#b6432e;--green:#5d6b52;--line:#d8d1c2}
*{box-sizing:border-box}html{scroll-behavior:smooth}
body{margin:0;color:var(--ink);font-family:"Songti SC","Noto Serif CJK SC",Georgia,serif;line-height:1.7;
background-color:var(--paper);
background-image:radial-gradient(circle at 12% 8%,rgba(182,67,46,.07),transparent 38%),
radial-gradient(circle at 88% 2%,rgba(93,107,82,.09),transparent 34%),
repeating-linear-gradient(115deg,transparent 0 22px,rgba(33,31,26,.018) 22px 23px)}
a{color:inherit;text-decoration:none}a:hover{color:var(--red)}
.wrap{max-width:1180px;margin:0 auto;padding:0 28px}
.masthead{padding:42px 0 26px;border-bottom:3px double var(--ink);display:grid;grid-template-columns:minmax(0,1fr) auto;gap:24px;align-items:end}
.brand{font-size:clamp(48px,8vw,104px);line-height:.86;letter-spacing:-.06em;font-weight:700;margin:0}
.brand em{font-style:normal;color:var(--red)}
.kicker{font:600 12px/1.4 ui-sans-serif,system-ui,sans-serif;letter-spacing:.24em;color:var(--red);text-transform:uppercase;margin-bottom:14px}
.stamp{font:500 13px/1.6 ui-sans-serif,system-ui,sans-serif;color:var(--ink3);text-align:right;padding-bottom:6px}
.stamp b{display:block;font-size:28px;line-height:1;color:var(--ink);letter-spacing:-.03em}
.lead{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(260px,.8fr);gap:42px;padding:38px 0 34px;border-bottom:1px solid var(--line)}
.lead h2{font-size:clamp(28px,4vw,46px);line-height:1.2;margin:8px 0 14px;letter-spacing:-.02em}
.lead p{font:16px/1.85 ui-sans-serif,system-ui,sans-serif;color:#4a463e;margin:0}
.lead aside{border-left:3px solid var(--red);padding-left:20px;align-self:end}
.lead aside small{font:600 11px/1 ui-sans-serif,system-ui,sans-serif;letter-spacing:.18em;color:var(--red)}
.lead aside b{display:block;font:600 15px/1.5 ui-sans-serif,system-ui,sans-serif;margin:10px 0}
.lead aside a{font:600 13px/1 ui-sans-serif,system-ui,sans-serif;border-bottom:1px solid var(--red);padding-bottom:3px}
.tools{position:sticky;top:0;z-index:5;background:rgba(243,239,230,.94);backdrop-filter:blur(8px);border-bottom:1px solid var(--line);padding:14px 0}
.tools .wrap{display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.tools input{flex:1;min-width:180px;border:0;border-bottom:1px solid var(--ink);background:transparent;padding:8px 2px;font:15px ui-sans-serif,system-ui,sans-serif;color:var(--ink);outline:none}
.chips{display:flex;gap:8px;flex-wrap:wrap}
.chip{border:1px solid var(--line);border-radius:999px;padding:6px 13px;font:13px ui-sans-serif,system-ui,sans-serif;cursor:pointer;background:transparent;color:var(--ink3)}
.chip[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:var(--paper)}
.count{font:12px ui-sans-serif,system-ui,sans-serif;color:var(--ink3);white-space:nowrap}
.feed{padding:12px 0 70px}
.row{display:grid;grid-template-columns:58px minmax(0,1fr) auto;gap:18px;padding:22px 0;border-bottom:1px solid var(--line);align-items:start}
.row:nth-child(3n+1){padding-left:16px}.row:nth-child(4n+2){padding-left:6px}
.num{font:700 13px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--red);padding-top:6px}
.meta{font:12px/1.4 ui-sans-serif,system-ui,sans-serif;color:var(--ink3);display:flex;gap:10px;flex-wrap:wrap}
.meta i{font-style:normal;color:var(--red)}
.row h3{font-size:clamp(19px,2.4vw,27px);line-height:1.35;margin:8px 0;letter-spacing:-.01em}
.row p{font:14px/1.8 ui-sans-serif,system-ui,sans-serif;color:#575247;margin:0;max-width:74ch}
.tags{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
.tag{font:11px/1 ui-sans-serif,system-ui,sans-serif;color:var(--green);border:1px solid var(--line);padding:5px 8px;border-radius:2px}
.src{font:12px ui-sans-serif,system-ui,sans-serif;color:var(--ink3);border-bottom:1px solid var(--line);padding-bottom:2px;margin-top:5px;white-space:nowrap}
.empty{padding:60px 0;text-align:center;color:var(--ink3);font:15px ui-sans-serif,system-ui,sans-serif}
.foot{border-top:3px double var(--ink);padding:24px 0 50px;font:12px/1.8 ui-sans-serif,system-ui,sans-serif;color:var(--ink3);display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap}
.page{padding:30px 0 70px;max-width:820px;margin:0 auto}
.page h1{font-size:clamp(30px,5vw,52px);line-height:1.22;margin:16px 0}
.page .body{font:17px/1.95 ui-sans-serif,system-ui,sans-serif;color:#3d3932}
.page .body p{margin:0 0 20px}
.box{border-left:3px solid var(--green);padding:2px 0 2px 18px;margin:26px 0;color:#4a463e;font:15px/1.85 ui-sans-serif,system-ui,sans-serif}
.rel{margin-top:46px;border-top:1px solid var(--line);padding-top:20px}
.rel a{display:block;padding:10px 0;border-bottom:1px solid var(--line);font:15px/1.5 ui-sans-serif,system-ui,sans-serif}
.back{font:13px ui-sans-serif,system-ui,sans-serif;border-bottom:1px solid var(--ink);padding-bottom:3px;display:inline-block;margin-bottom:22px}
.report{padding:16px 0;border-bottom:1px solid var(--line);display:grid;grid-template-columns:76px 1fr auto;gap:18px;align-items:baseline}
.report b{font:700 13px ui-sans-serif,system-ui,sans-serif;color:var(--red)}
.report span{font-size:19px}
.sec{margin:34px 0}
.sec>h2{font:600 13px/1 ui-sans-serif,system-ui,sans-serif;letter-spacing:.16em;color:var(--red);border-bottom:1px solid var(--line);padding-bottom:10px;margin:0 0 18px}
.flash{padding:14px 0;border-bottom:1px dotted var(--line)}
.flash h3{font-size:20px;line-height:1.4;margin:0 0 6px}
.flash p{font:14px/1.8 ui-sans-serif,system-ui,sans-serif;color:#575247;margin:0}
.metric{display:inline-block;margin:0 26px 12px 0;font:12px ui-sans-serif,system-ui,sans-serif;color:var(--ink3)}
.metric b{display:block;font-size:26px;color:var(--ink);line-height:1.2}
@media(max-width:760px){.wrap{padding:0 18px}.masthead{grid-template-columns:1fr;gap:8px}.stamp{text-align:left}.lead{grid-template-columns:1fr;gap:24px}.row{grid-template-columns:34px minmax(0,1fr);gap:10px}.src{grid-column:2;margin-top:2px}.tools .wrap{align-items:flex-start}.report{grid-template-columns:60px 1fr}}
`;
const feedJs = `const rows=[...document.querySelectorAll(".row")];const q=document.querySelector("#q");const count=document.querySelector("#count");let cat="";
document.querySelectorAll("[data-filter]").forEach(b=>b.addEventListener("click",()=>{cat=b.dataset.filter;document.querySelectorAll("[data-filter]").forEach(x=>x.setAttribute("aria-pressed",String(x===b)));apply()}));
q.addEventListener("input",apply);function apply(){const s=q.value.trim().toLowerCase();let n=0;rows.forEach(r=>{const ok=(!cat||r.dataset.cat===cat)&&(!s||r.dataset.text.includes(s));r.hidden=!ok;if(ok)n++});count.textContent=n+" 条";document.querySelector("#empty").hidden=n>0}apply();`;

const shell = (title, body, extra = "", css = "../assets/style.css") => `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="CarHOT 汽车行业动态镜像">
<link rel="stylesheet" href="${css}">${extra}</head><body>
<div class="wrap"><header class="masthead"><div><div class="kicker">CarHOT · 汽车行业动态</div><h1 class="brand">今天<em>车圈</em></h1></div>
<div class="stamp"><b>${day(new Date())}</b>按时间往下翻</div></header></div>${body}
<footer class="foot"><div class="wrap"><span>CarHOT 静态镜像 · 数据取自 Neon</span><span>原文归各信源所有</span></div></footer></body></html>`;

const itemLink = (id) => `item/${encodeURIComponent(id)}.html`;
const subItemLink = (id) => `../item/${encodeURIComponent(id)}.html`;
const tagHtml = (tags = []) => tags.length
  ? `<div class="tags">${tags.map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>`
  : "";

function rowHtml(r, i) {
  const txt = [r.title, r.summary, r.source_name, ...(r.tags || [])].join(" ").toLowerCase();
  const u = safeUrl(r.url);
  return `<article class="row" data-cat="${esc(r.category || "")}" data-text="${esc(txt)}">
<div class="num">${String(i + 1).padStart(2, "0")}</div><div><div class="meta"><i>${esc(CAT[r.category] || r.category || "未分类")}</i><span>${esc(r.source_name)}</span><span>${fmt(r.sort_at)}</span>${r.first_party ? "<span>一手</span>" : ""}</div>
<h3><a href="${itemLink(r.article_id)}">${esc(r.title)}</a></h3>${r.summary ? `<p>${esc(r.summary)}</p>` : ""}${tagHtml(r.tags)}</div>
${u ? `<a class="src" href="${esc(u)}" target="_blank" rel="noopener">看原文 ↗</a>` : ""}</article>`;
}

function flashHtml(it) {
  const u = safeUrl(it.sourceUrl);
  return `<div class="flash"><h3>${it.itemId && byId.has(it.itemId) ? `<a href="${subItemLink(it.itemId)}">${esc(it.title)}</a>` : esc(it.title)}</h3>
<p>${esc(it.summary)}</p><div class="meta" style="margin-top:8px"><span>${esc(it.sourceName || it.role || "")}</span><span>${esc(it.publishedAt ? fmt(it.publishedAt) : "")}</span>${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">原文 ↗</a>` : ""}</div></div>`;
}

await mkdir(path.join(OUT, "assets"), { recursive: true });
await mkdir(path.join(OUT, "item"), { recursive: true });
await mkdir(path.join(OUT, "reports"), { recursive: true });
await writeFile(path.join(OUT, "assets/style.css"), css);

const latestDaily = reports.find((r) => r.kind === "daily" && r.content?.lead);
const lead = latestDaily?.content?.lead;
const leadBlock = lead ? `<section class="lead"><div><div class="kicker">今日头条 · ${esc(latestDaily.content.date || day(latestDaily.window_start))}</div>
<h2>${esc(lead.title)}</h2><p>${esc(lead.leadParagraph)}</p></div>
<aside><small>完整日报</small><b>${esc(String(latestDaily.content.metrics?.totalEvents ?? "—"))} 条动态<br>${esc(String(latestDaily.content.metrics?.sourcesCount ?? "—"))} 个信源</b>
<a href="reports/${esc(latestDaily.kind)}-${esc(latestDaily.key)}.html">翻到日报 →</a></aside></section>` : "";

const chips = ["", ...cats].map((c) => `<button class="chip" data-filter="${esc(c)}" aria-pressed="${c === ""}">${esc(c ? CAT[c] || c : "全部")}</button>`).join("");
const home = `<div class="wrap">${leadBlock}<div class="tools"><div class="wrap"><div class="chips">${chips}</div><input id="q" placeholder="找车、找品牌、找关键词" aria-label="搜索"><span class="count" id="count"></span></div></div>
<main class="feed">${items.map(rowHtml).join("")}<div class="empty" id="empty" hidden>没有匹配的内容，换个词试试。</div></main>
<nav class="report"><b>归档</b><span><a href="reports/index.html">日报 / 周报 / 月报</a></span><span>${reports.length} 期</span></nav></div>`;
await writeFile(path.join(OUT, "index.html"), shell("CarHOT · 汽车行业动态", home, `<script>${feedJs}</script>`, "assets/style.css"));

const reportIndex = `<div class="wrap"><section class="page" style="max-width:none"><div class="kicker">归档</div><h1>日报与周报</h1>
<p class="body">每期都从当天入库的内容里挑重点，保留原始链接。</p>
${reports.map((r) => `<div class="report"><b>${esc(KIND[r.kind] || r.kind)}</b><span><a href="${esc(r.kind)}-${esc(r.key)}.html">${esc(day(r.window_start))} · ${esc(r.content?.lead?.title || r.key)}</a></span><span>${fmt(r.generated_at)}</span></div>`).join("")}
<p style="margin-top:28px"><a class="back" href="../index.html">← 回到最新</a></p></section></div>`;
await writeFile(path.join(OUT, "reports/index.html"), shell("CarHOT · 报告归档", reportIndex));

for (const r of reports) {
  const c = r.content || {};
  const metrics = Object.entries(c.metrics || {}).map(([k, v]) => `<span class="metric"><b>${esc(v)}</b>${esc({ totalEvents: "条动态", sourcesCount: "个信源", modelsReleased: "款新车", firstPartyEvents: "条一手" }[k] || k)}</span>`).join("");
  const sections = (c.sections || []).map((s) => `<section class="sec"><h2>${esc(s.label || "重点")}</h2>${(s.items || []).map(flashHtml).join("")}</section>`).join("");
  const flashes = (c.flashes || []).length ? `<section class="sec"><h2>快讯</h2>${c.flashes.map(flashHtml).join("")}</section>` : "";
  const body = `<div class="wrap"><article class="page"><a class="back" href="../index.html">← 回到最新</a><div class="kicker">${esc(KIND[r.kind] || r.kind)} · ${esc(day(r.window_start))}</div>
<h1>${esc(c.lead?.title || r.key)}</h1><div class="body">${esc(c.lead?.leadParagraph || "")}</div>
<div class="box">${metrics || "本期没有统计数字。"}</div>${sections}${flashes}
<p style="margin-top:34px"><a class="back" href="index.html">← 全部归档</a></p></article></div>`;
  await writeFile(path.join(OUT, `reports/${r.kind}-${r.key}.html`), shell(`${KIND[r.kind] || r.kind} · ${day(r.window_start)} · CarHOT`, body));
}

for (const r of items) {
  const u = safeUrl(r.url);
  const related = items.filter((x) => x.category === r.category && x.article_id !== r.article_id).slice(0, 5);
  const body = `<div class="wrap"><article class="page"><a class="back" href="../index.html">← 回到最新</a><div class="kicker">${esc(CAT[r.category] || r.category || "未分类")} · ${esc(r.source_name)}</div>
<h1>${esc(r.title)}</h1><div class="meta"><span>${fmt(r.sort_at)}</span>${r.first_party ? "<span>一手消息</span>" : ""}${r.score != null ? `<span>分值 ${esc(r.score)}</span>` : ""}</div>
<div class="body"><p>${esc(r.summary || "这一条没有中文摘要，去看原文。")}</p>${r.reason ? `<p>${esc(r.reason)}</p>` : ""}</div>
${tagHtml(r.tags)}${u ? `<p style="margin-top:28px"><a class="back" href="${esc(u)}" target="_blank" rel="noopener">读原文 ↗</a></p>` : ""}
${related.length ? `<div class="rel"><div class="kicker">同栏目的其他内容</div>${related.map((x) => `<a href="${subItemLink(x.article_id)}">${esc(x.title)}</a>`).join("")}</div>` : ""}</article></div>`;
  await writeFile(path.join(OUT, `item/${r.article_id}.html`), shell(`${r.title} · CarHOT`, body));
}

console.log(JSON.stringify({ items: items.length, reports: reports.length, categories: cats.length, out: OUT }));
