// 从归档里算一周的技术信号：技术方向命中、跨源共振、周环比、新出现的实体。
// 纯统计，不调模型、不写库。产出供 weekly-insights.ts（模型提炼）消费。
//
//   node scripts/weekly-signals.ts                 # 上一周（ISO 周）
//   node scripts/weekly-signals.ts 2026-W44        # 指定周
//   node scripts/weekly-signals.ts 2026-W43 2026-W44   # 连算两周（算环比时自动带上前一周）
import { readFile, readdir, writeFile, mkdir, access } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = process.env.CARHOT_ARCHIVE_ROOT
  ? resolve(process.env.CARHOT_ARCHIVE_ROOT)
  : resolve(HERE, "..", "..", "CarHOT归档");

/**
 * 技术方向。关键词只做「有没有提到」的粗筛，真正的判断留给模型；
 * 这里的作用是把 300 条新闻压到 80 条候选，并算出每个方向本周被几个独立源说到。
 */
const DIMENSIONS: Array<{ key: string; name: string; scope: "core" | "adjacent"; kw: string[] }> = [
  {
    key: "cell",
    name: "电芯与材料",
    scope: "core",
    kw: ["固态电池", "半固态", "全固态", "钠离子", "磷酸铁锂", "三元锂", "硅负极", "干法电极", "4680", "46系", "大圆柱", "电芯", "正极", "负极", "电解液", "隔膜", "锂金属", "solid-state", "sodium-ion", "anode", "cathode", "electrolyte", "cell-to-"],
  },
  {
    key: "pack",
    name: "电池包与热管理",
    scope: "core",
    kw: ["CTP", "CTB", "CTC", "电池包", "PACK", "热失控", "热扩散", "液冷", "直冷", "冷板", "热泵", "热管理", "集成热管理", "battery pack", "thermal runaway", "immersion cooling", "heat pump", "cell-to-body", "cell-to-chassis"],
  },
  {
    key: "edrive",
    name: "电驱与电力电子",
    scope: "core",
    kw: ["800V", "900V", "1000V", "碳化硅", "SiC", "GaN", "氮化镓", "油冷", "扁线", "多合一", "电驱桥", "轮毂电机", "轮边电机", "永磁", "逆变器", "OBC", "inverter", "e-axle", "motor"],
  },
  {
    key: "charging",
    name: "补能与电网",
    scope: "core",
    kw: ["超充", "兆瓦", "换电", "V2G", "V2H", "无线充电", "充电桩", "充电站", "4C", "5C", "6C", "快充", "megawatt", "ultra-fast", "battery swap", "charging hub", "vehicle-to-grid"],
  },
  {
    key: "adas",
    name: "智能驾驶",
    scope: "core",
    kw: ["端到端", "VLA", "世界模型", "BEV", "占用网络", "激光雷达", "纯视觉", "城区NOA", "领航辅助", "车位到车位", "智驾", "自动驾驶", "L3", "L4", "Robotaxi", "end-to-end", "lidar", "autonomous", "FSD"],
  },
  {
    key: "cockpit",
    name: "座舱与芯片",
    scope: "core",
    kw: ["座舱", "SoC", "8295", "8797", "Orin", "Thor", "域控", "大模型上车", "车机", "车载OS", "cockpit", "infotainment", "chip"],
  },
  {
    key: "chassis",
    name: "底盘与悬架",
    scope: "adjacent",
    kw: ["线控转向", "线控制动", "后轮转向", "空气悬架", "空悬", "CDC", "滑板底盘", "主动悬架", "魔毯", "steer-by-wire", "brake-by-wire", "air suspension", "skateboard"],
  },
  {
    key: "body",
    name: "车身与轻量化",
    scope: "adjacent",
    kw: ["一体压铸", "压铸", "铝合金", "热成型钢", "车身一体化", "减重", "轻量化", "白车身", "副车架", "gigacast", "die-cast", "aluminium", "lightweight", "subframe"],
  },
  {
    key: "manufacturing",
    name: "制造与产能",
    scope: "adjacent",
    kw: ["工厂", "产能", "产线", "良率", "投产", "扩产", "合资建厂", "gigafactory", "plant", "capacity", "production line"],
  },
  {
    key: "policy",
    name: "政策与标准",
    scope: "adjacent",
    kw: ["国标", "强制标准", "法规", "补贴", "双积分", "碳排", "Euro 7", "GB", "regulation", "emission rules", "subsidy", "tariff", "standard"],
  },
  {
    key: "biz",
    name: "商业模式",
    scope: "adjacent",
    kw: ["电池银行", "车电分离", "订阅", "VPP", "虚拟电厂", "储能", "回收", "梯次利用", "battery leasing", "second-life", "recycling", "energy storage"],
  },
];

interface Entry {
  id: string;
  date: string;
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
  url: string;
  timeline_at: string;
}

const exists = (p: string) => access(p).then(() => true, () => false);
const pad = (n: number) => String(n).padStart(2, "0");

/** ISO 周的周一（UTC 零点，对应北京时间同一天的 08:00）。 */
function isoWeekStart(week: string): Date {
  const [y, w] = week.split("-W").map(Number);
  const jan4 = new Date(Date.UTC(y!, 0, 4));
  const dayNum = jan4.getUTCDay() || 7;
  const week1 = new Date(jan4.getTime() - (dayNum - 1) * 86400_000);
  return new Date(week1.getTime() + (w! - 1) * 7 * 86400_000);
}

function weekDates(week: string): string[] {
  const start = isoWeekStart(week);
  return Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86400_000).toISOString().slice(0, 10));
}

function prevWeek(week: string): string {
  const [y, w] = week.split("-W").map(Number);
  return w === 1 ? `${y! - 1}-W52` : `${y}-W${pad(w! - 1)}`;
}

const currentWeek = (): string => {
  const now = new Date();
  const t = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const dayNum = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${pad(week)}`;
};

async function loadWeek(week: string): Promise<Entry[]> {
  const out: Entry[] = [];
  for (const day of weekDates(week)) {
    const [y, m] = [day.slice(0, 4), day.slice(5, 7)];
    const file = resolve(ROOT, "daily", y, m, day, "entries.jsonl");
    if (!(await exists(file))) continue;
    for (const line of (await readFile(file, "utf8")).split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        /* 半行数据跳过 */
      }
    }
  }
  return out;
}

/**
 * 关键词命中判定。英文按单词边界匹配（否则 "OS" 会命中 cost/close，"cell" 会命中 cellphone），
 * 中文按子串匹配。数字字母混排的（800V、CTB、L3）也用边界，避免 800V 命中 1800V 之外的东西。
 */
function hasKw(text: string, kw: string): boolean {
  const k = kw.toLowerCase();
  if (/^[\x20-\x7e]+$/.test(k)) {
    const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![a-z0-9])${esc}(?![a-z0-9])`).test(text);
  }
  return text.includes(k);
}

/** 一条内容命中了哪些技术方向：标题权重 2、摘要 1。 */
function hitDimensions(e: Entry): Array<{ key: string; weight: number; hits: string[] }> {
  const title = `${e.title} ${e.original_title ?? ""}`.toLowerCase();
  const body = `${e.summary ?? ""} ${e.reason ?? ""} ${e.tags.join(" ")}`.toLowerCase();
  const out: Array<{ key: string; weight: number; hits: string[] }> = [];
  for (const d of DIMENSIONS) {
    const hits: string[] = [];
    let weight = 0;
    for (const k of d.kw) {
      if (hasKw(title, k)) {
        weight += 2;
        hits.push(k);
      } else if (hasKw(body, k)) {
        weight += 1;
        hits.push(k);
      }
    }
    if (weight > 0) out.push({ key: d.key, weight, hits });
  }
  return out;
}

const args = process.argv.slice(2).filter((a) => /^\d{4}-W\d{2}$/.test(a));
const thisWeek = args[0] ?? prevWeek(currentWeek());
const weeks = args.length ? args : [thisWeek];

await mkdir(resolve(ROOT, "weekly"), { recursive: true });

for (const week of weeks) {
  const base = prevWeek(week);
  const [cur, prev] = await Promise.all([loadWeek(week), loadWeek(base)]);
  if (cur.length === 0) {
    console.log(JSON.stringify({ week, skipped: "这一周没有归档数据" }));
    continue;
  }

  const dir = resolve(ROOT, "weekly", week);
  await mkdir(dir, { recursive: true });

  // 逐条打标
  const tagged = cur.map((e) => ({ ...e, dims: hitDimensions(e) }));
  const prevTagged = prev.flatMap((e) => hitDimensions(e).map((d) => d.key));

  // 方向统计：条目数、独立源数、精选数、环比
  const dims = DIMENSIONS.map((d) => {
    const hit = tagged.filter((e) => e.dims.some((x) => x.key === d.key));
    const sources = new Set(hit.map((e) => e.source_id));
    const prevCount = prevTagged.filter((k) => k === d.key).length;
    const keywords = new Map<string, number>();
    for (const e of hit) for (const x of e.dims.filter((y) => y.key === d.key)) for (const h of x.hits) keywords.set(h, (keywords.get(h) ?? 0) + 1);
    return {
      key: d.key,
      name: d.name,
      scope: d.scope,
      items: hit.length,
      selected: hit.filter((e) => e.selected).length,
      sources: sources.size,
      source_names: [...sources].map((s) => hit.find((e) => e.source_id === s)?.source_name ?? s),
      prev_items: prevCount,
      // 上周不到 3 条时百分比没有意义（1→54 是 +5300%，只说「新起」就够了）
      delta: prevCount >= 3 ? Math.round(((hit.length - prevCount) / prevCount) * 100) : null,
      is_new: prevCount < 3 && hit.length >= 5,
      top_keywords: [...keywords.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, v]) => `${k}×${v}`),
      // 跨源共振：同一方向被 ≥3 个独立源报道，才算一周内的真信号而非单篇噪声
      resonance: sources.size >= 3 ? "high" : sources.size === 2 ? "medium" : "low",
      item_ids: hit.map((e) => e.id),
    };
  }).sort((a, b) => b.sources - a.sources || b.items - a.items);

  // 候选池：命中技术方向、且不是纯市场/销量稿
  const candidates = tagged
    .filter((e) => e.dims.length > 0)
    .filter((e) => e.selected || (e.score ?? 0) >= 60 || e.first_party)
    .sort((a, b) => {
      const at = a.dims.reduce((s, d) => s + d.weight, 0);
      const bt = b.dims.reduce((s, d) => s + d.weight, 0);
      return (b.selected ? 1 : 0) - (a.selected ? 1 : 0) || (b.score ?? 0) - (a.score ?? 0) || bt - at;
    });

  // 本周「放量」的实体：只在历史上从没怎么出现过的才叫新，样本太薄时报「首次出现」全是误报，
  // 所以只看本周提及数相对上周的跃升。这是「谁突然被反复提到」的代理指标。
  const countEntities = (arr: Entry[]) => {
    const m = new Map<string, number>();
    for (const e of arr) for (const t of e.tags) if (t.startsWith("entity:")) m.set(t, (m.get(t) ?? 0) + 1);
    return m;
  };
  const curEnt = countEntities(cur);
  const prevEnt = countEntities(prev);
  const risingEntities = [...curEnt.entries()]
    .map(([tag, n]) => ({ tag: tag.replace("entity:", ""), now: n, before: prevEnt.get(tag) ?? 0 }))
    .filter((x) => (x.now >= 3 && x.before === 0) || (x.now >= 5 && x.now >= x.before * 2))
    .sort((a, b) => b.now - b.before - (a.now - a.before))
    .slice(0, 10);

  const stats = {
    week,
    week_start: weekDates(week)[0],
    week_end: weekDates(week)[6],
    generated_at: new Date().toISOString(),
    entries: cur.length,
    selected: cur.filter((e) => e.selected).length,
    sources: new Set(cur.map((e) => e.source_id)).size,
    prev_week: base,
    prev_entries: prev.length,
    // 上周归档明显不全时（不足本周三成），环比不可比，输出里统一按「—」处理，避免把缺数据说成全面新增
    comparable: prev.length >= cur.length * 0.3,
    dimensions: dims,
    rising_entities: risingEntities,
    candidates: candidates.length,
  };
  await writeFile(resolve(dir, "signals.json"), JSON.stringify(stats, null, 2), "utf8");

  // signals.csv：一眼看趋势
  const csv = [
    "方向,范围,条目数,精选数,独立源数,共振,上周条目,环比%,高频词",
    ...dims.map((d) =>
      [d.name, d.scope === "core" ? "主线" : "相关", d.items, d.selected, d.sources, d.resonance, d.prev_items, d.delta ?? "", d.top_keywords.join(" ")]
        .map((v) => {
          const s = String(v ?? "");
          return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        })
        .join(","),
    ),
  ].join("\n");
  await writeFile(resolve(dir, "signals.csv"), "\ufeff" + csv + "\n", "utf8");

  // candidates.md：给模型读的候选清单（也方便人直接看）
  const md: string[] = [];
  md.push(`# ${week}（${stats.week_start} ~ ${stats.week_end}）技术信号候选`, "");
  md.push(
    `本周 ${cur.length} 条、精选 ${selected(cur)} 条、${stats.sources} 个源；` +
      `命中技术方向 ${candidates.length} 条进入候选池。上周 ${prev.length} 条。`,
    "",
  );
  md.push("## 方向强度（按独立源数排序）", "");
  md.push("| 方向 | 条目 | 源 | 共振 | 上周 | 环比 | 高频词 |", "|---|---:|---:|:--:|---:|---:|---|");
  for (const d of dims.filter((x) => x.items > 0)) {
    md.push(
      `| ${d.name} | ${d.items} | ${d.sources} | ${d.resonance === "high" ? "强" : d.resonance === "medium" ? "中" : "弱"} | ` +
        `${d.prev_items} | ${!stats.comparable ? "—" : d.delta !== null ? (d.delta > 0 ? "+" : "") + d.delta + "%" : d.is_new ? "新起" : "—"} | ${d.top_keywords.join("、")} |`,
    );
  }
  if (risingEntities.length) {
    md.push("", "## 本周突然被反复提到的公司", "");
    md.push(risingEntities.map((x) => `${x.tag}（本周 ${x.now} 次，上周 ${x.before} 次）`).join("；"));
  }
  md.push("", "## 候选条目", "");
  for (const d of dims.filter((x) => x.items > 0)) {
    const list = candidates.filter((e) => e.dims.some((x) => x.key === d.key));
    if (list.length === 0) continue;
    md.push(`### ${d.name}（${list.length} 条）`, "");
    for (const e of list.slice(0, 25)) {
      md.push(`- \`${e.id}\` **${e.title}** — ${e.source_name ?? e.source_id}｜${e.date}｜${e.selected ? "精选" : "候选"}｜评分 ${e.score ?? "—"}`);
      if (e.summary) md.push(`  ${e.summary.replace(/\s+/g, " ").trim().slice(0, 180)}`);
      md.push(`  ${e.url}`);
    }
    if (list.length > 25) md.push(`- *（另 ${list.length - 25} 条见 signals.json）*`);
    md.push("");
  }
  await writeFile(resolve(dir, "candidates.md"), md.join("\n") + "\n", "utf8");

  console.log(
    JSON.stringify({
      week,
      dir,
      entries: cur.length,
      candidates: candidates.length,
      top: dims.slice(0, 4).map((d) => `${d.name}(${d.sources}源/${d.items}条)`),
    }),
  );
}

function selected(entries: Entry[]): number {
  return entries.filter((e) => e.selected).length;
}
