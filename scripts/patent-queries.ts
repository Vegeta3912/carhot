// 专利检索词包：把周报的创新线索转成可以直接粘进检索系统的表达式。
//
//   node --env-file=.env scripts/patent-queries.ts              # 上一周
//   node --env-file=.env scripts/patent-queries.ts 2026-W44    # 指定周
//
// 输入 weekly/<周>/创新线索.json，输出同目录下：
//   专利检索词包.json / 专利检索词包.csv / 专利检索词包-<周>.html
//
// 分工：技术词与申请人由模型给（它读得懂线索语境），IPC 分类号以本地基线表为准
// （模型给的只作补充、标「待核」），表达式由本地拼装，保证格式稳定可复制。
import { readFile, writeFile, access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { chatJson } from "@aihot/backend/providers/llm";
import { modelSources } from "@aihot/backend/editorial/models";
import { closeDb } from "@aihot/backend/db";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const ROOT = process.env.CARHOT_ARCHIVE_ROOT ? resolve(process.env.CARHOT_ARCHIVE_ROOT) : resolve(REPO, "..", "CarHOT归档");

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
const insightsPath = resolve(dir, "创新线索.json");
if (!(await exists(insightsPath))) {
  console.log(JSON.stringify({ week, skipped: "还没有创新线索，先跑 weekly-insights.ts" }));
  process.exit(0);
}
const insights = JSON.parse(await readFile(insightsPath, "utf8"));
const signals: any[] = insights.signals ?? [];
if (signals.length === 0) {
  console.log(JSON.stringify({ week, skipped: "本周没有线索，不用出词包" }));
  process.exit(0);
}

// ---------- IPC 基线：按技术方向给主分类，人工核对过的小类 ----------
// 说明：分类号会随 IPC 版本微调，这里只给到能覆盖该技术的最小集合，检索时按结果再扩。
const IPC_BASE: Record<string, string[]> = {
  电芯与材料: ["H01M10/0525", "H01M10/0562", "H01M4/62", "H01M4/38", "H01M50/40", "C01B32/205"],
  电池包与热管理: ["H01M10/613", "H01M10/625", "H01M10/6556", "H01M50/204", "H01M50/24", "B60K1/04", "B60L58/26"],
  电驱与电力电子: ["H02K3/24", "H02K9/19", "H02M7/48", "H01L29/16", "B60L15/20", "B60K17/12"],
  补能与电网: ["B60L53/00", "B60L53/30", "B60L55/00", "B60S5/06", "H02J7/00", "H02J3/32"],
  智能驾驶: ["B60W60/00", "B60W50/00", "G06V20/58", "G01S17/931", "G05D1/00", "B60R11/04"],
  座舱与芯片: ["B60R16/023", "B60K35/00", "G06F3/048", "H04L12/40", "G06N3/00"],
  底盘与悬架: ["B62D5/04", "B62D7/15", "B60G17/015", "B60G3/20", "B60T13/74", "B62D21/00"],
  车身与轻量化: ["B62D25/00", "B62D29/00", "B60R19/02", "B22D17/00", "C22C21/00"],
  制造与产能: ["B23P19/00", "B22D17/00", "G05B19/418", "B23K26/00"],
  商业模式: ["G06Q30/06", "G06Q50/06", "B60L53/60"],
};
const IPC_FALLBACK = ["B60L50/00", "B60K1/00", "H01M10/00"];
const ipcOf = (dim: string) => IPC_BASE[dim] ?? IPC_FALLBACK;

// ---------- 让模型把新闻词翻成专利术语 ----------
const Schema = z.object({
  items: z
    .array(
      z.object({
        index: z.number().catch(0),
        search_intent: z.string().catch(""),
        core: z.array(z.string()).catch([]),
        ext: z.array(z.string()).catch([]),
        exclude: z.array(z.string()).catch([]),
        en: z.array(z.string()).catch([]),
        applicants: z.array(z.string()).catch([]),
        ipc: z.array(z.string()).catch([]),
        pitfall: z.string().catch(""),
      }),
    )
    .catch([]),
});

const system = `你是整车厂的专利工程师，任务是把一条技术情报线索翻译成可执行的专利检索方案。

读者拿这些词包去国知局（CNIPA）或 incoPat 检索，用途有两个：一是看清这条技术路线谁在布局，二是筛查自家车型有没有侵权风险、有没有可规避设计。

写词表的规则：
1. 用专利文本里的写法，不用新闻写法。「固态电池」要拆成「固态电解质」「全固态」「硫化物电解质」「氧化物电解质」「锂金属负极」这类能在权利要求里出现的词。
   核心位只放有技术特异性的词：「横梁」「支架」「可拆卸」「模块化」「冷却板」这类同类专利普遍都会出现的词放扩展位——主词决定这批结果有没有区分度。
2. 核心词 3-6 个：不用就检索不到这条技术的词。扩展词 4-8 个：同义、下位、行业简称、英文缩写，用来扩面。排除词 0-3 个：会把结果带偏的歧义词（如「电池」单用会命中手机电池、「换电」会命中电动自行车换电柜）。
3. 英文词 2-6 个，用于查同族和海外布局，用行业通行表述（solid electrolyte、gigacasting、cell-to-pack）。
4. 申请人给 5-8 家：该方向上真实有专利布局的整车厂与零部件企业，中外都要，按这个方向的实际格局给，不要只抄线索里提到的公司。只做新能源汽车，不要填两轮车（雅迪、小牛、九号等）、家电、消费电子厂商。
5. IPC 给 1-3 个与这条线索的技术点直接对应的分类号，格式如 H01M10/0562。宁少勿凑——给错分类号会把检索带进不相干的领域。要区分近邻分类，例如后轮转向属 B62D7/15 而非 B62D5/09，车载充电机与双向充电属 B60L53/20 而非 B60L53/12（无线充电），电池包在车上的安装属 B60K1/04 而非 H01M50/204。
6. search_intent 一句话说清这批专利要回答什么（不超过 30 字）。pitfall 一句话提醒这条线索检索时最容易漏的地方（不超过 40 字）。

全部用中文（英文词除外），不加解释性前缀。`;

const list = signals
  .map(
    (s: any, i: number) => `[${i + 1}] 方向：${s.dimension}｜阶段：${s.stage}
线索：${s.title}
内容：${s.claim}
涉及公司：${(s.companies ?? []).join("、") || "无"}
下一步要查：${s.next_check}`,
  )
  .join("\n\n");

const user = `下面是本周 ${signals.length} 条创新线索，逐条给检索词包。

${list}

只输出一个 JSON 对象，字段名照抄：

{
  "items": [
    {
      "index": 1,
      "search_intent": "这批专利要回答什么，30 字内",
      "core": ["核心词，3-6 个"],
      "ext": ["扩展词，4-8 个"],
      "exclude": ["排除词，0-3 个"],
      "en": ["英文词，2-6 个"],
      "applicants": ["申请人，5-8 家，中外都要"],
      "ipc": ["H01M10/0562"],
      "pitfall": "检索时最容易漏的地方，40 字内"
    }
  ]
}

items 必须正好 ${signals.length} 条，index 与上面编号一一对应。`;

const picked = (await modelSources()).report;
const res = await chatJson({
  model: picked.model,
  purpose: "patent_queries",
  subject: `carhot-patent:${week}`,
  promptVersion: "carhot-patent-v1",
  system,
  user,
  schema: Schema,
  temperature: 0.2,
  maxTokens: 6000,
  timeoutMs: 240_000,
});

const byIndex = new Map<number, any>();
for (const it of res.data.items) byIndex.set(it.index, it);

// ---------- 拼表达式 ----------
const dates = weekDates(week);
const end = dates[6]!;
const plusYears = (day: string, n: number) => `${Number(day.slice(0, 4)) + n}${day.slice(5, 7)}${day.slice(8, 10)}`;
const d = (day: string) => day.replace(/-/g, "");
const AD_FROM = d(plusYears(end, -3));
const PD_FROM = d(plusYears(end, -5));
const AD_TO = d(end);

const q = (ws: string[]) => ws.map((w) => `"${w}"`).join(" OR ");
const field = (f: string, ws: string[]) => (ws.length ? `${f}=(${q(ws)})` : "");

// 泛词：单独作为检索主词几乎没有区分度（「电池包」在国知局能命中几十万件），
// 从主词位降到扩展位，只参与摘要检索。按整词精确匹配，「高倍率充电」不会被当成「充电」降级。
const GENERIC = new Set([
  "电池", "电池包", "电池系统", "电芯", "模组", "热管理", "快充", "超充", "充电", "充电系统",
  "结构", "系统", "装置", "方法", "模块化", "集成", "平台", "整车平台", "新能源", "新能源汽车", "电动车", "汽车",
  "车身", "底盘", "悬架", "转向", "制动", "轻量化", "压铸", "电驱", "电机", "控制器",
  "横梁", "纵梁", "支架", "托盘", "护板", "壳体", "框架", "连接件", "安装结构", "布置",
]);

// 口径只到新能源汽车：两轮车、家电、消费电子类申请人不进词包，
// 否则模型顺着「电驱」「电池」往上联想，会把两轮车厂写进竞品检索式。
const OFF_SCOPE = ["纳恩博", "九号", "小牛", "雅迪", "爱玛", "台铃", "绿源", "新日", "春风", "宗申", "隆鑫", "钱江", "五羊", "光阳", "速珂", "格力", "美的", "海尔", "戴森", "追觅"];

function prepare(raw: any) {
  const coreRaw: string[] = (raw?.core ?? []).filter(Boolean);
  const demoted = coreRaw.filter((w) => GENERIC.has(w.trim()));
  const kept = coreRaw.filter((w) => !GENERIC.has(w.trim()));
  // 全被降级时（整条线索就围着「电池包」转）保留前两个，否则检索式没有主词可用
  const core = (kept.length ? kept : coreRaw.slice(0, 2)).slice(0, 5);
  const ext = [...(raw?.ext ?? []), ...demoted.filter((w) => !core.includes(w))].slice(0, 5);
  const applicants = (raw?.applicants ?? []).filter((a: string) => a && !OFF_SCOPE.some((k) => a.includes(k)));
  return { ...raw, core, ext, applicants, demoted: demoted.filter((w) => !core.includes(w)) };
}

function buildExpr(it: any, ipcs: string[], kind: "cn-wide" | "cn-player" | "en") {
  const core = (it?.core ?? []).slice(0, 5);
  const all = [...core, ...(it?.ext ?? []).slice(0, 5)];
  const ex = (it?.exclude ?? []).slice(0, 3);
  const players = (it?.applicants ?? []).slice(0, 8);
  const notPart = ex.length ? ` NOT ${field("AB", ex)}` : "";

  if (kind === "en") {
    const en = (it?.en ?? []).slice(0, 6);
    if (!en.length) return "";
    return `(${field("TI", en)} OR ${field("AB", en)}) AND IPC=(${ipcs.join(" OR ")})`;
  }
  if (kind === "cn-player") {
    if (!players.length) return "";
    return `(${field("TI", core)} OR ${field("AB", all)}) AND (${players.map((p: string) => `PA=("${p}")`).join(" OR ")}) AND PD=[${PD_FROM} TO ${AD_TO}]${notPart}`;
  }
  // 名称与权利要求只放主词，扩展词留在摘要里：同一串词写三遍，表达式会长到没法读
  return `(${field("TI", core)} OR ${field("AB", all)} OR ${field("CLM", core)}) AND IPC=(${ipcs.join(" OR ")}) AND AD=[${AD_FROM} TO ${AD_TO}]${notPart}`;
}

const items = signals.map((s: any, i: number) => {
  const it = prepare(byIndex.get(i + 1) ?? {});
  const base = ipcOf(s.dimension);
  const extra = (it.ipc ?? []).filter((x: string) => /^[A-H]\d{2}[A-Z]\s?\d+\/\d+$/.test(x.replace(/\s/g, "")) && !base.includes(x));
  // 分类号以模型针对线索的判断为准：本地基线是按技术方向给的，方向粒度粗，
  // 碰到交叉线索（双向充电落在电驱维度、E/E 架构落在智驾维度）会带偏。
  // 模型一个都没给时，才退回基线。
  const ipcs = extra.length ? extra.slice(0, 3) : base.slice(0, 3);
  return {
    no: i + 1,
    dimension: s.dimension,
    stage: s.stage,
    confidence: s.confidence,
    relevance: s.relevance,
    title: s.title,
    companies: s.companies ?? [],
    search_intent: it.search_intent || s.next_check || "",
    pitfall: it.pitfall ?? "",
    terms: {
      core: it.core ?? [],
      ext: it.ext ?? [],
      demoted: it.demoted ?? [],
      exclude: it.exclude ?? [],
      en: it.en ?? [],
    },
    applicants: it.applicants ?? [],
    ipc_base: base,
    ipc_extra: extra,
    ipc_used: ipcs,
    ipc_source: extra.length ? "model" : "base",
    expr: {
      wide: buildExpr(it, ipcs, "cn-wide"),
      player: buildExpr(it, ipcs, "cn-player"),
      en: buildExpr(it, ipcs, "en"),
    },
  };
});

const out = {
  week,
  generated_at: new Date().toISOString(),
  model: res.model,
  window: { ad_from: AD_FROM, ad_to: AD_TO, pd_from: PD_FROM },
  items,
};
await writeFile(resolve(dir, "专利检索词包.json"), JSON.stringify(out, null, 2), "utf8");

// ---------- CSV：一行一条线索，方便贴进自己的比对表 ----------
const csvHead = ["编号", "方向", "线索", "阶段", "检索目的", "核心词", "扩展词", "降级泛词", "排除词", "英文词", "IPC", "申请人", "全景检索式", "竞品检索式", "英文检索式", "易漏点"];
const cell = (v: string) => {
  const s = String(v ?? "").replace(/\r?\n/g, " ");
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = [
  csvHead.join(","),
  ...items.map((x) =>
    [
      x.no,
      x.dimension,
      x.title,
      x.stage,
      x.search_intent,
      x.terms.core.join(" / "),
      x.terms.ext.join(" / "),
      (x.terms.demoted ?? []).join(" / "),
      x.terms.exclude.join(" / "),
      x.terms.en.join(" / "),
      [...x.ipc_base, ...x.ipc_extra].join(" "),
      x.applicants.join("、"),
      x.expr.wide,
      x.expr.player,
      x.expr.en,
      x.pitfall,
    ]
      .map(cell)
      .join(","),
  ),
].join("\n");
await writeFile(resolve(dir, "专利检索词包.csv"), "\ufeff" + csv + "\n", "utf8");

// ---------- HTML：单文件，离线可开，表达式一键复制 ----------
const esc = (s: string) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const stageColor: Record<string, string> = {
  研究: "#6b6b6b", 样件: "#8a6d3b", 中试: "#8a6d3b", 定点: "#0f6e6b", 量产: "#0f6e6b", 降本: "#a8442f", 标准: "#4a4a8a",
};

const exprBlock = (label: string, hint: string, text: string) =>
  text
    ? `<div class="expr">
  <div class="expr-head"><b>${esc(label)}</b><span>${esc(hint)}</span><button class="copy" data-copy="${esc(text)}">复制</button></div>
  <pre>${esc(text)}</pre>
</div>`
    : "";

const cards = items
  .map((x) => {
    const chips = (arr: string[], cls: string) => arr.map((w) => `<span class="chip ${cls}">${esc(w)}</span>`).join("");
    const stdHint =
      x.stage === "标准"
        ? `<p class="std">这是标准阶段的线索。标准必要专利不只在专利库里查：① 先看标准组织的知识产权声明库（ETSI IPR、ISO/ITU 披露库、国标委标准必要专利信息披露）；② 再用标准号或标准里的关键技术特征词在专利库检索，比对权利要求是否覆盖标准实施特征。</p>`
        : "";
    return `<article class="card" id="q${x.no}">
  <div class="tags">
    <span class="no">${pad(x.no)}</span>
    <span class="dim">${esc(x.dimension)}</span>
    <span class="stage" style="color:${stageColor[x.stage] ?? "#333"};border-color:${stageColor[x.stage] ?? "#333"}">${esc(x.stage)}</span>
    <span class="conf">${x.confidence === "high" ? "高置信" : x.confidence === "medium" ? "待验证" : "存疑"}</span>
  </div>
  <h3>${esc(x.title)}</h3>
  <p class="intent">${esc(x.search_intent)}</p>
  ${stdHint}
  <div class="terms">
    <div class="row"><span class="lb">核心词</span>${chips(x.terms.core, "core")}</div>
    ${x.terms.ext.length ? `<div class="row"><span class="lb">扩展词</span>${chips(x.terms.ext, "ext")}</div>` : ""}
    ${(x.terms.demoted ?? []).length ? `<div class="row"><span class="lb">已降级</span>${chips(x.terms.demoted ?? [], "generic")}<span class="hint">泛词单独检索命中量太大，只放在摘要位</span></div>` : ""}
    ${x.terms.exclude.length ? `<div class="row"><span class="lb">排除词</span>${chips(x.terms.exclude, "ex")}</div>` : ""}
    ${x.terms.en.length ? `<div class="row"><span class="lb">英文</span>${chips(x.terms.en, "en")}</div>` : ""}
    <div class="row"><span class="lb">IPC</span>${x.ipc_used.map((i) => `<span class="chip ipc" title="待核">${esc(i)}</span>`).join("")}<span class="hint">${x.ipc_source === "model" ? "检索式里已用，建议核对后再粘" : "模型未给，用本地基线"}</span></div>
    <div class="row"><span class="lb">方向基线</span>${x.ipc_base.map((i) => `<span class="chip ipc2">${esc(i)}</span>`).join("")}</div>
    ${x.applicants.length ? `<div class="row"><span class="lb">申请人</span>${chips(x.applicants, "pa")}</div>` : ""}
  </div>
  ${exprBlock("A 全景", "不限申请人，看这条路线谁在布局（近 3 年申请）", x.expr.wide)}
  ${exprBlock("B 竞品", "只看这几家，用于侵权风险与 FTO（近 5 年公开）", x.expr.player)}
  ${exprBlock("C 英文", "查同族与海外布局，粘到 Espacenet 或 Google Patents", x.expr.en)}
  ${x.pitfall ? `<p class="pitfall">易漏：${esc(x.pitfall)}</p>` : ""}
</article>`;
  })
  .join("\n");

const toc = items
  .map((x) => `<a href="#q${x.no}"><b>${pad(x.no)}</b>${esc(x.title)}</a>`)
  .join("");

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>专利检索词包 ${week} · CarHOT</title>
<style>
:root{--ink:#16181a;--mid:#4b5157;--dim:#8a9096;--line:#e2ddd4;--paper:#fbfaf6;--accent:#0f6e6b;--warm:#a8442f}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.75 -apple-system,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:1180px;margin:0 auto;padding:0 32px 80px;display:grid;grid-template-columns:1fr 236px;gap:48px}
main{min-width:0}
header{grid-column:1/-1;border-bottom:2px solid var(--ink);padding:52px 0 22px;margin-bottom:26px}
header .kicker{font-size:12px;letter-spacing:.24em;color:var(--dim);text-transform:uppercase}
header h1{font-family:"Songti SC",Georgia,serif;font-size:36px;line-height:1.25;margin:10px 0 14px;font-weight:600}
header .sub{color:var(--mid);font-size:15px;max-width:760px}
header .meta{margin-top:18px;display:flex;flex-wrap:wrap;gap:26px;font-size:13px;color:var(--dim)}
header .meta b{color:var(--ink);font-weight:600}
nav{position:sticky;top:24px;align-self:start;font-size:13px;max-height:calc(100vh - 48px);overflow:auto;padding-top:4px}
nav .t{font-size:11px;letter-spacing:.2em;color:var(--dim);margin-bottom:10px}
nav a{display:block;padding:7px 0 7px 10px;border-left:2px solid var(--line);color:var(--mid);text-decoration:none;line-height:1.5}
nav a b{font-weight:600;color:var(--dim);margin-right:6px;font-variant-numeric:tabular-nums}
nav a:hover{color:var(--ink);border-left-color:var(--ink)}
nav a.on{color:var(--ink);border-left-color:var(--accent);font-weight:600}
h2{font-family:"Songti SC",Georgia,serif;font-size:22px;margin:48px 0 16px;padding-bottom:8px;border-bottom:1px solid var(--line);font-weight:600}
h2 .note{font-family:-apple-system,"PingFang SC",sans-serif;font-size:12px;color:var(--dim);font-weight:400;margin-left:10px}
.howto{background:#fff;border:1px solid var(--line);padding:20px 22px;font-size:13.5px;color:var(--mid)}
.howto ol{margin:8px 0 0;padding-left:20px}
.howto li{margin:4px 0}
.howto table{border-collapse:collapse;margin-top:12px;font-size:12.5px}
.howto td{border-top:1px solid var(--line);padding:4px 14px 4px 0}
.howto code{background:#f2efe8;padding:1px 5px;font-size:12.5px}
.card{background:#fff;border:1px solid var(--line);padding:24px 26px 22px;margin:22px 0;scroll-margin-top:20px}
.card .tags{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:12px;margin-bottom:10px}
.card .no{font-family:"Songti SC",serif;font-size:19px;color:var(--accent);font-weight:600;letter-spacing:.04em}
.dim{background:#f1eee6;padding:2px 9px;color:var(--mid)}
.stage{border:1px solid;padding:2px 9px;font-size:11.5px}
.conf{color:var(--dim);font-size:11.5px}
.card h3{font-size:19px;margin:6px 0 8px;font-weight:600;line-height:1.45}
.intent{color:var(--mid);font-size:14px;margin:0 0 14px;padding-left:11px;border-left:3px solid var(--accent)}
.std{background:#f4f2fb;border-left:3px solid #4a4a8a;padding:10px 14px;font-size:13px;color:#3d3d5c;margin:0 0 14px}
.terms{font-size:13px;margin-bottom:6px}
.terms .row{display:flex;gap:8px;align-items:flex-start;margin:5px 0;flex-wrap:wrap}
.terms .lb{flex:0 0 52px;color:var(--dim);font-size:12px;padding-top:2px}
.chip{background:#f6f4ee;border:1px solid #e8e3d8;padding:1px 8px;font-size:12.5px;color:#333}
.chip.core{background:#e8f2f1;border-color:#c8dedb;color:#0d5f5c;font-weight:600}
.chip.ext{border-style:dashed;color:var(--mid)}
.chip.ex{background:#fbeeea;border-color:#f0d4cb;color:#8c3a26}
.chip.en{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;color:#3a4a5c}
.chip.ipc2{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px;background:#f7f7f5;border-color:#e6e6e2;color:#a3a39d}
.chip.generic{background:#f1f1ef;border-color:#e4e4e0;color:#9b9b96;text-decoration:line-through}
.terms .hint{font-size:11.5px;color:#b0b0aa;padding-top:3px}
.chip.ipc{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;background:#f0eef7;border-color:#ddd8ee;color:#3d3a5c}
.chip.pa{background:#fbf7ec;border-color:#eee3c9;color:#6b5220}
.expr{margin:14px 0}
.expr-head{display:flex;align-items:center;gap:10px;font-size:12.5px;color:var(--mid);margin-bottom:5px}
.expr-head b{color:var(--ink);font-size:13px}
.expr-head span{color:var(--dim);font-size:12px}
.expr-head .copy{margin-left:auto;border:1px solid var(--line);background:#fbfaf6;color:var(--mid);font-size:11.5px;padding:2px 10px;cursor:pointer;font-family:inherit}
.expr-head .copy:hover{border-color:var(--ink);color:var(--ink)}
pre{margin:0;background:#f7f5ef;border:1px solid var(--line);border-left:3px solid var(--accent);padding:12px 14px;font:12.5px/1.85 ui-monospace,SFMono-Regular,Menlo,monospace;color:#242628;white-space:pre-wrap;word-break:break-all}
.pitfall{font-size:12.5px;color:var(--warm);margin:12px 0 0;background:#fdf6f3;padding:8px 12px;border-left:2px solid var(--warm)}
footer{grid-column:1/-1;margin-top:56px;padding-top:20px;border-top:1px solid var(--line);font-size:12.5px;color:var(--dim);line-height:1.9}
@media (max-width:900px){.wrap{grid-template-columns:1fr;padding:0 18px 48px;gap:0}nav{display:none}header h1{font-size:27px}.card{padding:18px}pre{font-size:11.5px}}
</style>
</head>
<body>
<div class="wrap">
<header>
  <div class="kicker">CarHOT · 专利检索词包</div>
  <h1>${week} 创新线索对应的专利检索式</h1>
  <p class="sub">每条线索给出三套表达式：全景、竞品、英文。复制后直接粘进检索系统，也可作为 SVP 筛查的检索底稿。</p>
  <div class="meta">
    <span>线索 <b>${items.length}</b> 条</span>
    <span>全景式窗口 <b>${AD_FROM} – ${AD_TO}</b></span>
    <span>竞品式窗口 <b>${PD_FROM} – ${AD_TO}</b></span>
    <span>生成于 <b>${new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false })}</b></span>
  </div>
</header>

<main>
<h2>怎么用<span class="note">国知局专利检索及分析系统 → 高级检索</span></h2>
<div class="howto">
  <ol>
    <li>先跑 A 全景，看结果量和申请人分布，判断这条路线是热的还是冷的。</li>
    <li>再跑 B 竞品，把申请人换成你关心的对手；命中多、权利要求宽，就要做 FTO。</li>
    <li>C 用来查同族与海外布局，粘到 Espacenet / Google Patents，不加日期，先看最早优先权。</li>
    <li>词太多或太少就删减扩展词再跑一遍，别一次把排他条件堆满。</li>
    <li>结果异常少时，先删掉式子末尾的 <code>NOT</code> 段——排除词容易误杀；确认是分类号卡太窄，再减 IPC。</li>
  </ol>
  <table>
    <tr><td><code>TI</code> 名称</td><td><code>AB</code> 摘要</td><td><code>CLM</code> 权利要求</td><td><code>DES</code> 说明书</td></tr>
    <tr><td><code>PA</code> 申请人</td><td><code>IN</code> 发明人</td><td><code>IPC</code> 分类号</td><td><code>AD</code> 申请日</td></tr>
    <tr><td><code>PD</code> 公开日</td><td><code>NOT</code> 排除</td><td><code>[ ]</code> 范围</td><td><code>" "</code> 词组精确</td></tr>
  </table>
  <p style="margin:10px 0 0;color:#8a9096;font-size:12.5px">分类号是缩窄项，不是必填项：不确定就从表达式里删掉整个 <code>IPC=(...)</code> 段，先用关键词跑，再拿结果里的高频分类号反查。不同系统字段名有差异（incoPat、智慧芽等），若某个字段不识别，按上面的对照换成对应写法即可。分类号由模型按线索判断，下方「方向基线」只作备查，粘之前建议先在系统里点一下分类号看释义。</p>
</div>

<h2>词包<span class="note">按周报线索顺序</span></h2>
${cards}
</main>

<nav>
  <div class="t">本页线索</div>
  ${toc}
  <div class="t" style="margin-top:22px">相关文件</div>
  <a href="创新线索周报-${week}.html">周报正文</a>
  <a href="signals.csv">信号强度表</a>
</nav>

<footer>
  词表中的技术词与申请人由 ${esc(res.model)} 依线索语境生成，IPC 基线由本地分类表给出，表达式由脚本拼装。<br>
  检索前请核对分类号版本与申请人全称（如「宁德时代」对应「宁德时代新能源科技股份有限公司」）。<br>
  当前第 ${items.length} 条线索，文件位置：CarHOT归档/weekly/${week}/
</footer>
</div>
<script>
function copyText(t){
  if(navigator.clipboard && window.isSecureContext){navigator.clipboard.writeText(t);return true}
  const ta=document.createElement('textarea');ta.value=t;ta.style.position='fixed';ta.style.opacity='0';
  document.body.appendChild(ta);ta.select();try{document.execCommand('copy')}catch(e){}document.body.removeChild(ta);return true
}
document.addEventListener('click',e=>{
  const b=e.target.closest('.copy');if(!b)return;
  copyText(b.dataset.copy);const o=b.textContent;b.textContent='已复制';setTimeout(()=>b.textContent=o,1200);
});
const nav=[...document.querySelectorAll('nav a[href^="#"]')];
const io=new IntersectionObserver(es=>{for(const e of es){if(e.isIntersecting){nav.forEach(a=>a.classList.toggle('on',a.getAttribute('href')==='#'+e.target.id));}}},{rootMargin:'-12% 0px -75% 0px'});
nav.forEach(a=>{const t=document.getElementById(a.getAttribute('href').slice(1));if(t)io.observe(t)});
</script>
</body>
</html>`;

await writeFile(resolve(dir, `专利检索词包-${week}.html`), html, "utf8");
console.log(
  JSON.stringify({
    week,
    queries: items.length,
    with_wide: items.filter((x) => x.expr.wide).length,
    with_player: items.filter((x) => x.expr.player).length,
    file: resolve(dir, `专利检索词包-${week}.html`),
  }),
);
await closeDb();
