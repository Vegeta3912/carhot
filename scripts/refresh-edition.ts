// 补跑积压分析之后用：重排当日选题 → 把发布行同步到最新判定 → 重编指定日期的日报（生成新 revision）。
//
//   node --env-file=.env scripts/refresh-edition.ts            # 重编今天（Asia/Shanghai）的日报
//   node --env-file=.env scripts/refresh-edition.ts 2026-11-02 # 重编指定日期
//
// 为什么要单独做这三步：选题配额每天 9:45 只跑一次；timeline 读的是 publications.selected（不是
// analyses.selected），重新选中的行还要 visible_after 才可见；日报窗口按出刊时刻往前 24 小时，
// 补跑完分析的文章若落在窗口内，必须重编那一期才会出现在日报里。
import { closeDb, sql } from "@aihot/backend/db";
import { applyDailyQuota, QUOTA_WINDOW_HOURS } from "@aihot/backend/editorial/quota";
import { publishArticle } from "@aihot/backend/publication/publish";
import { composeDaily } from "@aihot/backend/reports/compose";

const quota = await applyDailyQuota();
console.log("选题配额：", JSON.stringify(quota));

// 只重发「座位和最新判定不一致」的行，避免把整个窗口几百条投影全部重写。
const rows = await sql<{ article_id: string }[]>`
  SELECT a.id AS article_id
  FROM articles a
  JOIN analyses an ON an.id = (SELECT max(id) FROM analyses WHERE article_id = a.id)
  JOIN publications p ON p.article_id = a.id
  WHERE a.timeline_at > now() - make_interval(hours => ${QUOTA_WINDOW_HOURS}::int)
    AND p.selected IS DISTINCT FROM an.selected`;
for (const row of rows) await publishArticle(row.article_id);
console.log(`发布行同步：${rows.length} 条`);

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());
const day = process.argv[2] ?? today;
try {
  const result = await composeDaily(day, "补跑分析后重编");
  console.log(`日报 ${day}：`, JSON.stringify(result));
} catch (error) {
  // 窗口内一条判定都没有时框架会抛错等下次补，不当成失败。
  console.log(`日报 ${day} 未生成：${error instanceof Error ? error.message : String(error)}`);
}

await closeDb();
