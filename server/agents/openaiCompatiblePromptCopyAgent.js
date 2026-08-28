const { ProxyAgent } = require("undici");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { createHttpError } = require("../utils/errors");
const { assertLocalProxyAvailable, classifyTransportError } = require("../providers/providerTransport");
const { classifyPromptProviderFailure, selectPromptFetch } = require("./openaiCompatibleTemuPromptAgent");
const { contractInstruction } = require("./promptResponseContracts");
const { runPromptContract } = require("./promptContractRunner");

const SYSTEM_POLICY = [
  "Return strict JSON only.",
  "Produce one short English visual headline candidate per supplied claim.",
  "Slots are context only: never produce one suggestion per slot, and return exactly claims.length items in claim order.",
  "Do not add facts, numbers, durations, comparisons, certifications, medical language, or performance intensity absent from the exact source claim.",
  "Suggestions remain unapproved until the user explicitly approves them."
].join(" ");

const RISK_TERMS = Object.freeze([
  "best", "better", "clinically", "clinical", "cure", "dermatologist", "heal", "leading", "medical", "more", "most", "proven", "superior", "therapeutic"
]);

function fail(message, details) {
  throw createHttpError(400, "VALIDATION_ERROR", message, details);
}

function exactKeys(value, allowed, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${field} must be an object`, { field });
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  const missing = allowed.filter((key) => !(key in value));
  if (unknown.length || missing.length) {
    const issues = [
      ...missing.map((key) => ({ field: `${field}.${key}`, issueType: "missing" })),
      ...unknown.map((key) => ({ field: `${field}.${key}`, issueType: "unknown" }))
    ];
    fail(`${field} has an invalid schema`, { field, unknown, missing, issues });
  }
}

function text(value, field) {
  if (typeof value !== "string" || !value.trim()) fail(`${field} must be a non-empty string`, { field });
  return value.trim();
}

function validateCopySuggestions(value, claims = []) {
  exactKeys(value, ["items"], "copySuggestions");
  if (!Array.isArray(value.items) || value.items.length !== claims.length) {
    fail("Copy suggestions must contain exactly one item per claim", {
      expected: claims.length,
      received: value.items?.length,
      issues: [{ field: "copySuggestions.items", issueType: "cardinality" }]
    });
  }
  const copyIds = new Set();
  const items = value.items.map((item, index) => {
    const field = `copySuggestions.items[${index}]`;
    exactKeys(item, ["claimId", "copyId", "text"], field);
    const expectedClaim = claims[index];
    const claimId = text(item.claimId, `${field}.claimId`);
    if (claimId !== expectedClaim?.claimId) fail("Copy suggestion claim order or identity does not match", { expected: expectedClaim?.claimId, received: claimId });
    const copyId = text(item.copyId, `${field}.copyId`);
    if (copyIds.has(copyId)) fail("Copy suggestion ids must be unique", { copyId });
    copyIds.add(copyId);
    const copy = text(item.text, `${field}.text`);
    const rawSource = String(expectedClaim?.value || "").trim();
    const exactNumericSource = copy === rawSource
      && /^[\x00-\x7F]+$/.test(rawSource)
      && /\d/.test(rawSource)
      && !/[A-Za-z]/.test(rawSource);
    if (!/^[\x00-\x7F]+$/.test(copy) || (!/[A-Za-z]/.test(copy) && !exactNumericSource)) {
      fail("Copy suggestion must be English-only ASCII text", {
        claimId,
        repairable: true,
        issues: [{ field: `${field}.text`, issueType: "language", expected: "English-only ASCII text", actual: copy }]
      });
    }
    if (copy.split(/\s+/).length > 8) fail("Copy suggestion exceeds eight words", { claimId });
    const source = rawSource.toLowerCase();
    const normalizedCopy = copy.toLowerCase();
    const addedRiskTerms = RISK_TERMS.filter((term) => new RegExp(`\\b${term}\\b`, "i").test(normalizedCopy) && !new RegExp(`\\b${term}\\b`, "i").test(source));
    if (addedRiskTerms.length) fail("Copy suggestion adds unsupported regulated or comparative language", { claimId, addedRiskTerms });
    const sourceDigits = new Set(source.match(/\d+/g) || []);
    const addedDigits = (normalizedCopy.match(/\d+/g) || []).filter((digits) => !sourceDigits.has(digits));
    if (addedDigits.length) fail("Copy suggestion adds unsupported numbers", { claimId, addedDigits });
    return { claimId, copyId, text: copy };
  });
  return { items };
}

function endpoint(baseUrl, requestPath = "/chat/completions") {
  return `${String(baseUrl || "").replace(/\/$/, "")}/${String(requestPath).replace(/^\//, "")}`;
}

function providerError(message, details) {
  const error = new Error(message);
  Object.assign(error, details);
  return error;
}

async function suggestCopiesWithConfig(input, config) {
  const provider = String(config.provider || "openai-compatible").trim().toLowerCase();
  const claims = Array.isArray(input?.claims) ? input.claims : [];
  const fetchImpl = config.fetchImpl || selectPromptFetch(config);
  const contractName = "copy_suggestions";
  const providerMetas = [];

  async function requestCompletion(messages) {
    const startedAt = Date.now();
    let response;
    try {
      await (config.proxyPreflight || assertLocalProxyAvailable)(config.proxyUrl);
      const dispatcher = String(config.proxyUrl || "").trim()
        ? (config.dispatcherFactory ? config.dispatcherFactory(config.proxyUrl) : new ProxyAgent(config.proxyUrl))
        : undefined;
      response = await fetchImpl(endpoint(config.baseUrl, config.path), {
        method: "POST",
        headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: config.model,
          stream: false,
          temperature: 0.2,
          max_tokens: Number(config.maxTokens || 1200),
          response_format: { type: "json_object" },
          messages
        }),
        signal: AbortSignal.timeout(Number(config.timeoutMs || 120000)),
        dispatcher
      });
    } catch (error) {
      const diagnostic = classifyTransportError(error, { proxyUrl: config.proxyUrl });
      throw providerError(`Prompt copy request failed: ${diagnostic.userMessage}`, {
        provider, model: config.model, failureCategory: diagnostic.failureCategory, providerLatencyMs: Date.now() - startedAt
      });
    }
    const payload = await response.json().catch(() => null);
    const providerRequestId = response.headers?.get?.("x-request-id") || payload?.request_id || payload?.data?.request_id || null;
    if (!response.ok) {
      const message = payload?.error?.message || payload?.data?.error?.message || `Prompt copy agent returned ${response.status}`;
      throw providerError(message, {
        provider, model: config.model, statusCode: response.status, providerRequestId, providerLatencyMs: Date.now() - startedAt,
        ...classifyPromptProviderFailure(response.status, message)
      });
    }
    const data = payload?.data && typeof payload.data === "object" && !Array.isArray(payload.data) ? payload.data : payload;
    const choice = data?.choices?.[0];
    if (!choice || choice.finish_reason !== "stop") {
      throw providerError("Prompt copy response was incomplete", {
        provider, model: config.model, code: "INCOMPLETE_RESPONSE",
        failureCategory: "invalid_response", finishReason: choice?.finish_reason || null, providerRequestId, providerLatencyMs: Date.now() - startedAt
      });
    }
    const meta = {
      provider, requestedModel: config.model, resolvedModel: data?.model || config.model,
      providerLatencyMs: Date.now() - startedAt, finishReason: choice.finish_reason, providerRequestId
    };
    providerMetas.push(meta);
    return { rawContent: String(choice.message?.content || ""), meta };
  }

  const first = await requestCompletion([
    { role: "system", content: `${SYSTEM_POLICY} ${contractInstruction(contractName)}` },
    { role: "user", content: JSON.stringify({ claims: claims.map(({ claimId, value }) => ({ claimId, value })), slots: input.slots || [] }) }
  ]);
  let contracted;
  try {
    contracted = await runPromptContract({
      contractName,
      rawContent: first.rawContent,
      validate: (value) => validateCopySuggestions(value, claims),
      repair: async ({ rawResponse, issues, contractInstruction: instruction }) => {
        const languageRepair = issues.some((issue) => issue.issueType === "language");
        const repairPolicy = languageRepair
          ? "Rewrite only the listed suggestion text as short English-only ASCII copy. Preserve claimId, copyId, claim order, and source-claim meaning."
          : "Repair JSON structure only; do not add or rewrite claims.";
        const repaired = await requestCompletion([
          { role: "system", content: `${SYSTEM_POLICY} ${repairPolicy} ${instruction}` },
          {
            role: "user",
            content: JSON.stringify({
              rawResponse,
              issues,
              expectedItemCount: claims.length,
              expectedClaims: claims.map(({ claimId, value }) => ({ claimId, value }))
            })
          }
        ]);
        return repaired.rawContent;
      }
    });
  } catch (error) {
    error.provider = error.provider || provider;
    error.model = error.model || config.model;
    error.providerRequestId = error.providerRequestId || providerMetas.at(-1)?.providerRequestId || null;
    error.promptAttempts = (error.promptAttempts || []).map((attempt, index) => ({
      ...attempt,
      providerRequestId: providerMetas[index]?.providerRequestId || attempt.providerRequestId || null,
      providerLatencyMs: providerMetas[index]?.providerLatencyMs ?? attempt.providerLatencyMs ?? null
    }));
    throw error;
  }
  const latestMeta = providerMetas.at(-1) || first.meta;
  return {
    ...contracted.data,
    meta: {
      ...latestMeta,
      providerLatencyMs: providerMetas.reduce((total, item) => total + item.providerLatencyMs, 0),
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

function suggestCopies(input) {
  const config = assertPromptRoleReady("copy_agent");
  return suggestCopiesWithConfig(input, {
    ...config,
    timeoutMs: process.env.PROMPT_AGENT_TIMEOUT_MS,
    maxTokens: process.env.PROMPT_AGENT_MAX_TOKENS
  });
}

module.exports = { RISK_TERMS, SYSTEM_POLICY, suggestCopies, suggestCopiesWithConfig, validateCopySuggestions };
