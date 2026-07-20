const crypto = require("crypto");

function rawText(value) {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value ?? null);
  } catch (error) {
    return String(value ?? "");
  }
}

function sanitizeResponsePreview(raw, maxChars) {
  const configured = maxChars ?? process.env.PROMPT_RESPONSE_PREVIEW_MAX_CHARS ?? 4000;
  const limit = Number.isFinite(Number(configured)) ? Math.min(4000, Math.max(0, Number(configured))) : 4000;
  return rawText(raw)
    .replace(/Bearer\s+[^\s"',}]+/gi, "Bearer [REDACTED]")
    .replace(/("?(?:api[_-]?key|authorization|access[_-]?token|token|secret)"?\s*[:=]\s*")[^"]*/gi, "$1[REDACTED]")
    .replace(/((?:api[_-]?key|authorization|access[_-]?token|token|secret)\s*[:=]\s*)[^,\s}]+/gi, "$1[REDACTED]")
    .replace(/data:image\/[a-z0-9.+-]+;base64,(?:[A-Za-z0-9+/=](?:\s|\\[nrt]|\\u00(?:09|0a|0d))*)+/gi, "[REDACTED_IMAGE_DATA]")
    .replace(/[A-Za-z0-9+/]{256,}={0,2}/g, "[REDACTED_BASE64_DATA]")
    .slice(0, limit);
}

function hashRawResponse(raw) {
  return crypto.createHash("sha256").update(rawText(raw)).digest("hex");
}

function responseKeys(raw) {
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? Object.keys(parsed).slice(0, 100) : [];
  } catch (error) {
    return [];
  }
}

function safeIssue(issue) {
  if (!issue || typeof issue !== "object") return null;
  const field = String(issue.field || "").slice(0, 300);
  const issueType = String(issue.issueType || "invalid_value").slice(0, 80);
  if (!field) return null;
  const result = { field, issueType };
  if (issue.expected !== undefined) result.expected = sanitizeResponsePreview(issue.expected, 300);
  if (issue.actual !== undefined) result.actual = sanitizeResponsePreview(issue.actual, 300);
  return result;
}

function validationIssues(error) {
  const details = error?.details && typeof error.details === "object" ? error.details : {};
  if (Array.isArray(details.issues)) return details.issues.map(safeIssue).filter(Boolean).slice(0, 100);
  const base = String(details.field || "").replace(/\.$/, "");
  const issues = [];
  for (const field of Array.isArray(details.missing) ? details.missing : []) {
    issues.push({ field: base ? `${base}.${field}` : String(field), issueType: "missing" });
  }
  for (const field of Array.isArray(details.unknown) ? details.unknown : []) {
    issues.push({ field: base ? `${base}.${field}` : String(field), issueType: "unknown" });
  }
  if (!issues.length && base) issues.push({ field: base, issueType: "invalid_value" });
  return issues.slice(0, 100);
}

function category(error, statusCode) {
  if (error?.failureCategory) return String(error.failureCategory);
  if (error?.code === "VALIDATION_ERROR" || error?.code === "INVALID_JSON" || statusCode === 400 || statusCode === 422) return "validation";
  if ([401, 402, 403].includes(statusCode)) return "authentication";
  if (statusCode === 429) return "rate_limit";
  if (statusCode >= 500) return "upstream";
  if (/timed? out|abort/i.test(error?.message || "")) return "timeout";
  if (/ENOTFOUND|EAI_AGAIN|ECONNRESET|fetch failed|network|TLS/i.test(error?.message || "")) return "network";
  return "unknown";
}

function createPromptFailureDiagnostic(error, context = {}) {
  const statusCode = Number(error?.statusCode || error?.status) || undefined;
  const diagnostic = {
    stage: String(context.stage || "unknown").slice(0, 100),
    provider: String(error?.provider || context.provider || "unknown").slice(0, 100),
    model: String(error?.model || context.model || "unknown").slice(0, 200),
    failureCategory: category(error, statusCode),
    errorCode: String(error?.code || "PROMPT_MODEL_FAILED").slice(0, 100),
    errorMessage: sanitizeResponsePreview(error?.message || "Prompt model failed", 1000),
    validationIssues: validationIssues(error)
  };
  if (statusCode) diagnostic.statusCode = statusCode;
  const providerRequestId = error?.providerRequestId || context.providerRequestId;
  if (providerRequestId) diagnostic.providerRequestId = String(providerRequestId).slice(0, 200);
  if (context.rawResponse !== undefined) {
    diagnostic.responsePreview = sanitizeResponsePreview(context.rawResponse, context.maxPreviewChars);
    diagnostic.responseHash = hashRawResponse(context.rawResponse);
    diagnostic.responseKeys = responseKeys(context.rawResponse);
  }
  return diagnostic;
}

module.exports = {
  createPromptFailureDiagnostic,
  hashRawResponse,
  responseKeys,
  sanitizeResponsePreview,
  validationIssues
};
