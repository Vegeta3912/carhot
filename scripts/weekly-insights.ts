// 每周创新线索：从信号层筛出的候选里提炼「值得跟的方向」，并生成单文件 HTML 周报。
//
//   node --env-file=.env scripts/weekly-insights.ts              # 上一周
//   node --env-file=.env scripts/weekly-insights.ts 2026-W44    # 指定周
//
// 前后两步：weekly-signals.ts 算统计（免费），本脚本调模型提炼（一次约几分钱）。
// 产出落在 <归档>/weekly/<周>/ 下：创新线索.json / 创新线索周报-<周>.html，并更新 <归档>/ledger.csv。
import { readFile, writeFile, mkdir, access, readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { chatJson } from "@aihot/backend/providers/llm";
import { modelSources } from "@aihot/backend/editorial/models";
import { closeDb } from "@aihot/backend/db";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const ROOT = process.env.CARHOT_ARCHIVE_ROOT
  ? resolve(process.env.CARHOT_ARCHIVE_ROOT)
  : resolve(REPO, "..", "CarHOT归档");

const pad = (n: number) => String(n).padStart(2, "0");
const exists = (p: string) => access(p).then(() => true, () => false);

function weekDates(week: string): string[] {
  const [y, w] = week.split("-W").map(Number);
  const jan4 = new Date(Date.UTC(y!, 0, 4));
  const dayNum = jan4.getUTCDay() || 7;
  const week1 = new Date(jan4.getTime() - (dayNum - 1) * 86400_000);
  const start = new Date(week1.getTime() + (w! - 1) * 7 * 86400_000);
  return Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86400_000).toISOString().slice(0, 10));
}
const prevWeek = (week: string) => {
  const [y, w] = week.split("-W").map(Number);
  return w === 1 ? `${y! - 1}-W52` : `${y}-W${pad(w! - 1)}`;
};
const currentWeek = (): string => {
  const now = new Date();
  const t = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return `${t.getUTCFullYear()}-W${pad(Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7))}`;
};

const week = process.argv[2] && /^\d{4}-W\d{2}$/.test(process.argv[2]) ? process.argv[2] : prevWeek(currentWeek());
const dir = resolve(ROOT, "weekly", week);

const run = (script: string, args: string[]) =>
  new Promise<number>((done) => {
    const c = spawn(process.execPath, [resolve(REPO, script), ...args], { cwd: REPO, stdio: "inherit" });
    c.on("close", (code) => done(code ?? 1));
  });

// 先把归档补到最新：周一跑时，周末两天的数据要等这次补跑才会落到文件里
await run("scripts/archive-daily.ts", []);
// 信号层永远重算一遍，避免用过期统计
if ((await run("scripts/weekly-signals.ts", [prevWeek(week), week])) !== 0) throw new Error("信号层计算失败");

const signalsPath = resolve(dir, "signals.json");
if (!(await exists(signalsPath))) {
  console.log(JSON.stringify({ week, skipped: "这一周没有归档数据，先跑 archive-daily.ts 补数据" }));
  process.exit(0);
}
const stats = JSON.parse(await readFile(signalsPath, "utf8"));
if (stats.candidates === 0) {
  console.log(JSON.stringify({ week, skipped: "本周没有进入候选池的条目" }));
  process.exit(0);
}

// 候选条目明细（带链接，供证据引用）
interface Entry {
  id: string; date: string; title: string; summary: string | null; source_name: string | null;
  url: string; selected: boolean; score: number | null; tags: string[]; story_id: number | null;
}
const entries = new Map<string, Entry>();
for (const day of weekDates(week)) {
  const f = resolve(ROOT, "daily", day.slice(0, 4), day.slice(5, 7), day, "entries.jsonl");
  if (!(await exists(f))) continue;
  for (const line of (await readFile(f, "utf8")).split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as Entry;
      entries.set(e.id, e);
    } catch { /* skip */ }
  }
}

// 本周候选：方向命中的条目里，精选或有评分的
const candidateIds: string[] = [...new Set(stats.dimensions.flatMap((d: any) => d.item_ids as string[]))]
  .filter((id) => entries.has(id))
  .filter((id) => {
    const e = entries.get(id)!;
    return e.selected || (e.score ?? 0) >= 60;
  })
  .slice(0, 90);

// 同一事件的多篇报道归到一起：框架已经做过事件归组，story_id 相同即为同一次发生。
// 这样模型看到的是「这件事被几个源说了」，而不是几十条互不相干的标题。
const groups = new Map<string, Entry[]>();
for (const id of candidateIds) {
  const e = entries.get(id)!;
  const key = e.story_id ? `story:${e.story_id}` : `solo:${id}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key)!.push(e);
}
const brief = [...groups.values()]
  .sort((a, b) => b.length - a.length)
  .map((g) => {
    const dims = [...new Set(g.flatMap((e) => stats.dimensions.filter((d: any) => d.item_ids.includes(e.id)).map((d: any) => d.name)))];
    const head = `[${g.map((e) => e.id).join(" | ")}] ${g[0]!.title}｜${g.length} 篇：${g.map((e) => e.source_name ?? "?").join("、")}｜${g[0]!.date}｜方向:${dims.join("/")}`;
    const body = (g[0]!.summary ?? "").replace(/\s+/g, " ").slice(0, 240);
    return `${head}\n${body}`;
  })
  .join("\n\n");

const dimTable = stats.dimensions
  .filter((d: any) => d.items > 0)
  .map((d: any) => `${d.name}：${d.items} 条 / ${d.sources} 个独立源 / ${d.resonance === "high" ? "强共振" : d.resonance === "medium" ? "中等" : "单源"} / 高频词 ${d.top_keywords.join("、")}`)
  .join("\n");

const Schema = z.object({
  overview: z.string().catch(""),
  signals: z.array(
    z.object({
      dimension: z.string().catch("其他"),
      title: z.string().catch(""),
      claim: z.string().catch(""),
      evidence_ids: z.array(z.string()).catch([]),
      companies: z.array(z.string()).catch([]),
      stage: z.string().catch("研究"),
      why_now: z.string().catch(""),
      relevance: z.enum(["core", "adjacent", "none"]).catch("none"),
      architecture: z.string().catch(""),
      next_check: z.string().catch(""),
      confidence: z.enum(["high", "medium", "low"]).catch("low"),
    }),
  ).catch([]),
  quiet_dimensions: z.array(z.string()).catch([]),
});

const system = `你是新能源汽车技术情报分析师，读者是整车集成架构工程师——他负责新能源乘用车与商用车的下车体架构和竞品对标，关心电池包布置、地板与传力路径、副车架、热管理管路、悬架、轻量化工艺，同时要做专利与标准必要专利筛查。

你的任务不是复述本周新闻，而是从新闻里挑出「创新信号」，并说清它往哪个方向走。

判断规则：
1. 被 3 个以上独立信源在同一周报道的同一技术点，才算趋势；单源单篇只能作为佐证，不能单独成条。
2. 优先抓「变化」：首次出现的技术路线、成本或指标跃升（能量密度、充电倍率、算力、减重比例）、供应链定点、量产时间前移或推迟、标准落地。
3. 排除：新车上市配置表、销量与财报、促销、试驾评测、谍照预告、纯表态型政策。这些不是创新。
4. 每条线索必须引用输入里真实存在的条目 id，不得编造，不得把两个不同技术点合成一条。
5. 阶段信号只能从这些里选：研究 / 样件 / 中试 / 定点 / 量产 / 降本 / 标准。
6. relevance 判断：core 指直接改变下车体设计（结构、布置、热管理、材料、工艺）；adjacent 指间接相关（电驱、补能、智驾算力对架构的影响）；none 指与结构无关（座舱娱乐、商业模式）。
7. 宁可少而准：给 5-9 条，其中至少 3 条 relevance 不是 none。没有信号就少给，不要凑数。
8. 同一件事被多个源报道时，合并成一条线索，evidence_ids 列出全部 id；只有一条证据的线索，confidence 最高只能给 medium。
9. 只做新能源汽车（纯电、插混、增程、燃料电池）的乘用车与商用车。两轮车、摩托车、低速代步车、飞行汽车一律不写；燃油车只在其技术被电动化方案改写时才提。
10. 召回、事故、诉讼本身不是创新线索：只有当它直接暴露了设计缺陷、并因此引发结构或热管理方案调整时才写，且 stage 归「量产」而不是「标准」。「标准」只指法规或行业标准的制定与变更。

全部用中文，句子短，不用形容词堆砌，不写"值得关注"这类空话。`;

const user = `周期：${week}（${stats.week_start} ~ ${stats.week_end}）
本周入库 ${stats.entries} 条，精选 ${stats.selected} 条，来自 ${stats.sources} 个信源。

【方向强度】
${dimTable}

【本周放量的公司】
${(stats.rising_entities ?? []).map((x: any) => `${x.tag}（${x.now}次/上周${x.before}次）`).join("；") || "无明显放量"}

【候选条目】（共 ${candidateIds.length} 条，方括号里是 id）
${brief}

只输出一个 JSON 对象，字段名照抄，不要加别的字段：

{
  "overview": "一句话说清这一周的产业节奏，不超过 40 字，不要句末句号",
  "signals": [
    {
      "dimension": "从【方向强度】里挑一个方向名原样填，不要自创",
      "title": "线索标题，不超过 22 字，说清是什么技术发生了什么变化",
      "claim": "一句话讲清这条线索，30-50 字，不写形容词",
      "evidence_ids": ["上面方括号里的 id", "可以多条，必须是真实存在的 id"],
      "companies": ["涉及的公司"],
      "stage": "研究|样件|中试|定点|量产|降本|标准 里选一个",
      "why_now": "为什么是这一周，40-70 字，点明共振或首次出现",
      "relevance": "core|adjacent|none",
      "architecture": "对电池包布置/地板传力/副车架/热管理/车架悬挂的具体含义，40-70 字；relevance 为 none 时填空字符串",
      "next_check": "下一步能查证的具体问题，30-50 字，要问得出口",
      "confidence": "high|medium|low"
    }
  ],
  "quiet_dimensions": ["本周确实没有信号的方向名"]
}

示例（照这个颗粒度写）：
{
  "dimension": "车身与轻量化",
  "title": "一体压铸下探到 3 万美元级车型",
  "claim": "福特 Fathom 用前后两件大型压铸替代 146 个零件，压铸件已批量下线。",
  "evidence_ids": ["us9if6xy1pjb3hnjzx5d5q87d"],
  "companies": ["福特"],
  "stage": "量产",
  "why_now": "此前一体压铸集中在中高端车型，3 万美元级量产意味着成本拐点已到，且已有实物件下线。",
  "relevance": "core",
  "architecture": "压铸分段决定了碰撞传力路径与维修策略，后地板一体压铸会把后碰吸能区从焊点结构改为铸件加强筋，影响门槛梁与后纵梁的接头设计。",
  "next_check": "该压铸件的材料牌号与热处理工艺，锁模力吨位是多少？",
  "confidence": "medium"
}`;

const picked = (await modelSources()).report;
console.log(JSON.stringify({ week, model: picked.model, candidates: candidateIds.length }));

const res = await chatJson({
  model: picked.model,
  purpose: "report_weekly",
  subject: `carhot-insights:${week}`,
  promptVersion: "carhot-insights-v5",
  system,
  user,
  schema: Schema,
  temperature: 0.3,
  maxTokens: 8000,
  timeoutMs: 240_000,
});

const data = res.data;
const known = new Set(candidateIds);
const signals = data.signals
  .map((s) => ({ ...s, evidence_ids: s.evidence_ids.filter((id) => known.has(id)) }))
  .filter((s) => s.evidence_ids.length > 0);

// ---------- 台账：跨周跟踪同一线索 ----------
const ledgerPath = resolve(ROOT, "ledger.csv");
const ledgerHead = ["首次出现", "最近出现", "方向", "线索", "公司", "阶段", "相关性", "置信度", "出现周数", "状态", "证据数"];
/** 读 CSV 要认引号：线索标题里常有逗号（"5,000 件级"），简单 split 会把列拆错。 */
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false;
      } else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

let ledger: string[][] = [];
if (await exists(ledgerPath)) {
  ledger = (await readFile(ledgerPath, "utf8"))
    .replace(/^\ufeff/, "")
    .split("\n")
    .slice(1)
    .filter(Boolean)
    .map(parseCsvLine);
}
const norm = (s: string) => s.replace(/[\s，。、；：""''（）()·\-—]/g, "");
for (const s of signals) {
  const key = norm(s.title).slice(0, 12);
  const row = ledger.find((r) => r[0] && (norm(r[3] ?? "").includes(key) || key.includes(norm(r[3] ?? "").slice(0, 12))) && r[2] === s.dimension);
  if (row) {
    // 同一周重复跑不累加，只有跨周再出现才算一次
    const sameWeek = row[1] === week;
    row[1] = week;
    row[5] = s.stage;
    row[7] = s.confidence;
    if (!sameWeek) row[8] = String(Number(row[8] ?? 1) + 1);
    row[9] = Number(row[8]) >= 3 ? "升温" : "持续";
    row[10] = String(s.evidence_ids.length);
  } else {
    ledger.push([week, week, s.dimension, s.title, s.companies.join("、"), s.stage, s.relevance, s.confidence, "1", "新增", String(s.evidence_ids.length)]);
  }
}
// 4 周没再出现的老线索标沉寂
const weekIndex = (w: string) => {
  const [y, n] = w.split("-W").map(Number);
  return y! * 53 + n!;
};
for (const r of ledger) {
  if (!r[1] || r[1] === week) continue;
  if (weekIndex(week) - weekIndex(r[1]) >= 4 && r[9] !== "沉寂" && r[9] !== "已落地") r[9] = "沉寂";
}
await writeFile(
  ledgerPath,
  "\ufeff" + [ledgerHead.join(","), ...ledger.map((r) => r.map((c) => { const v = (c ?? "").replace(/\r?\n/g, " "); return /[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; }).join(","))].join("\n") + "\n",
  "utf8",
);

const out = {
  week,
  generated_at: new Date().toISOString(),
  model: res.model,
  overview: data.overview,
  stats: {
    entries: stats.entries,
    selected: stats.selected,
    sources: stats.sources,
    candidates: candidateIds.length,
    dimensions: stats.dimensions,
  },
  signals,
  quiet_dimensions: data.quiet_dimensions,
};
await writeFile(resolve(dir, "创新线索.json"), JSON.stringify(out, null, 2), "utf8");

// ---------- HTML 周报 ----------
const esc = (s: string) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const stageColor: Record<string, string> = {
  研究: "#6b6b6b", 样件: "#8a6d3b", 中试: "#8a6d3b", 定点: "#0f6e6b", 量产: "#0f6e6b", 降本: "#a8442f", 标准: "#4a4a8a",
};
const relLabel: Record<string, string> = { core: "直接相关", adjacent: "间接相关", none: "与结构无关" };

const signalCards = signals
  .map((s, i) => {
    const ev = s.evidence_ids
      .map((id) => entries.get(id))
      .filter(Boolean)
      .map(
        (e) =>
          `<li><a href="${esc(e!.url)}" target="_blank" rel="noopener">${esc(e!.title)}</a><span class="src">${esc(e!.source_name ?? "")} · ${esc(e!.date.slice(5))}</span></li>`,
      )
      .join("");
    return `<article class="card" id="s${i + 1}">
  <div class="tags">
    <span class="dim">${esc(s.dimension)}</span>
    <span class="stage" style="color:${stageColor[s.stage] ?? "#333"};border-color:${stageColor[s.stage] ?? "#333"}">${esc(s.stage)}</span>
    <span class="rel ${s.relevance}">${relLabel[s.relevance] ?? ""}</span>
    <span class="conf ${s.confidence}">${s.confidence === "high" ? "高置信" : s.confidence === "medium" ? "待验证" : "存疑"}</span>
  </div>
  <h3>${esc(s.title)}</h3>
  <p class="claim">${esc(s.claim)}</p>
  <dl>
    <dt>为什么是现在</dt><dd>${esc(s.why_now)}</dd>
    ${s.architecture ? `<dt>对架构的含义</dt><dd>${esc(s.architecture)}</dd>` : ""}
    <dt>下一步查什么</dt><dd class="check">${esc(s.next_check)}</dd>
  </dl>
  ${s.companies.length ? `<p class="cos">涉及：${s.companies.map(esc).join("、")}</p>` : ""}
  <ul class="ev">${ev}</ul>
</article>`;
  })
  .join("\n");

const mappingRows = signals
  .filter((s) => s.relevance !== "none")
  .map(
    (s) =>
      `<tr><td>${esc(s.dimension)}</td><td><strong>${esc(s.title)}</strong></td><td>${esc(s.architecture)}</td><td>${esc(s.next_check)}</td></tr>`,
  )
  .join("");

const dimRows = stats.dimensions
  .filter((d: any) => d.items > 0)
  .map(
    (d: any) =>
      `<tr><td>${esc(d.name)}</td><td class="n">${d.items}</td><td class="n">${d.sources}</td><td>${
        d.resonance === "high" ? "强" : d.resonance === "medium" ? "中" : "弱"
      }</td><td class="n">${d.delta !== null ? (d.delta > 0 ? "+" : "") + d.delta + "%" : d.is_new ? "新起" : "—"}</td><td class="kw">${esc(d.top_keywords.slice(0, 4).join("、"))}</td></tr>`,
  )
  .join("");

const toc = signals
  .map((s, i) => `<a href="#s${i + 1}" data-id="s${i + 1}"><b>${String(i + 1).padStart(2, "0")}</b>${esc(s.title)}</a>`)
  .join("");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>创新线索周报 ${week} · CarHOT</title>
<style>
:root{--ink:#16181a;--mid:#4b5157;--dim:#8a9096;--line:#e2ddd4;--paper:#fbfaf6;--accent:#0f6e6b;--warm:#a8442f}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:16px/1.75 -apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
a{color:var(--accent);text-decoration:none;border-bottom:1px solid rgba(15,110,107,.25)}
a:hover{border-bottom-color:var(--accent)}
.wrap{max-width:1180px;margin:0 auto;padding:0 32px;display:grid;grid-template-columns:196px 1fr;gap:56px}
header{border-bottom:2px solid var(--ink);padding:56px 0 22px;margin-bottom:40px}
header .kicker{font-size:13px;letter-spacing:.22em;color:var(--dim);text-transform:uppercase}
header h1{font-family:"Songti SC",Georgia,serif;font-size:36px;line-height:1.2;margin:14px 0 10px;font-weight:700}
header .sub{color:var(--mid);font-size:15px}
header .lead{margin-top:22px;font-size:19px;line-height:1.7;max-width:760px}
.meta{margin-top:20px;display:flex;gap:28px;flex-wrap:wrap;font-size:14px;color:var(--mid)}
.meta b{font-size:22px;color:var(--ink);font-weight:600;margin-right:4px}
nav{position:sticky;top:28px;align-self:start;max-height:calc(100vh - 56px);overflow:auto;padding-top:8px;font-size:14px}
nav .nt{font-size:12px;letter-spacing:.18em;color:var(--dim);margin:22px 0 10px}
nav a{display:block;color:var(--mid);border:0;padding:7px 0 7px 10px;border-left:2px solid var(--line);line-height:1.45}
nav a b{color:var(--dim);font-weight:500;margin-right:7px;font-variant-numeric:tabular-nums}
nav a:hover{color:var(--ink);border-left-color:var(--mid)}
nav a.on{color:var(--ink);border-left-color:var(--accent);font-weight:600}
main{padding-bottom:90px;min-width:0}
h2{font-family:"Songti SC",Georgia,serif;font-size:26px;margin:56px 0 8px;padding-bottom:10px;border-bottom:1px solid var(--line)}
h2:first-child{margin-top:0}
h2 .note{font-family:inherit;font-size:14px;color:var(--dim);font-weight:400;margin-left:12px}
table{width:100%;border-collapse:collapse;margin:20px 0 8px;font-size:15px}
th{text-align:left;font-weight:600;color:var(--mid);font-size:13px;letter-spacing:.06em;padding:8px 10px;border-bottom:1px solid var(--ink)}
td{padding:11px 10px;border-bottom:1px solid var(--line);vertical-align:top}
td.n{text-align:right;font-variant-numeric:tabular-nums}
td.kw{color:var(--mid);font-size:14px}
.card{border-top:1px solid var(--line);padding:26px 0 22px}
.card:first-of-type{border-top:0}
.card h3{font-size:21px;margin:10px 0 8px;line-height:1.45;font-weight:600}
.tags{display:flex;gap:8px;flex-wrap:wrap;font-size:12.5px;align-items:center}
.tags span{padding:2px 9px;border-radius:2px;letter-spacing:.02em}
.dim{background:#ecebe5;color:var(--mid)}
.stage{border:1px solid;background:transparent}
.rel{background:#eef2f1;color:var(--accent)}
.rel.none{background:#f2f0ec;color:var(--dim)}
.rel.adjacent{background:#f4f1ea;color:#8a6d3b}
.conf{color:var(--dim)}
.claim{font-size:18px;line-height:1.7;margin:0 0 14px;color:var(--ink)}
dl{margin:0;display:grid;grid-template-columns:96px 1fr;gap:6px 16px;font-size:15px}
dt{color:var(--dim);font-size:14px;padding-top:2px}
dd{margin:0;color:var(--mid)}
dd.check{color:var(--ink)}
.cos{margin:14px 0 6px;font-size:14px;color:var(--mid)}
.ev{margin:8px 0 0;padding:0;list-style:none;font-size:14px}
.ev li{padding:5px 0 5px 14px;position:relative;border-bottom:1px dotted var(--line)}
.ev li:before{content:"";position:absolute;left:2px;top:14px;width:4px;height:4px;background:var(--dim);border-radius:50%}
.ev .src{color:var(--dim);margin-left:8px;white-space:nowrap}
.quiet{color:var(--mid);font-size:15px}
.brief-link{margin:34px 0 0;font-size:14px;padding:14px 18px;background:#fff;border:1px solid var(--line)}
.brief-link a{color:var(--accent);font-weight:600;text-decoration:none;margin-right:10px}
.brief-link a:hover{text-decoration:underline}
.brief-link span{color:var(--dim);font-size:13px}
.quiet span{display:inline-block;margin:0 14px 8px 0;padding:3px 10px;background:#f1efe9;color:var(--dim);border-radius:2px}
footer{margin-top:64px;padding-top:18px;border-top:1px solid var(--line);font-size:13.5px;color:var(--dim);line-height:1.8}
@media(max-width:920px){.wrap{grid-template-columns:1fr;gap:0;padding:0 20px}nav{position:static;max-height:none;border-bottom:1px solid var(--line);padding-bottom:18px;margin-bottom:8px}header h1{font-size:32px}dl{grid-template-columns:1fr}dt{padding-top:8px}}
</style>
</head>
<body>
<div class="wrap">
<nav>
  <div class="nt">目录</div>
  ${toc}
  <div class="nt">参考</div>
  <a href="#strength"><b>·</b>信号强度</a>
  <a href="#mapping"><b>·</b>架构含义</a>
  <a href="#quiet"><b>·</b>安静的方向</a>
</nav>
<main>
<header>
  <div class="kicker">CarHOT · 创新线索周报 · ${week}</div>
  <h1>${esc(data.overview)}</h1>
  <div class="sub">${stats.week_start} — ${stats.week_end}</div>
  <div class="meta">
    <div><b>${signals.length}</b>条线索</div>
    <div><b>${stats.entries}</b>条入库</div>
    <div><b>${stats.sources}</b>个信源</div>
    <div><b>${stats.selected}</b>条精选</div>
  </div>
</header>

<h2>创新线索<span class="note">按置信度排序，每条都对应原文</span></h2>
${signalCards || '<p class="quiet">本周没有达到门槛的创新信号。</p>'}

<h2 id="strength">信号强度<span class="note">独立源数≥3 才算趋势${stats.comparable ? "" : "；上周归档不全，环比暂不显示"}</span></h2>
<table>
<thead><tr><th>技术方向</th><th class="n">条目</th><th class="n">独立源</th><th>共振</th><th class="n">环比</th><th>高频词</th></tr></thead>
<tbody>${dimRows}</tbody>
</table>

<h2 id="mapping">架构含义<span class="note">只看对下车体结构、布置、热管理的实际影响</span></h2>
${
  mappingRows
    ? `<table>
<thead><tr><th style="width:16%">方向</th><th style="width:22%">线索</th><th style="width:34%">对结构的影响</th><th>下一步</th></tr></thead>
<tbody>${mappingRows}</tbody>
</table>`
    : '<p class="quiet">本周线索与结构设计无直接关联。</p>'
}

<h2 id="quiet">安静的方向<span class="note">本周没有信号，不代表不重要</span></h2>
<p class="quiet">${(data.quiet_dimensions ?? []).map((d: string) => `<span>${esc(d)}</span>`).join("") || "—"}</p>

<p class="brief-link">配套：<a href="专利检索词包-${week}.html">专利检索词包 →</a><span>每条线索的三套检索式，可直接粘进国知局系统</span></p>

<footer>
  数据来自 ${stats.sources} 个公开信源，本周入库 ${stats.entries} 条，方向粗筛后取 ${candidateIds.length} 条候选交模型提炼。<br>
  线索由 ${esc(res.model)} 归纳，证据链接指向原文；判断需回原文核对，本站只做筛选不做背书。<br>
  归档：CarHOT归档/weekly/${week}/ · 生成于 ${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}
</footer>
</main>
</div>
<script>
const links=[...document.querySelectorAll('nav a[data-id]')];
const targets=links.map(a=>document.getElementById(a.dataset.id)).filter(Boolean);
const io=new IntersectionObserver(es=>{for(const e of es){if(e.isIntersecting){links.forEach(a=>a.classList.toggle('on',a.dataset.id===e.target.id));}}},{rootMargin:'-20% 0px -70% 0px'});
targets.forEach(t=>io.observe(t));
</script>
</body>
</html>`;

await writeFile(resolve(dir, `创新线索周报-${week}.html`), html, "utf8");

// 周报出完顺手把线索翻成专利检索词包：单独跑容易忘，挂在这里一条命令全出
const patentCode = await run("scripts/patent-queries.ts", [week]);
console.log(
  JSON.stringify({
    week,
    signals: signals.length,
    mapped: signals.filter((s) => s.relevance !== "none").length,
    patent_pack: patentCode === 0 ? "ok" : `failed(${patentCode})`,
    file: resolve(dir, `创新线索周报-${week}.html`),
  }),
);
await closeDb();
