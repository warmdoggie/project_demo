const { ProxyAgent } = require("undici");
const { parseJsonContent } = require("./promptContractRunner");
const { classifyPromptProviderFailure, selectPromptFetch } = require("./openaiCompatibleTemuPromptAgent");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { assertLocalProxyAvailable, classifyTransportError } = require("../providers/providerTransport");

const SYNTHESIS_POLICY = [
  "Return one JSON value only, without Markdown or commentary.",
  "Synthesize only from the supplied visual-research observations and evidence citations.",
  "Do not infer commercial performance or expose provider, credential, or private storage data."
].join(" ");

function endpoint(baseUrl, requestPath = "/chat/completions") {
  return `${String(baseUrl || "").replace(/\/$/, "")}/${String(requestPath).replace(/^\//, "")}`;
}

function providerError(message, details) {
  const error = new Error(message);
  Object.assign(error, details);
  return error;
}

function safeFailureCategory(value) {
  if (value === "validation") return "invalid_request";
  if (value === "upstream") return "provider";
  if (value === "proxy_unavailable") return "unavailable";
  return value || "unknown";
}

function createVisualResearchSynthesisTransport({
  fetchImpl,
  proxyPreflight = assertLocalProxyAvailable,
  dispatcherFactory = (proxyUrl) => new ProxyAgent(proxyUrl)
} = {}) {
  async function requestStructuredText({ task, providerConfig } = {}) {
    const config = providerConfig || assertPromptRoleReady("visual_analyzer");
    const provider = String(config.provider || "openai-compatible").trim().toLowerCase();
    const requestFetch = fetchImpl || config.fetchImpl || selectPromptFetch(config);
    const startedAt = Date.now();
    let response;
    try {
      await proxyPreflight(config.proxyUrl);
      const dispatcher = String(config.proxyUrl || "").trim()
        ? (config.dispatcherFactory || dispatcherFactory)(config.proxyUrl)
        : undefined;
      response = await requestFetch(endpoint(config.baseUrl, config.path), {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: config.model,
          stream: false,
          temperature: 0,
          max_tokens: Number(config.maxTokens || process.env.PROMPT_AGENT_MAX_TOKENS || 4000),
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: SYNTHESIS_POLICY },
            { role: "user", content: JSON.stringify(task) }
          ]
        }),
        signal: AbortSignal.timeout(Number(config.timeoutMs || process.env.PROMPT_AGENT_TIMEOUT_MS || 120000)),
        dispatcher
      });
    } catch (error) {
      const diagnostic = classifyTransportError(error, { proxyUrl: config.proxyUrl });
      throw providerError("Visual research synthesis request failed", {
        category: safeFailureCategory(diagnostic.failureCategory),
        retryable: diagnostic.retryable,
        provider,
        model: config.model
      });
    }

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const providerMessage = payload?.error?.message || payload?.data?.error?.message || `Provider returned ${response.status}`;
      const classified = classifyPromptProviderFailure(response.status, providerMessage);
      throw providerError("Visual research synthesis provider rejected the request", {
        category: safeFailureCategory(classified.failureCategory),
        retryable: response.status === 429 || response.status >= 500,
        provider,
        model: config.model
      });
    }
    const data = payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data) ? payload.data : payload;
    const choice = data?.choices?.[0];
    if (!choice || choice.finish_reason !== "stop") {
      throw providerError("Visual research synthesis response was incomplete", {
        category: "invalid_response",
        retryable: true,
        provider,
        model: config.model
      });
    }
    try {
      return {
        data: parseJsonContent(choice.message?.content),
        meta: {
          provider,
          requestedModel: config.model,
          resolvedModel: data?.model || config.model,
          latencyMs: Date.now() - startedAt
        }
      };
    } catch {
      throw providerError("Visual research synthesis response was invalid", {
        category: "invalid_response",
        retryable: true,
        provider,
        model: config.model
      });
    }
  }

  return { requestStructuredText };
}

const defaultTransport = createVisualResearchSynthesisTransport();

module.exports = {
  SYNTHESIS_POLICY,
  createVisualResearchSynthesisTransport,
  requestStructuredText: defaultTransport.requestStructuredText
};
