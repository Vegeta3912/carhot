// 用户口径：两把 ModelScope 免费 key 用完就停，绝不自动切 DeepSeek。
// 这里把两把 key 都指向本地 429「余额不足」桩，确认轮转不会写付费预设，
// 并且历史遗留的 DeepSeek 覆盖会在下一次运行时被清掉。
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { Reply, stub } from "./setup.ts";
import { rotateModel } from "../modules/model-rotation/server.ts";

const STATE = "model-rotation.state";
const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());

// setup.ts 会把各步骤指到 deepseek-flash；这里全改回 default，否则模块会以为正在用付费预设。
for (const key of Object.keys(process.env)) if (key.endsWith("_MODEL")) process.env[key] = "default";
const exhausted = () => new Reply(429, { error: { message: "429 insufficient balance" } });
const key1 = await stub(() => exhausted());
const key2 = await stub(() => exhausted());
Object.assign(process.env, {
  LLM_BASE_URL: `${key1.url}/v1`, LLM_API_KEY: "test-key", LLM_MODEL: "key1-model",
  MODELSCOPE2_BASE_URL: `${key2.url}/v1`, MODELSCOPE2_API_KEY: "test-key",
});

async function modelSettings() {
  return sql<{ key: string; value: { model?: string } }[]>`SELECT key, value FROM settings WHERE key LIKE 'models.%'`;
}
async function rotationState() {
  const [row] = await sql<{ value: { provider?: string; reason?: string } }[]>`SELECT value FROM settings WHERE key = ${STATE}`;
  return row?.value ?? {};
}
const resetSettings = () => sql`DELETE FROM settings WHERE key LIKE 'models.%' OR key = ${STATE}`;

before(resetSettings);
after(async () => {
  await sql`DELETE FROM settings WHERE key LIKE 'models.%' OR key = ${STATE}`;
  await key1.close();
  await key2.close();
  await closeDb();
});

test("两把免费 key 都没额度时停在 key1，不写 DeepSeek", async () => {
  await resetSettings();
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${STATE}, ${sql.json({ resetDate: today, provider: "modelscope", retryAt: null } as never)}, 'test')`;
  const res = await rotateModel();
  assert.equal(res.action, "wait");
  assert.equal(res.provider, "modelscope");
  assert.match(String(res.reason), /不切 DeepSeek/);
  assert.equal((await rotationState()).provider, "modelscope");
  const rows = await modelSettings();
  assert.equal(rows.length, 0, "没有切到任何付费预设");
});

test("历史 DeepSeek 覆盖会被立刻清掉", async () => {
  await resetSettings();
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${`models.summarize`}, ${sql.json({ model: "deepseek-flash" } as never)}, 'test')`;
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${STATE}, ${sql.json({ resetDate: today, provider: "deepseek", retryAt: null } as never)}, 'test')`;
  const res = await rotateModel();
  assert.equal(res.action, "drop-paid");
  assert.equal(res.provider, "modelscope");
  assert.equal((await rotationState()).provider, "modelscope");
  const rows = await modelSettings();
  assert.ok(rows.every((r) => r.value?.model !== "deepseek-flash"), "不再留下 DeepSeek 覆盖");
});
