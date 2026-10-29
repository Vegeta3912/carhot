// 把一天的采集与分析结果导出成可长期保存的本地文件（不写库、不改站，只读）。
//
//   node --env-file=.env scripts/archive-daily.ts                    # 归档今天（北京时间）
//   node --env-file=.env scripts/archive-daily.ts 2026-10-29         # 归档指定日期
//   node --env-file=.env scripts/archive-daily.ts 2026-10-20 2026-10-29   # 补一段
//
// 输出目录默认 ../CarHOT归档，可用环境变量 CARHOT_ARCHIVE_ROOT 覆盖。
// 同一天重复跑是安全的：整目录重写，不改动其它日期的内容。
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, writeFile, access } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { closeDb, sql } from "@aihot/backend/db";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const ROOT = process.env.CARHOT_ARCHIVE_ROOT
  ? resolve(process.env.CARHOT_ARCHIVE_ROOT)
  : resolve(REPO, "..", "CarHOT归档");
const SITE_BASE = process.env.SNAPSHOT_BASE ?? "http://127.0.0.1:3000";
const TZ = "Asia/Shanghai";

interface Row {
  id: string;
  title: string;
  original_title: string | null;
  summary: string | null;
  reason: string | null;
  category: string | null;
  tags: string[];
  score: number | null;
  selected: boolean;
  first_party: boolean;
  source_id: string;
  source_name: string | null;
  tier: string | null;
  url: string;
  published_at: Date | null;
  discovered_at: Date;
  timeline_at: Date;
  backfill: boolean;
  story_id: number | null;
  body_text: string | null;
  body_status: string;
}

/** 北京时间某一天的 [00:00, 次日 00:00)。 */
function dayBounds(day: string): { start: string; end: string } {
  const start = new Date(`${day}T00:00:00+08:00`);
  const end = new Date(start.getTime() + 24 * 3600_000);
  return { start: start.toISOString(), end: end.toISOString() };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** 北京时间下的年月日与 ISO 周。 */
function dayParts(day: string): { year: string; month: string; isoWeek: string } {
  const d = new Date(`${day}T12:00:00+08:00`);
  const year = day.slice(0, 4);
  const month = day.slice(5, 7);
  // ISO 8601 周：周四所在的周即为该周所属年
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year, month, isoWeek: `${t.getUTCFullYear()}-W${pad(week)}` };
}

const exists = (p: string) => access(p).then(() => true, () => false);

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v).replace(/\r?\n/g, " ").trim();
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const csvLine = (cells: unknown[]) => cells.map(csvCell).join(",");

const hhmm = (d: Date | null) =>
  d ? new Date(d).toLocaleString("zh-CN", { timeZone: TZ, hour12: false }) : "—";

interface ReportRow {
  kind: string;
  key: string;
  content: Record<string, any>;
  generated_at: Date;
  model: string | null;
}

/** 库里当天的日报（如果已经出刊）。 */
async function dailyReport(day: string): Promise<ReportRow | null> {
  const rows = await sql<ReportRow[]>`
    SELECT kind, key, content, generated_at, model FROM reports
    WHERE kind = 'daily' AND key = ${day} LIMIT 1`;
  return rows[0] ?? null;
}

/** 把站点页存成单文件 HTML；页面不存在（还没出刊）就返回 null。 */
function snapshot(route: string, out: string): Promise<boolean> {
  return new Promise((done) => {
    const child = spawn(
      process.execPath,
      ["--env-file=.env", resolve(REPO, "scripts/snapshot-page.ts"), route, out],
      { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] },
    );
    let err = "";
    child.stderr.on("data", (b) => (err += String(b)));
    child.on("close", (code) => {
      if (code !== 0 && !err.includes("HTTP 404")) {
        console.error(`[snapshot] ${route} 失败: ${err.trim().split("\n").slice(-2).join(" ")}`);
      }
      done(code === 0);
    });
  });
}

async function archiveDay(day: string) {
  const { start, end } = dayBounds(day);
  const { year, month, isoWeek } = dayParts(day);
  const dir = resolve(ROOT, "daily", year, month, day);

  const rows = await sql<Row[]>`
    SELECT p.article_id AS id, p.title, p.original_title, p.summary, p.reason, p.category,
           p.tags, p.score, p.selected, p.first_party, p.source_id,
           s.name AS source_name, s.tier,
           p.url, p.published_at, p.discovered_at, p.timeline_at, p.backfill, p.story_id,
           a.body_text, a.body_status
    FROM publications p
    JOIN articles a ON a.id = p.article_id
    LEFT JOIN sources s ON s.id = p.source_id
    WHERE p.timeline_at >= ${start}::timestamptz AND p.timeline_at < ${end}::timestamptz
    ORDER BY p.selected DESC, p.score DESC NULLS LAST, p.timeline_at ASC`;

  if (rows.length === 0) {
    console.log(JSON.stringify({ day, dir, skipped: "当天没有任何入库条目" }));
    return { day, count: 0 };
  }
  await mkdir(dir, { recursive: true });

  // 1) 条目.jsonl —— 一行一条，元数据齐全，便于 grep / 喂给模型
  const entries = rows.map((r) => ({
    id: r.id,
    date: day,
    title: r.title,
    original_title: r.original_title,
    summary: r.summary,
    reason: r.reason,
    category: r.category,
    tags: r.tags,
    score: r.score === null ? null : Number(r.score),
    selected: r.selected,
    first_party: r.first_party,
    source_id: r.source_id,
    source_name: r.source_name,
    tier: r.tier,
    url: r.url,
    published_at: r.published_at ? new Date(r.published_at).toISOString() : null,
    discovered_at: new Date(r.discovered_at).toISOString(),
    timeline_at: new Date(r.timeline_at).toISOString(),
    backfill: r.backfill,
    story_id: r.story_id,
  }));
  await writeFile(
    resolve(dir, "entries.jsonl"),
    entries.map((e) => JSON.stringify(e)).join("\n") + "\n",
    "utf8",
  );

  // 2) 正文.jsonl.gz —— 完整正文单独压缩存，体积小、需要时 zgrep
  const bodies = rows
    .filter((r) => r.body_text && r.body_text.trim())
    .map((r) => JSON.stringify({ id: r.id, url: r.url, body_status: r.body_status, body_text: r.body_text }));
  await writeFile(resolve(dir, "bodies.jsonl.gz"), gzipSync(bodies.join("\n") + "\n", { level: 9 }));

  // 3) 条目.csv —— 丢给 Excel 看，选中的排前面
  const csvHead = [
    "日期", "是否精选", "评分", "中文标题", "原标题", "分类", "标签", "来源", "信源层级",
    "摘要", "入选理由", "发布时间", "链接",
  ];
  const csvBody = rows.map((r) =>
    csvLine([
      day, r.selected ? "是" : "", r.score, r.title, r.original_title, r.category,
      r.tags.join(" "), r.source_name ?? r.source_id, r.tier, r.summary, r.reason,
      hhmm(r.published_at ?? r.timeline_at), r.url,
    ]),
  );
  await writeFile(resolve(dir, "entries.csv"), "\ufeff" + [csvLine(csvHead), ...csvBody].join("\n") + "\n", "utf8");

  // 4) 日报快照 + 日报正文（若该期已出刊）
  const report = await dailyReport(day);
  let reportHtml = false;
  if (report) {
    reportHtml = await snapshot(`/daily/${day}`, resolve(dir, "report.html"));
    const c = report.content ?? {};
    const lines: string[] = [];
    lines.push(`# ${c.title ?? `${day} 日报`}`, "");
    if (c.lead) lines.push(String(c.lead).trim(), "");
    const sections = c.sections ?? c.themes ?? [];
    for (const sec of sections) {
      lines.push(`## ${sec.title ?? sec.kicker ?? "栏目"}`, "");
      if (sec.intro) lines.push(String(sec.intro).trim(), "");
      for (const it of sec.items ?? []) {
        const t = it.title ?? it.headline ?? it.itemId;
        lines.push(`- ${t}`);
        if (it.summary) lines.push(`  ${String(it.summary).replace(/\n+/g, " ").trim()}`);
        const hit = rows.find((r) => r.id === (it.itemId ?? it.id));
        if (hit) lines.push(`  ${hit.url}`);
      }
      lines.push("");
    }
    await writeFile(resolve(dir, "report.md"), lines.join("\n"), "utf8");
    await writeFile(resolve(dir, "report.json"), JSON.stringify(report.content, null, 2), "utf8");
  }

  // 5) 摘要.md —— 人读的一页概览
  const bySource = new Map<string, number>();
  const byCategory = new Map<string, number>();
  const byTag = new Map<string, number>();
  for (const r of rows) {
    bySource.set(r.source_name ?? r.source_id, (bySource.get(r.source_name ?? r.source_id) ?? 0) + 1);
    if (r.category) byCategory.set(r.category, (byCategory.get(r.category) ?? 0) + 1);
    for (const t of r.tags) byTag.set(t, (byTag.get(t) ?? 0) + 1);
  }
  const top = (m: Map<string, number>, n: number) =>
    [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);

  const selected = rows.filter((r) => r.selected);
  const md: string[] = [];
  md.push(`# ${day} CarHOT 归档`, "");
  md.push(
    `当天入库 **${rows.length}** 条，精选 **${selected.length}** 条；` +
      `来源 ${bySource.size} 个；正文完整 ${rows.filter((r) => r.body_text && r.body_text.trim()).length} 条。`,
    "",
  );
  if (report) md.push(`日报已出刊（${hhmm(report.generated_at)} 生成，模型 ${report.model ?? "—"}）。`, "");
  else md.push("日报当天未出刊，本站不写空刊。", "");

  if (selected.length) {
    md.push("## 精选", "");
    for (const r of selected) {
      md.push(`- **[${r.score ?? "—"}] ${r.title}** — ${r.source_name ?? r.source_id}`);
      if (r.summary) md.push(`  ${r.summary.replace(/\n+/g, " ").trim()}`);
      if (r.reason) md.push(`  · 入选理由：${r.reason.replace(/\n+/g, " ").trim()}`);
      md.push(`  · ${r.url}`);
    }
    md.push("");
  }

  md.push("## 分布", "");
  md.push(`- 来源：${top(bySource, 8).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  md.push(`- 分类：${top(byCategory, 8).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  md.push(`- 标签：${top(byTag, 12).map(([k, v]) => `${k} ${v}`).join(" · ")}`);
  md.push("");
  md.push("## 当天全部条目", "");
  md.push("| 评分 | 精选 | 标题 | 来源 | 分类 |", "|---:|:--:|---|---|---|");
  for (const r of rows.slice(0, 60)) {
    md.push(
      `| ${r.score ?? "—"} | ${r.selected ? "★" : ""} | ${r.title.replace(/\|/g, "\\|")} | ` +
        `${r.source_name ?? r.source_id} | ${r.category ?? ""} |`,
    );
  }
  if (rows.length > 60) md.push("", `*（表格只列前 60 条，完整数据见 entries.csv / entries.jsonl）*`);
  await writeFile(resolve(dir, "digest.md"), md.join("\n") + "\n", "utf8");

  // 6) 元信息.json —— 给后续周报复盘统计用
  const manifest = {
    date: day,
    iso_week: isoWeek,
    archived_at: new Date().toISOString(),
    timezone: TZ,
    window: { start, end },
    counts: {
      entries: rows.length,
      selected: selected.length,
      with_body: rows.filter((r) => r.body_text && r.body_text.trim()).length,
      backfill: rows.filter((r) => r.backfill).length,
      sources: bySource.size,
      report_published: Boolean(report),
      report_html: reportHtml,
    },
    by_source: Object.fromEntries([...bySource.entries()].sort((a, b) => b[1] - a[1])),
    by_category: Object.fromEntries([...byCategory.entries()].sort((a, b) => b[1] - a[1])),
    by_tag: Object.fromEntries([...byTag.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)),
    selected_ids: selected.map((r) => r.id),
    files: (await readdir(dir)).sort(),
  };
  await writeFile(resolve(dir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf8");

  console.log(
    JSON.stringify({
      day,
      dir,
      entries: rows.length,
      selected: selected.length,
      body: manifest.counts.with_body,
      report: Boolean(report),
    }),
  );
  return { day, count: rows.length };
}

/** 重建索引：扫 daily 下所有 manifest，写一份全天候总表。 */
async function rebuildIndex() {
  const idxDir = resolve(ROOT, "index");
  await mkdir(idxDir, { recursive: true });
  const years = await readdir(resolve(ROOT, "daily")).catch(() => [] as string[]);
  const rows: string[][] = [];
  for (const y of years.sort()) {
    const months = await readdir(resolve(ROOT, "daily", y)).catch(() => [] as string[]);
    for (const m of months.sort()) {
      const days = await readdir(resolve(ROOT, "daily", y, m)).catch(() => [] as string[]);
      for (const d of days.sort()) {
        const p = resolve(ROOT, "daily", y, m, d, "manifest.json");
        if (!(await exists(p))) continue;
        const mf = JSON.parse(await readFile(p, "utf8"));
        rows.push([
          mf.date, mf.iso_week, mf.counts.entries, mf.counts.selected, mf.counts.with_body,
          mf.counts.sources, mf.counts.report_published ? "是" : "否", `daily/${y}/${m}/${d}/`,
        ]);
      }
    }
  }
  const head = ["日期", "ISO周", "条目数", "精选数", "有正文", "来源数", "日报已出刊", "目录"];
  await writeFile(resolve(idxDir, "days.csv"), "\ufeff" + [csvLine(head), ...rows.map(csvLine)].join("\n") + "\n", "utf8");
  return rows.length;
}

const args = process.argv.slice(2).filter((a) => /^\d{4}-\d{2}-\d{2}$/.test(a));
const today = new Date().toLocaleDateString("sv-SE", { timeZone: TZ });
const statePath = resolve(ROOT, "index", "state.json");

/** 上次成功运行到哪一天：默认模式从这天补到今天，机器关机几天也不会漏。 */
async function lastRun(): Promise<string | null> {
  try {
    const s = JSON.parse(await readFile(statePath, "utf8"));
    return typeof s.last_run_date === "string" ? s.last_run_date : null;
  } catch {
    return null;
  }
}

const datesBetween = (from: string, to: string): string[] => {
  const out: string[] = [];
  for (let t = new Date(`${from}T00:00:00+08:00`); t <= new Date(`${to}T00:00:00+08:00`); t = new Date(t.getTime() + 86400_000)) {
    out.push(new Date(t.getTime() + 8 * 3600_000).toISOString().slice(0, 10));
  }
  return out;
};

let days: string[] = [];
if (args.length === 0) {
  const prev = await lastRun();
  days = prev ? datesBetween(prev, today) : [today];
} else if (args.length === 1) {
  days = [args[0]!];
} else {
  days = datesBetween(args[0]!, args[1]!);
}

await mkdir(resolve(ROOT, "index"), { recursive: true });
const done: Array<{ day: string; count: number }> = [];
for (const day of days) {
  try {
    done.push(await archiveDay(day));
  } catch (e) {
    console.error(`[archive] ${day} 失败: ${(e as Error).message}`);
  }
}
const indexed = await rebuildIndex();
await writeFile(statePath, JSON.stringify({ last_run_date: today, last_run_at: new Date().toISOString() }, null, 2), "utf8");
console.log(JSON.stringify({ root: ROOT, days: done.length, indexed, today }));
await closeDb();
