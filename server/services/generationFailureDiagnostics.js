// This module defines the only failure details that may cross from a Provider into persisted job and audit data.
// Keep it deliberately small so raw upstream payloads and credentials cannot be stored by accident.
function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function redactMessage(value) {
  // Provider errors can echo request headers or configuration. Persist a useful summary, never an authorization value.
  return normalizeString(value)
    .replace(/Bearer\s+\S+/gi, "[REDACTED_AUTHORIZATION]")
    .replace(/(api[_-]?key|authorization|token|secret)\s*[:=]\s*[^,\s]+/gi, "$1=[REDACTED]")
    .slice(0, 1000);
}

function failureCategory(error, statusCode) {
  // A Provider may supply a category; otherwise derive one stable, user-actionable category from the transport error.
  if (normalizeString(error?.failureCategory)) return normalizeString(error.failureCategory);
  if (statusCode === 400 || statusCode === 422) return "validation";
  if (statusCode === 401 || statusCode === 402 || statusCode === 403) return "authentication";
  if (statusCode === 429) return "rate_limit";
  if (statusCode >= 500) return "upstream";
  if (/timed? out|timeout/i.test(error?.message || "")) return "timeout";
  if (/before secure TLS connection was established/i.test(error?.cause?.message || error?.message || "")) {
    return "pre_tls_network";
  }
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo|ECONNRESET|socket disconnected|TLS|network|fetch failed/i.test(error?.message || "")) return "network";
  return "unknown";
}

function createFailureDiagnostic(error, context = {}) {
  const statusCode = Number(error?.statusCode || error?.status) || undefined;
  const upstreamTaskId = normalizeString(error?.upstreamTaskId);
  const providerStatus = normalizeString(error?.providerStatus);
  const diagnostic = {
    provider: normalizeString(error?.provider || context.provider) || "unknown",
    model: normalizeString(error?.model || context.model),
    failureCategory: failureCategory(error, statusCode),
    errorMessage: redactMessage(error?.message || String(error || "Generation failed")) || "Generation failed"
  };

  // Optional upstream fields are omitted rather than fabricated, so missing data remains distinguishable from real values.
  if (statusCode) diagnostic.statusCode = statusCode;
  if (upstreamTaskId) diagnostic.upstreamTaskId = upstreamTaskId;
  if (providerStatus) diagnostic.providerStatus = providerStatus;
  if (["reference_upload", "generation_submit", "task_status", "image_download"].includes(error?.requestStage)) diagnostic.requestStage = error.requestStage;
  if (/^[A-Z0-9_]{1,64}$/.test(error?.transportCode || "")) diagnostic.transportCode = error.transportCode;
  if (Number.isFinite(context.elapsedMs)) diagnostic.elapsedMs = Math.max(0, Math.round(context.elapsedMs));
  if (error?.code === "FINAL_REQUEST_REJECTED" && Array.isArray(error?.details?.checks)) {
    diagnostic.errorCode = "FINAL_REQUEST_REJECTED";
    diagnostic.details = {
      checks: error.details.checks.map((check) => ({
        check: normalizeString(check?.check),
        passed: false,
        expected: check?.expected,
        actual: check?.actual
      }))
    };
  }
  return diagnostic;
}

module.exports = {
  createFailureDiagnostic
};
