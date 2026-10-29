// 切换各分析步骤用的模型。写在 settings 里（键 models.<步骤>），60 秒内生效，**不用重启 worker**。
//
//   node --env-file=.env scripts/set-model.ts glm-5.3-flash    # 全部步骤用付费档（消耗账号额度）
//   node --env-file=.env scripts/set-model.ts free             # 全部回到 .env 里的模型（免费档兜底）
//   node --env-file=.env scripts/set-model.ts glm-5.3-flash prefilter score   # 只切指定步骤
//
// 优先级：这里的设置 > .env 里的 PREFILTER_MODEL 等 > site/models.ts 的默认。
import { closeDb, sql } from "@aihot/backend/db";

/** 步骤 → 该步骤在 settings 里的键。wording 这站没规则，不占位。 */
const STEPS = [
  "prefilter", "score", "understand", "summarize", "structure",
  "group", "groupReview", "digest", "report", "translate",
];

/** 评分这一步在付费档上单独用更贵的参数（框架自带的评测配方）。 */
const PAID_SCORE = "glm-5.3-flash-selection";

const [target, ...only] = process.argv.slice(2);

if (!target) {
  console.error("用法：node --env-file=.env scripts/set-model.ts <模型名|free> [只切的步骤…]");
  process.exit(1);
}

const steps = only.length > 0 ? only : STEPS;
const unknown = steps.filter(s => !STEPS.includes(s));
if (unknown.length > 0) {
  console.error(`不认识的步骤：${unknown.join("、")}\n可选：${STEPS.join("、")}`);
  process.exit(1);
}

if (target === "free") {
  const keys = steps.map(s => `models.${s}`);
  const rows = await sql<{ key: string }[]>`SELECT key FROM settings WHERE key LIKE 'models.%'`;
  const hit = rows.map(r => r.key).filter(k => keys.includes(k));
  for (const key of hit) await sql`DELETE FROM settings WHERE key = ${key}`;
  console.log(`已把 ${hit.length} 个步骤切回 .env 的模型（免费档）。60 秒内生效，不用重启。`);
  if (hit.length === 0) console.log("（本来就没有后台覆盖，等于已经在用 .env 的模型）");
} else {
  for (const step of steps) {
    const model = step === "score" && target === "glm-5.3-flash" ? PAID_SCORE : target;
    await sql`
      INSERT INTO settings (key, value, updated_by) VALUES (${`models.${step}`}, ${sql.json({ model })}, 'set-model')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = 'set-model', updated_at = now()`;
  }
  console.log(`已把 ${steps.length} 个步骤切到 ${target}${target === "glm-5.3-flash" ? `（评分用 ${PAID_SCORE}）` : ""}。60 秒内生效，不用重启。`);
}

const now = await sql<{ key: string; model: string }[]>`
  SELECT key, value->>'model' AS model FROM settings WHERE key LIKE 'models.%' ORDER BY key`;
if (now.length === 0) console.log("当前：全部步骤用 .env 的模型");
else for (const r of now) console.log(`  ${r.key.replace("models.", "").padEnd(12)} ${r.model}`);

await closeDb();
