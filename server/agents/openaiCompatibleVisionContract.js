const { ProxyAgent } = require("undici");
const { assetImageBlock } = require("../services/promptAssetContent");
const { assertLocalProxyAvailable, classifyTransportError } = require("../providers/providerTransport");
const { classifyPromptProviderFailure, selectPromptFetch } = require("./openaiCompatibleTemuPromptAgent");
const { contractInstruction } = require("./promptResponseContracts");
const { runPromptContract } = require("./promptContractRunner");
const { responseKeys } = require("../services/promptModelDiagnostics");

const MAX_PROVIDER_CALLS_PER_IMAGE = 3;

function endpoint(baseUrl, requestPath = "/chat/completions") {
  return `${String(baseUrl || "").replace(/\/$/, "")}/${String(requestPath).replace(/^\//, "")}`;
}

function providerError(message, details) {
  const error = new Error(message);
  Object.assign(error, details);
  return error;
}

function usageMeta(usage) {
  const number = (value) => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const promptTokens = number(usage?.prompt_tokens);
  const completionTokens = number(usage?.completion_tokens);
  const totalTokens = number(usage?.total_tokens);
  return { available: [promptTokens, completionTokens, totalTokens].some((value) => value !== null), promptTokens, completionTokens, totalTokens };
}

function aggregateUsage(providerMetas) {
  return providerMetas.reduce((total, meta) => {
    const current = meta.usage;
    if (!current?.available) return total;
    total.available = true;
    ["promptTokens", "completionTokens", "totalTokens"].forEach((key) => {
      if (current[key] !== null) total[key] = (total[key] ?? 0) + current[key];
    });
    return total;
  }, { available: false, promptTokens: null, completionTokens: null, totalTokens: null });
}

function safeFailureMessage(failureCategory) {
  if (failureCategory === "authentication") return "Visual analyzer authentication failed";
  if (failureCategory === "validation") return "Visual analyzer request was rejected";
  if (failureCategory === "rate_limit") return "Visual analyzer rate limit reached";
  if (failureCategory === "upstream") return "Visual analyzer provider is unavailable";
  if (failureCategory === "timeout") return "Visual analyzer request timed out";
  if (failureCategory === "network" || failureCategory === "proxy_unavailable") return "Visual analyzer network request failed";
  return "Visual analyzer request failed";
}

async function requestStructuredVision({ assets, config, contractName, contractExample, policy, task, validate }) {
  const provider = String(config.provider || "openai-compatible").trim().toLowerCase();
  if (!Array.isArray(assets) || !assets.length) {
    throw providerError("Visual analysis requires at least one asset", { code: "VALIDATION_ERROR", failureCategory: "validation" });
  }
  const imageBlocks = await Promise.all(assets.map(assetImageBlock));
  const fetchImpl = config.fetchImpl || selectPromptFetch(config);
  const providerMetas = [];
  let providerCallCount = 0;

  async function requestCompletion(messages) {
    const configuredAttempts = Number(config.transientResponseAttempts ?? process.env.PROMPT_AGENT_TRANSIENT_RESPONSE_ATTEMPTS ?? 3);
    const maxAttempts = Number.isInteger(configuredAttempts) ? Math.min(Math.max(configuredAttempts, 1), 3) : 3;
    let startedAt;
    let response;
    let payload;
    let providerRequestId;
    let data;
    let choice;
    for (let attemptNumber = 1; attemptNumber <= maxAttempts; attemptNumber += 1) {
      if (providerCallCount >= MAX_PROVIDER_CALLS_PER_IMAGE) {
        throw providerError("Visual analyzer completion budget was exhausted", {
          provider, model: config.model, code: "PROVIDER_CALL_BUDGET_EXHAUSTED",
          failureCategory: "invalid_response", providerCallCount
        });
      }
      startedAt = Date.now();
      try {
        await (config.proxyPreflight || assertLocalProxyAvailable)(config.proxyUrl);
        const dispatcher = String(config.proxyUrl || "").trim()
          ? (config.dispatcherFactory ? config.dispatcherFactory(config.proxyUrl) : new ProxyAgent(config.proxyUrl))
          : undefined;
        providerCallCount += 1;
        response = await fetchImpl(endpoint(config.baseUrl, config.path), {
          method: "POST",
          headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model: config.model,
            stream: false,
            temperature: 0,
            max_tokens: Number(config.maxTokens || 3000),
            response_format: { type: "json_object" },
            messages
          }),
          signal: AbortSignal.timeout(Number(config.timeoutMs || 120000)),
          dispatcher
        });
      } catch (error) {
        if (error?.code === "VALIDATION_ERROR") throw error;
        const diagnostic = classifyTransportError(error, { proxyUrl: config.proxyUrl });
        if (diagnostic.failureCategory === "pre_tls_network" && attemptNumber < maxAttempts) {
          const delayMs = Number(config.retryDelayMs ?? process.env.PROMPT_AGENT_RETRY_DELAY_MS ?? 500);
          await (config.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(Number.isFinite(delayMs) ? Math.max(0, delayMs) : 500);
          continue;
        }
        throw providerError(safeFailureMessage(diagnostic.failureCategory), {
          provider, model: config.model, failureCategory: diagnostic.failureCategory, providerLatencyMs: Date.now() - startedAt, providerCallCount
        });
      }

      payload = await response.json().catch(() => null);
      providerRequestId = response.headers?.get?.("x-request-id") || payload?.request_id || payload?.data?.request_id || null;
      if (!response.ok) {
        const providerMessage = payload?.error?.message || payload?.data?.error?.message || `Visual analyzer returned ${response.status}`;
        const classification = classifyPromptProviderFailure(response.status, providerMessage);
        throw providerError(safeFailureMessage(classification.failureCategory), {
          provider, model: config.model, statusCode: response.status, providerRequestId, providerLatencyMs: Date.now() - startedAt,
          providerCallCount, ...classification
        });
      }
      data = payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data) ? payload.data : payload;
      choice = data?.choices?.[0];
      if (choice || attemptNumber === maxAttempts) break;
      const delayMs = Number(config.retryDelayMs ?? process.env.PROMPT_AGENT_RETRY_DELAY_MS ?? 500);
      await (config.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(Number.isFinite(delayMs) ? Math.max(0, delayMs) : 500);
    }
    if (!choice || choice.finish_reason !== "stop") {
      throw providerError("Visual analyzer response was incomplete", {
        provider, model: config.model, code: "INCOMPLETE_RESPONSE",
        failureCategory: "invalid_response", finishReason: choice?.finish_reason || null, providerRequestId, providerLatencyMs: Date.now() - startedAt,
        providerCallCount, responseKeys: responseKeys(payload)
      });
    }
    const meta = {
      provider,
      requestedModel: config.model,
      resolvedModel: data?.model || config.model,
      providerLatencyMs: Date.now() - startedAt,
      usage: usageMeta(data?.usage),
      finishReason: choice.finish_reason,
      providerRequestId
    };
    providerMetas.push(meta);
    return { rawContent: String(choice.message?.content || ""), meta };
  }

  const first = await requestCompletion([
    { role: "system", content: `${policy} ${contractInstruction(contractName, contractExample)}` },
    { role: "user", content: [{ type: "text", text: JSON.stringify({ task, suppliedAssetIds: assets.map((asset) => asset.id) }) }, ...imageBlocks] }
  ]);
  let contracted;
  try {
    contracted = await runPromptContract({
      contractName,
      rawContent: first.rawContent,
      validate,
      repair: async ({ rawResponse, issues, contractInstruction: instruction }) => {
        const repaired = await requestCompletion([
          { role: "system", content: `${policy} Repair JSON structure only; do not add observations. ${instruction}` },
          { role: "user", content: JSON.stringify({ rawResponse, issues }) }
        ]);
        return repaired.rawContent;
      }
    });
  } catch (error) {
    error.provider = error.provider || provider;
    error.model = error.model || config.model;
    error.providerRequestId = error.providerRequestId || providerMetas.at(-1)?.providerRequestId || null;
    error.providerCallCount = error.providerCallCount || providerCallCount;
    error.promptAttempts = (error.promptAttempts || []).map((attempt, index) => ({
      ...attempt,
      providerRequestId: providerMetas[index]?.providerRequestId || attempt.providerRequestId || null,
      providerLatencyMs: providerMetas[index]?.providerLatencyMs ?? attempt.providerLatencyMs ?? null
    }));
    throw error;
  }
  const latestMeta = providerMetas.at(-1) || first.meta;
  return {
    data: contracted.data,
    meta: {
      ...latestMeta,
      providerLatencyMs: providerMetas.reduce((total, item) => total + item.providerLatencyMs, 0),
      providerCallCount,
      usage: aggregateUsage(providerMetas),
      providerRequestIds: providerMetas.map((item) => item.providerRequestId).filter(Boolean),
      contractVersion: contracted.contractVersion,
      attempts: contracted.attempts.map((attempt, index) => ({
        ...attempt,
        providerRequestId: providerMetas[index]?.providerRequestId || null,
        providerLatencyMs: providerMetas[index]?.providerLatencyMs ?? null
      }))
    }
  };
}

module.exports = { requestStructuredVision };
