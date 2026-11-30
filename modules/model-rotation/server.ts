// 本站的模型轮转：每天先用 ModelScope（免费额度），额度用完切 DeepSeek。
// 框架的 fallbackModel 只在服务宕机时切换，额度耗尽属于"明确拒绝"不会自动切，所以本站自己调度。
// schedule 由 worker 加载（site/modules/server.ts 装配），状态写在 settings，切换带审计。
import { defineServerModule } from "@aihot/backend/modules";
import { sql } from "@aihot/backend/db";
import { capabilities, modelSources, invalidateModelCache } from "@aihot/backend/editorial/models";
import { audit } from "@aihot/backend/audit";

const ACTOR = "model-rotation";
const STATE_KEY = "model-rotation.state";
const PRIMARY = "default"; // default 预设 = .env 的 LLM_* = ModelScope
const BACKUP = "deepseek-flash"; // 具名预设，DeepSeek，额度用完时切过去

interface State {
  /** 北京时间日期 YYYY-MM-DD，当天已重置回 ModelScope。 */
  resetDate?: string;
  /** 当前实际在用的供应商：modelscope | deepseek。 */
  provider?: string;
  changedAt?: string;
  reason?: string;
}

function beijingDate(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(now);
}

async function readState(): Promise<State> {
  const [row] = await sql<{ value: State }[]>`SELECT value FROM settings WHERE key = ${STATE_KEY}`;
  return row?.value ?? {};
}

async function writeState(state: State): Promise<void> {
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${STATE_KEY}, ${sql.json(state as never)}, ${ACTOR})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
}

async function currentProvider(): Promise<string> {
  const sources = await modelSources();
  const chosen = new Set(Object.values(sources).map((s) => s.model));
  if (chosen.has(BACKUP)) return "deepseek";
  return "modelscope";
}

/** 清掉所有模型覆盖，让每一步回到 default（ModelScope）。 */
async function switchToPrimary(reason: string): Promise<number> {
  const caps = Object.keys(capabilities());
  const rows = await sql<{ key: string }[]>`SELECT key FROM settings WHERE key LIKE 'models.%' AND key != ${STATE_KEY}`;
  const before = await modelSources();
  for (const { key } of rows) await sql`DELETE FROM settings WHERE key = ${key}`;
  invalidateModelCache();
  if (rows.length) await audit(ACTOR, "models.switch", "model-rotation:reset", reason, before, await modelSources());
  return rows.length;
}

/** 把每一步切到 DeepSeek 具名预设。 */
async function switchToBackup(reason: string): Promise<number> {
  const sources = await modelSources();
  const before = sources;
  let n = 0;
  for (const key of Object.keys(sources)) {
    await sql`INSERT INTO settings (key, value, updated_by) VALUES (${`models.${key}`}, ${sql.json({ model: BACKUP } as never)}, ${ACTOR})
              ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    n++;
  }
  invalidateModelCache();
  await audit(ACTOR, "models.switch", "model-rotation:fallback", reason, before, await modelSources());
  return n;
}

/** 发一个最小请求探测 ModelScope 免费额度是否耗尽。返回 true 表示额度已用完。 */
async function modelScopeExhausted(): Promise<boolean> {
  const base = (process.env.LLM_BASE_URL ?? "").replace(/\/$/, "");
  const key = process.env.LLM_API_KEY ?? "";
  if (!base || !key) return false; // 没配就别乱切
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.LLM_MODEL ?? "default",
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) return false;
    // 429 / 402 都视为额度问题：ModelScope 的免费额度耗尽走 429，账号类拒绝走 402。
    return res.status === 429 || res.status === 402;
  } catch {
    return false; // 网络不通不算额度耗尽；等下次联网再判断
  }
}

/** 每 10 分钟跑一次：新的一天联网后重置回 ModelScope；当天额度用完则切 DeepSeek。 */
export async function rotateModel(): Promise<Record<string, unknown>> {
  const today = beijingDate();
  const state = await readState();
  const provider = await currentProvider();
  const needsDailyTry = state.resetDate !== today; // 新的一天：必须重新确认 ModelScope 额度（每天刷新）

  // 已是 DeepSeek 且今天已确认过额度用完：静静等待明天，不再重复探测。
  if (!needsDailyTry && provider !== "modelscope") {
    return { action: "stay", provider: "deepseek", date: today };
  }

  // 其余情况都探一次 ModelScope：每天首次（额度刷新），或当前正在用 ModelScope（盯额度）。
  if (await modelScopeExhausted()) {
    if (provider !== "deepseek") {
      const n = await switchToBackup("ModelScope 额度耗尽，切 DeepSeek");
      await writeState({ resetDate: today, provider: "deepseek", changedAt: new Date().toISOString(), reason: "quota exhausted" });
      return { action: "fallback", switched: n, date: today };
    }
    // 已是 DeepSeek、但这是今天首次探测：登记额度仍耗尽，明天再试 ModelScope。
    await writeState({ resetDate: today, provider: "deepseek", changedAt: new Date().toISOString(), reason: "still exhausted" });
    return { action: "wait", reason: "modelscope exhausted", date: today };
  }

  // ModelScope 可用：确保当前在用它（新的一天可能是从 DeepSeek 重置回来）。
  if (provider !== "modelscope") {
    const n = await switchToPrimary("每日重置：先用 ModelScope 免费额度");
    await writeState({ resetDate: today, provider: "modelscope", changedAt: new Date().toISOString(), reason: "daily reset" });
    return { action: "reset", cleared: n, date: today };
  }
  await writeState({ resetDate: today, provider: "modelscope", changedAt: new Date().toISOString(), reason: "confirmed" });
  return { action: "stay", provider: "modelscope", date: today };
}

export default defineServerModule({
  name: "model-rotation",
  schedules: [
    { name: "model.rotation", cron: "*/10 * * * *", run: rotateModel },
  ],
});
