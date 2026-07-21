const { assertPromptAgentReady } = require("../config/providerReadiness");
const { ProxyAgent } = require("undici");
const { classifyPromptProviderFailure, planSlotsWithConfig, selectPromptFetch } = require("../agents/apimartTemuPromptAgent");
const { buildFactRegistry } = require("../services/promptFactRegistry");
const { hashRawResponse, sanitizeResponsePreview } = require("../services/promptModelDiagnostics");

function endpoint(baseUrl, requestPath) {
  return `${String(baseUrl).replace(/\/$/, "")}/${String(requestPath || "/chat/completions").replace(/^\//, "")}`;
}

function config() {
  return {
    baseUrl: process.env.PROMPT_AGENT_BASE_URL,
    apiKey: process.env.PROMPT_AGENT_API_KEY,
    model: process.env.CREATIVE_PLANNER_MODEL,
    path: process.env.PROMPT_AGENT_PATH || "/chat/completions",
    timeoutMs: process.env.PROMPT_AGENT_TIMEOUT_MS || 120000,
    temperature: process.env.PROMPT_AGENT_TEMPERATURE || 0.3,
    maxTokens: process.env.PROMPT_AGENT_MAX_TOKENS || 4000,
    proxyUrl: process.env.PROMPT_AGENT_PROXY_URL || process.env.APIMART_PROXY_URL
  };
}

async function preflight(options) {
  const startedAt = Date.now();
  const response = await selectPromptFetch(options)(endpoint(options.baseUrl, options.path), {
    method: "POST",
    headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: options.model,
      stream: false,
      temperature: 0,
      max_tokens: 32,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "Return strict JSON only." },
        { role: "user", content: "Return exactly {\"ok\":true}." }
      ]
    }),
    signal: AbortSignal.timeout(Number(options.timeoutMs)),
    dispatcher: options.proxyUrl ? new ProxyAgent(options.proxyUrl) : undefined
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const message = payload?.error?.message || payload?.data?.error?.message || `HTTP ${response.status}`;
    const classification = classifyPromptProviderFailure(response.status, message);
    const error = new Error(`${classification.code}: prompt provider preflight failed`);
    error.code = classification.code;
    throw error;
  }
  const data = payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data) ? payload.data : payload;
  if (!data?.choices?.[0]?.message?.content) throw new Error("INVALID_RESPONSE: prompt provider returned no content");
  const rawContent = String(data.choices[0].message.content);
  return {
    ok: true,
    mode: "preflight",
    provider: "apimart",
    requestedModel: options.model,
    resolvedModel: data.model || options.model,
    providerLatencyMs: Date.now() - startedAt,
    usageAvailable: Boolean(data.usage),
    contractVersion: null,
    attemptCount: 1,
    responseHash: hashRawResponse(rawContent)
  };
}

async function plannerSmoke(options) {
  const facts = { productName: "Generic Lip Gloss", brand: "FRAME TEST", packageText: ["FRAME TEST"], sourceAssetIds: ["live_test_asset"], skus: [] };
  const result = await planSlotsWithConfig({
    facts,
    factRegistry: buildFactRegistry(facts),
    standardAssets: [{ id: "live_test_asset" }],
    slots: [
      { id: "hero", title: "Hero image", description: "Plan a clean ecommerce hero composition" },
      { id: "usage_scene", title: "Usage scene", description: "Plan a restrained ecommerce usage scene" }
    ],
    visualStyle: "clean neutral commercial beauty"
  }, options);
  return {
    ok: true,
    mode: "planner",
    provider: result.meta.provider,
    requestedModel: result.meta.requestedModel,
    resolvedModel: result.meta.resolvedModel,
    providerLatencyMs: result.meta.providerLatencyMs,
    usageAvailable: result.meta.usage.available,
    contractVersion: result.meta.contractVersion,
    attemptCount: result.meta.attempts?.length || 1,
    responseHash: result.meta.attempts?.at(-1)?.responseHash || null,
    itemCount: result.items.length,
    validationStatus: "passed"
  };
}

async function main() {
  require("../config/env");
  const readiness = assertPromptAgentReady();
  if (readiness.provider !== "apimart") throw new Error("PROMPT_AGENT_PROVIDER must be apimart for live verification");
  const mode = String(process.env.PROMPT_AGENT_LIVE_MODE || "preflight").trim().toLowerCase();
  const report = mode === "planner" ? await plannerSmoke(config()) : await preflight(config());
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({
    ok: false,
    code: error.code || "LIVE_PREFLIGHT_FAILED",
    failureCategory: error.failureCategory || "unknown",
    message: sanitizeResponsePreview(error.message || "Live preflight failed", 200)
  }, null, 2));
  process.exit(1);
});
