// 检查 .env 里配的模型是不是真的能用：发一次最小请求，报告延迟、JSON 模式、用量。
// 不用连数据库，只要 .env：
//   node --env-file=.env scripts/check-model.ts                  # 测 LLM_MODEL（.env 里的兜底模型）
//   node --env-file=.env scripts/check-model.ts glm-5.3-flash    # 测指定模型（用同一个 key 和端点）
// 主请求失败时会自动再试一次不带 response_format 的版本，
// 好区分「模型连不上」和「模型不支持 JSON 模式（设 LLM_JSON_MODE=false 即可）」。
const baseUrl = (process.env.LLM_BASE_URL ?? "").replace(/\/$/, "");
const apiKey = process.env.ZHIPU_API_KEY ?? process.env.LLM_API_KEY ?? "";
const model = process.argv[2] ?? process.env.LLM_MODEL ?? "";
const jsonMode = process.env.LLM_JSON_MODE !== "false";
// 带 5.x 的型号是「始终思考」的，传 thinking:disabled 会被直接拒（错误码 1210），只能用 reasoning_effort。
const alwaysThinks = /(^|-)5\./.test(model) || /^glm-5/.test(model);
const extra: Record<string, unknown> = alwaysThinks
  ? { thinking: { type: "enabled" }, reasoning_effort: "low" }
  : process.env.LLM_EXTRA_JSON
    ? (() => {
      try {
        return JSON.parse(process.env.LLM_EXTRA_JSON!) as Record<string, unknown>;
      } catch {
        console.error("LLM_EXTRA_JSON 不是合法 JSON，先修好它再跑。");
        process.exit(1);
      }
    })()
    : {};

if (!baseUrl || !apiKey || !model) {
  const missing = [!baseUrl && "LLM_BASE_URL", !apiKey && "LLM_API_KEY", !model && "LLM_MODEL"].filter(Boolean);
  console.error(`配置不全，缺：${missing.join("、")}`);
  console.error("把 .env 里这几项填好再跑（LLM_API_KEY 从模型平台控制台拿）。");
  process.exit(1);
}

const PROMPT = '把这句话里的公司、动作和地点抽成一个 JSON 对象，键名分别是 company、action、place，不要输出 JSON 以外的任何内容：比亚迪在合肥工厂下线第 100 万辆海鸥。';

interface Attempt {
  ok: boolean;
  status: number;
  ms: number;
  content: string;
  usage: Record<string, unknown> | null;
  body: string;
}

async function call(withJsonMode: boolean): Promise<Attempt> {
  const started = performance.now();
  const payload = {
    model,
    messages: [
      { role: "system", content: "你只输出 JSON，不写解释。" },
      { role: "user", content: PROMPT },
    ],
    temperature: 0.2,
    max_tokens: 200,
    ...(withJsonMode ? { response_format: { type: "json_object" } } : {}),
    ...extra,
  };
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(90_000),
    });
    const body = await res.text();
    const ms = Math.round(performance.now() - started);
    let content = "";
    let usage: Record<string, unknown> | null = null;
    try {
      const json = JSON.parse(body) as {
        choices?: Array<{ message?: { content?: string } }>;
        usage?: Record<string, unknown>;
      };
      content = json.choices?.[0]?.message?.content ?? "";
      usage = json.usage ?? null;
    } catch {
      // 非 JSON 响应（HTML 错误页之类），原样留着给人看。
    }
    return { ok: res.ok, status: res.status, ms, content, usage, body };
  } catch (error) {
    return { ok: false, status: 0, ms: Math.round(performance.now() - started), content: "", usage: null, body: String(error) };
  }
}

function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(text.trim());
  const t = fenced ? fenced[1]! : text;
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch {
    return null;
  }
}

function describeFailure(a: Attempt): string {
  const snippet = a.body.replace(/\s+/g, " ").slice(0, 300);
  switch (a.status) {
    case 0:
      return `连不上：${snippet}\n  → 检查网络/代理；公司网络可能拦截，换手机热点试试。`;
    case 401:
    case 403:
      return `鉴权失败（${a.status}）：${snippet}\n  → LLM_API_KEY 不对或没生效；去控制台重新复制一次，注意前后不要有空格。`;
    case 404:
      return `地址或模型名不对（404）：${snippet}\n  → LLM_MODEL=${model} 在这个平台是否存在？LLM_BASE_URL 是不是少了 /v1 或 /api/paas/v4。`;
    case 429:
      return `被限流（429）：${snippet}\n  → 免费档每分钟调用数有限，把采集时间错开或减少信源；框架自己会退避重试。`;
    case 400:
      return `请求被拒（400）：${snippet}\n  → 常见原因是模型不认 LLM_EXTRA_JSON 里的参数，或 max_tokens 超出上限。先把 LLM_EXTRA_JSON 清空试试。`;
    default:
      return `HTTP ${a.status}：${snippet}`;
  }
}

console.log(`端点  ${baseUrl}/chat/completions`);
console.log(`模型  ${model}`);
console.log(`附加参数  ${Object.keys(extra).length ? JSON.stringify(extra) : "（无）"}`);
console.log(`JSON 模式  ${jsonMode ? "开" : "关"}\n`);

let attempt = await call(jsonMode);

if (!attempt.ok && jsonMode) {
  console.log(`带 response_format 的请求失败（HTTP ${attempt.status}），改用普通模式再试一次……\n`);
  const retry = await call(false);
  if (retry.ok) {
    console.log("结论：模型能用，但**不支持 JSON 模式**。");
    console.log("  在 .env 加上 LLM_JSON_MODE=false，框架会自己从回复文本里抠 JSON（代码里已有兜底）。");
    console.log(`  延迟 ${retry.ms} ms`);
    const parsed = extractJson(retry.content);
    console.log(`  从文本里解析出 JSON：${parsed ? JSON.stringify(parsed) : "失败（回复里没有可解析的 JSON）"}`);
    process.exit(0);
  }
  attempt = retry;
}

if (!attempt.ok) {
  console.error(`失败。\n  ${describeFailure(attempt)}`);
  process.exit(1);
}

const parsed = extractJson(attempt.content);
console.log("可用 ✓");
console.log(`  延迟 ${attempt.ms} ms`);
console.log(`  回复 ${attempt.content.replace(/\s+/g, " ").slice(0, 160)}`);
console.log(`  JSON 解析 ${parsed ? "成功 " + JSON.stringify(parsed) : "失败（回复里没有可解析的 JSON，框架会重试一次）"}`);
if (attempt.usage) {
  const p = Number(attempt.usage.prompt_tokens ?? 0);
  const c = Number(attempt.usage.completion_tokens ?? 0);
  console.log(`  用量 输入 ${p} / 输出 ${c} token`);
  console.log(`  按每次约 ${p + c} token 估：每天 200 次调用 ≈ ${((p + c) * 200).toLocaleString()} token`);
}
console.log("\n下一步：确认 worker 在跑（node --env-file=.env apps/worker/src/main.ts），采集会自动开始；想立刻抓一轮就 node --env-file=.env scripts/collect-all.ts");
