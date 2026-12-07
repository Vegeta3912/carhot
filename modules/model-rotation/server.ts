// 本站的模型顺位只有两档：ModelScope key1（default）→ ModelScope key2（modelscope-2）。
// 每天无条件从 key1 重新开始；额度耗尽（402、或 429 里写明余额不足）才往下走。
// 两把免费 key 都不行就停在那儿等回探，绝不再切 DeepSeek：用户明确要求免费额度用完就不花钱。
// 被限流（429 rate limit）不算额度用完：先切下去顶住，同时记下 retryAt，到点自动回探、能通就切回来，
// 免得一次短时限流白闲置一整天的免费额度。
// 框架的 fallbackModel 只在宕机时切换，额度拒绝不会自动切，所以本站自己调度。
// schedule 由 worker 加载（site/modules/server.ts 装配），状态写在 settings，切换带审计。
import { defineServerModule } from "@aihot/backend/modules";
import { sql } from "@aihot/backend/db";
import { modelSources, invalidateModelCache } from "@aihot/backend/editorial/models";
import { audit } from "@aihot/backend/audit";

const ACTOR = "model-rotation";
const STATE_KEY = "model-rotation.state";
const PRIMARY = "default"; // default 预设 = .env 的 LLM_* = ModelScope key1
const SECOND = "modelscope-2"; // 具名预设 = .env 的 MODELSCOPE2_* = ModelScope key2
const SECOND_MODEL = "Qwen/Qwen3.8-Flash-Next"; // 必须和 site/models.ts 的 modelscope-2 保持一致
const LEGACY_PAID = "deepseek-flash"; // 只用来认出历史遗留设置，绝不自动切过去

/** deepseek 只表示历史状态：下一次运行会把它清掉，不会再写进状态。 */
type Provider = "modelscope" | "modelscope2" | "deepseek";

interface State {
  /** 北京时间日期 YYYY-MM-DD，当天已重置回 ModelScope key1。 */
  resetDate?: string;
  /** 当前实际在用的顺位。旧状态里的 "modelscope" 即 key1。 */
  provider?: Provider;
  changedAt?: string;
  reason?: string;
  /**
   * 下一次允许「往上回探」的时间（ISO）。到了就重新从 key1 试，能通就切回去。
   * null / 缺省 = 今天不用再试（两把 key 都已确认额度耗尽或密钥不可用），等明天重置。
   */
  retryAt?: string | null;
}

/** 被限流（不是额度耗尽）时，隔多久回头再试一次。 */
const RETRY_THROTTLED_MS = 60 * 60_000;
/** 停在第二把 key 时，隔多久回探一次 key1（它可能只是短时限流）。 */
const RETRY_UP_MS = 30 * 60_000;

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
  if (chosen.has(LEGACY_PAID)) return "deepseek";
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

type ProbeState = "ok" | "exhausted" | "throttled" | "unusable" | "unknown";
interface Probe { state: ProbeState; status: number; note: string }

/**
 * 429/402 分两种：真的没额度了（今天不用再试），和只是被限流（过一阵还能用）。
 * ModelScope 额度耗尽是 "insufficient balance"；被限流是 "rate limit you for model ..."。
 * 混为一谈会把一次短时限流当成当日额度用完，白白闲置一整天的免费额度。
 */
function looksLikeDailyQuota(body: string): boolean {
  return /insufficient|balance|quota|exceeded|额度|余额/i.test(body);
}

/** 最小 chat 请求探测额度。402/429=额度或限流；401/403=密钥不可用；网络不通=unknown，不据此切换。 */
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
    let state: ProbeState;
    if (res.status === 402) state = "exhausted";
    else if (res.status === 429) state = looksLikeDailyQuota(body) ? "exhausted" : "throttled";
    else if (res.status === 401 || res.status === 403) state = "unusable";
    else state = "unknown";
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

/** 探测结果决定「多久后再往上试」；两种都确定是当日额度耗尽/密钥不可用时返回 null（等明天）。 */
function nextRetry(probes: Probe[], ms: number): string | null {
  const transient = probes.some((p) => p.state === "throttled" || p.state === "unknown");
  return transient ? new Date(Date.now() + ms).toISOString() : null;
}

function later(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

/** 每 10 分钟跑一次：新的一天回 key1；当前 key 撑不住就顺位往下切；被限流的过一阵会自己爬回来。 */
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
    await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "daily reset", retryAt: null });
    state.retryAt = null;
  }

  // 历史状态或手动改过 DeepSeek：立刻清掉付费覆盖，不让下一次模型调用再走它。
  if (provider === "deepseek" || state.provider === "deepseek") {
    const cleared = await switchTo(null, "model-rotation:drop-paid", "不再使用 DeepSeek：清掉付费模型覆盖");
    await writeState({ resetDate: today, provider: "modelscope", changedAt: new Date().toISOString(), reason: "paid fallback removed", retryAt: state.retryAt ?? null });
    return { action: "drop-paid", cleared, provider: "modelscope", date: today };
  }

  const retryAt = state.retryAt ? Date.parse(state.retryAt) : 0;
  const canClimb = !retryAt || Date.now() >= retryAt;

  // 第一顺位：额度在就留着；不在就看第二把 key。
  if (provider === "modelscope") {
    const p1 = await probePrimary();
    if (p1.state === "ok") {
      await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: resetCleared ? "daily reset" : "key1 confirmed", retryAt: null });
      // 重置当天也顺手探过 key1 了：返回 reset 而不是 stay，日志里才看得出今天动过手。
      if (resetCleared) return { action: "reset", cleared: resetCleared, provider, date: today };
      return { action: "stay", provider, date: today };
    }
    if (p1.state === "unknown") {
      await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "key1 probe failed", retryAt: state.retryAt ?? null });
      return { action: "wait", reason: `key1 ${describe(p1)}`, date: today };
    }

    const p2 = await probeSecond();
    if (p2.state === "ok") {
      const n = await switchTo(SECOND, "model-rotation:second", `ModelScope key1 ${describe(p1)}，切第二把 key`);
      // 只是限流就先挂 30 分钟再回探 key1；真没额度了也要在它刷新后尽量爬回去。
      const wait = p1.state === "throttled" ? later(RETRY_UP_MS) : later(RETRY_THROTTLED_MS);
      await writeState({ resetDate: today, provider: "modelscope2", changedAt: new Date().toISOString(), reason: "key1 unavailable", retryAt: wait });
      return { action: "second", switched: n, reason: describe(p1), retryAt: wait, date: today };
    }

    // 两把免费的都不行就停在这里等回探，不切 DeepSeek。
    const wait = nextRetry([p1, p2], RETRY_THROTTLED_MS);
    await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "both free keys unavailable; no paid fallback", retryAt: wait });
    return { action: "wait", provider, reason: `key1 ${describe(p1)}；key2 ${describe(p2)}，免费额度用完，不切 DeepSeek`, retryAt: wait, date: today };
  }

  // 第二顺位：先看 key1 有没有回血（可能只是短时限流），再确认 key2 自己还活着。
  if (provider === "modelscope2") {
    let p1: Probe | null = null;
    if (canClimb) {
      p1 = await probePrimary();
      if (p1.state === "ok") {
        const cleared = await switchTo(null, "model-rotation:recover", "key1 恢复，切回第一顺位");
        await writeState({ resetDate: today, provider: "modelscope", changedAt: new Date().toISOString(), reason: "key1 recovered", retryAt: null });
        return { action: "recover", provider: "modelscope", cleared, date: today };
      }
    }

    const p2 = await probeSecond();
    if (p2.state === "ok") {
      await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "key2 confirmed", retryAt: later(RETRY_UP_MS) });
      return { action: "stay", provider, date: today };
    }
    if (p2.state === "unknown") {
      await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "key2 probe failed", retryAt: state.retryAt ?? null });
      return { action: "wait", reason: `key2 ${describe(p2)}`, date: today };
    }

    // key2 也不行：停在 key2 等回探，不切 DeepSeek。
    const wait = nextRetry(p1 ? [p1, p2] : [p2], RETRY_THROTTLED_MS);
    await writeState({ resetDate: today, provider, changedAt: new Date().toISOString(), reason: "key2 unavailable; no paid fallback", retryAt: wait });
    return { action: "wait", provider, reason: `key2 ${describe(p2)}，免费额度用完，不切 DeepSeek`, retryAt: wait, date: today };
  }

  throw new Error(`未知的轮转状态：${provider}`);
}

export default defineServerModule({
  name: "model-rotation",
  schedules: [
    { name: "model.rotation", cron: "*/10 * * * *", run: rotateModel },
  ],
});
