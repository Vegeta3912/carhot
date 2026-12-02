// 本站的模型顺位：ModelScope key1（default）→ ModelScope key2（modelscope-2）→ DeepSeek。
// 每天无条件从 key1 重新开始；额度耗尽（429/402）才往下走，key2 不可用（401/403，例如未绑定
// 阿里云账号）就跳过它直接去 DeepSeek。框架的 fallbackModel 只在宕机时切换，额度拒绝不会自动切，
// 所以本站自己调度。schedule 由 worker 加载（site/modules/server.ts 装配），状态写在 settings，切换带审计。
import { defineServerModule } from "@aihot/backend/modules";
import { sql } from "@aihot/backend/db";
import { modelSources, invalidateModelCache } from "@aihot/backend/editorial/models";
import { audit } from "@aihot/backend/audit";

const ACTOR = "model-rotation";
const STATE_KEY = "model-rotation.state";
const PRIMARY = "default"; // default 预设 = .env 的 LLM_* = ModelScope key1
const SECOND = "modelscope-2"; // 具名预设 = .env 的 MODELSCOPE2_* = ModelScope key2
const SECOND_MODEL = "Qwen/Qwen3.8-Flash-Next"; // 必须和 site/models.ts 的 modelscope-2 保持一致
const BACKUP = "deepseek-flash"; // 具名预设，DeepSeek，两把 ModelScope key 都不行时用

type Provider = "modelscope" | "modelscope2" | "deepseek";

interface State {
  /** 北京时间日期 YYYY-MM-DD，当天已重置回 ModelScope key1。 */
  resetDate?: string;
  /** 当前实际在用的顺位。旧状态里的 "modelscope" 即 key1。 */
  provider?: Provider;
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

async function currentProvider(): Promise<Provider> {
  const sources = await modelSources();
  const chosen = new Set(Object.values(sources).map((s) => s.model));
  if (chosen.has(BACKUP)) return "deepseek";
  if (chosen.has(SECOND)) return "modelscope2";
  return "modelscope";
}

/** 把每一步切到指定预设；model=null 表示清掉覆盖回到 default（key1）。 */
async function switchTo(model: string | null, action: string, reason: string): Promise<number> {
  const before = await modelSources();
  const steps = Object.keys(before);
  if (model === null) {
    const rows = await sql<{ key: string }[]>`SELECT key FROM settings WHERE key LIKE 'models.%'`;
    for (const { key } of rows) await sql`DELETE FROM settings WHERE key = ${key}`;
  } else {
    for (const key of steps) {
      await sql`INSERT INTO settings (key, value, updated_by) VALUES (${`models.${key}`}, ${sql.json({ model } as never)}, ${ACTOR})
                ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    }
  }
  invalidateModelCache();
  await audit(ACTOR, "models.switch", action, reason, before, await modelSources());
  return steps.length;
}

type ProbeState = "ok" | "exhausted" | "unusable" | "unknown";
interface Probe { state: ProbeState; status: number; note: string }

/** 最小 chat 请求探测额度。402/429=额度耗尽；401/403=密钥不可用；网络不通=unknown，不据此切换。 */
async function probe(baseUrl: string, apiKey: string, model: string): Promise<Probe> {
  const base = (baseUrl ?? "").replace(/\/$/, "");
  if (!base || !apiKey) return { state: "unusable", status: 0, note: "未配置密钥" };
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model: model || "default", messages: [{ role: "user", content: "ping" }], max_tokens: 1 }),
      signal: AbortSignal.timeout(15000),
    });
    if (res.ok) return { state: "ok", status: res.status, note: "" };
    // 读一小段错误体，403 的「未绑定阿里云账号」这类原因要能在审计里看到。
    const body = (await res.text().catch(() => "")).slice(0, 200);
    const state: ProbeState = res.status === 429 || res.status === 402 ? "exhausted"
      : res.status === 401 || res.status === 403 ? "unusable" : "unknown";
    return { state, status: res.status, note: body };
  } catch (error) {
    return { state: "unknown", status: 0, note: String((error as { message?: string })?.message ?? error).slice(0, 200) };
  }
}

function probePrimary(): Promise<Probe> {
  return probe(process.env.LLM_BASE_URL ?? "", process.env.LLM_API_KEY ?? "", process.env.LLM_MODEL ?? "");
}

function probeSecond(): Promise<Probe> {
  return probe(process.env.MODELSCOPE2_BASE_URL ?? "", process.env.MODELSCOPE2_API_KEY ?? "", SECOND_MODEL);
}

function describe(p: Probe): string {
  return `${p.state}(HTTP ${p.status}${p.note ? ` ${p.note}` : ""})`;
}

/** 每 10 分钟跑一次：新的一天回 key1；当前 key 撑不住就顺位往下切。 */
export async function rotateModel(): Promise<Record<string, unknown>> {
  const today = beijingDate();
  const state = await readState();
  let provider = await currentProvider();

  // 每天第一次（含联网恢复后的补跑）：无条件回到第一顺位，把昨天的覆盖全清掉。
  let resetCleared = 0;
  if (state.resetDate !== today) {
    if (provider !== "modelscope") {
      resetCleared = await switchTo(null, "model-rotation:reset", "每日重置：先用 ModelScope key1 免费额度");
      provider = "modelscope";
    }
    await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "daily reset" });
  }

  // 今天已经确认两把 ModelScope key 都不可用：静静等明天，不再重复探测。
  if (provider === "deepseek") return { action: "stay", provider, date: today };

  if (provider === "modelscope2") {
    const p = await probeSecond();
    if (p.state === "ok") {
      await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "key2 confirmed" });
      return { action: "stay", provider, date: today };
    }
    if (p.state === "unknown") {
      await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "key2 probe failed" });
      return { action: "wait", reason: `key2 ${describe(p)}`, date: today };
    }
    const n = await switchTo(BACKUP, "model-rotation:fallback", `ModelScope key2 ${describe(p)}，切 DeepSeek`);
    await writeState({ resetDate: today, provider: "deepseek", changedAt: new Date().toISOString(), reason: "key2 unavailable" });
    return { action: "fallback", from: "modelscope2", switched: n, reason: describe(p), date: today };
  }

  // 第一顺位：额度在就留着；不在就探第二把 key。
  const p1 = await probePrimary();
  if (p1.state === "ok") {
    await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: resetCleared ? "daily reset" : "key1 confirmed" });
    // 重置当天也顺手探过 key1 了：返回 reset 而不是 stay，日志里才看得出今天动过手。
    if (resetCleared) return { action: "reset", cleared: resetCleared, provider, date: today };
    return { action: "stay", provider, date: today };
  }
  if (p1.state === "unknown") {
    await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "key1 probe failed" });
    return { action: "wait", reason: `key1 ${describe(p1)}`, date: today };
  }

  const p2 = await probeSecond();
  if (p2.state === "ok") {
    const n = await switchTo(SECOND, "model-rotation:second", `ModelScope key1 ${describe(p1)}，切第二把 key`);
    await writeState({ resetDate: today, provider: "modelscope2", changedAt: new Date().toISOString(), reason: "key1 exhausted" });
    return { action: "second", switched: n, reason: describe(p1), date: today };
  }

  // key2 额度也没了，或者密钥不可用（例如 403 未绑定阿里云账号）：跳过它去 DeepSeek。
  const n = await switchTo(BACKUP, "model-rotation:fallback", `key1 ${describe(p1)}；key2 ${describe(p2)}，切 DeepSeek`);
  await writeState({ resetDate: today, provider: "deepseek", changedAt: new Date().toISOString(), reason: "both modelscope keys unavailable" });
  return { action: "fallback", from: "modelscope", switched: n, reason: `key2 ${describe(p2)}`, date: today };
}

export default defineServerModule({
  name: "model-rotation",
  schedules: [
    { name: "model.rotation", cron: "*/10 * * * *", run: rotateModel },
  ],
});
