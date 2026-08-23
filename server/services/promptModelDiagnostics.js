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
  let source = rawText(raw);
  let structuredSanitized = false;
  if (raw && typeof raw === "object") {
    source = rawText(sanitizeStructuredValue(raw));
    structuredSanitized = true;
  }
  if (typeof raw === "string" && /^[\s]*[\[{]/.test(raw)) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        source = rawText(sanitizeStructuredValue(parsed));
        structuredSanitized = true;
      }
    } catch (error) {
      // Malformed Provider text continues through the free-text redaction rules below.
    }
  }
  if (!structuredSanitized) {
    source = source.replace(/(\b[A-Za-z0-9_-]*prompt[A-Za-z0-9_-]*["']?\s*[:=]\s*)[^\r\n]+/gi, "$1[REDACTED]");
  }
  return source
    .replace(/(authorization\s*[:=]\s*["']?)(?:Bearer|Basic|ApiKey)\s+[^\s"',}\]]+/gi, "$1[REDACTED]")
    .replace(/\b(?:Bearer|Basic|ApiKey)\s+[A-Za-z0-9._~+/=-]+/gi, "[REDACTED_AUTHORIZATION]")
    .replace(/\b(?:Digest|AWS4-HMAC-SHA256)\s+[^\r\n]+/gi, "[REDACTED_AUTHORIZATION]")
    .replace(/(https?:\/\/)[^/\s:@]+:[^@\s/]+@/gi, "$1[REDACTED]@")
    .replace(/([?&](?:X-Amz-(?:Credential|Signature|Security-Token)|OSSAccessKeyId|Signature|Credential|AccessKeyId)=)[^&#\s"']+/gi, "$1[REDACTED]")
    .replace(/((?:credential|ossaccesskeyid|accesskeyid)\s*[:=]\s*)[^,;\s}"']+/gi, "$1[REDACTED]")
    .replace(/https?:\/\/[^\s"'<>()]+/gi, (url) => (/\.(?:png|jpe?g|webp|gif|avif)(?:[?#]|$)/i.test(url)
      || /[?&](?:X-Amz-(?:Credential|Signature|Security-Token)|OSSAccessKeyId|Signature|Credential|AccessKeyId)=/i.test(url)
      ? "[REDACTED_URL]" : url))
    .replace(/(^|\n)(\s*prompt\s*[:=]\s*)[^\r\n]+/gim, "$1$2[REDACTED]")
    .replace(/Bearer\s+[^\s"',}]+/gi, "Bearer [REDACTED]")
    .replace(/("?(?:api[_-]?key|authorization|access[_-]?token|token|secret|password|cookie|set[_-]?cookie|prompt|image(?:[_-]?(?:bytes|base64|data(?:[_-]?url)?))?|base64|blob)"?\s*[:=]\s*")[^"]*/gi, "$1[REDACTED]")
    .replace(/((?<!["'])\b(?:authorization|proxy[_-]?authorization|cookie|set[_-]?cookie|password|image(?:[_-]?(?:bytes|base64|data(?:[_-]?url)?))?|base64|blob)\s*[:=]\s*)[^\r\n]+/gi, "$1[REDACTED]")
    .replace(/((?:api[_-]?key|authorization|access[_-]?token|token|secret|prompt)\s*[:=]\s*)[^,\s}]+/gi, "$1[REDACTED]")
    .replace(/data:image\/[a-z0-9.+-]+;base64,(?:[A-Za-z0-9+/=](?:\s|\\[nrt]|\\u00(?:09|0a|0d))*)+/gi, "[REDACTED_IMAGE_DATA]")
    .replace(/[A-Za-z0-9+/]{256,}={0,2}/g, "[REDACTED_BASE64_DATA]")
    .slice(0, limit);
}

function sanitizeStructuredValue(value, key = "", seen = new WeakSet()) {
  const sensitiveKey = /(?:authorization|api[_-]?key|access[_-]?token|token|secret|password|cookie|prompt)/i.test(key);
  const imageKey = /(?:image|base64|data[_-]?url|bytes|blob)/i.test(key);
  if (sensitiveKey) return "[REDACTED]";
  if (imageKey && value !== null && value !== undefined) {
    return Array.isArray(value) ? value.map(() => "[REDACTED_IMAGE_DATA]") : "[REDACTED_IMAGE_DATA]";
  }
  if (!value || typeof value !== "object") {
    if (typeof value !== "string") return value;
    if (/^https?:\/\//i.test(value) && (/[?&](?:X-Amz-(?:Credential|Signature|Security-Token)|OSSAccessKeyId|Signature|Credential|AccessKeyId)=/i.test(value)
      || /\.(?:png|jpe?g|webp|gif|avif)(?:[?#]|$)/i.test(value))) return "[REDACTED_IMAGE_URL]";
    return sanitizeResponsePreview(value, 4000);
  }
  if (seen.has(value)) return "[CIRCULAR]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeStructuredValue(item, key, seen));
  return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => (
    [childKey, sanitizeStructuredValue(childValue, childKey, seen)]
  )));
}

function sanitizeStructuredPreview(raw, maxChars) {
  if (!raw || typeof raw !== "object") return sanitizeResponsePreview(raw, maxChars);
  return sanitizeResponsePreview(sanitizeStructuredValue(raw), maxChars);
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
  sanitizeStructuredPreview,
  validationIssues
};
