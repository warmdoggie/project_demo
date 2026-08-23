const GENERATION_TIMEOUT_MS = 300000;
const ACCEPTED_GENERATION_TIMEOUT_MS = 30 * 60 * 1000;

function acceptedGenerationTimeoutMs() {
  const configured = Number(process.env.APIMART_TASK_RECOVERY_WINDOW_MS);
  return Number.isFinite(configured) && configured > 0 ? configured : ACCEPTED_GENERATION_TIMEOUT_MS;
}

function generationDeadlineTime(slot = {}) {
  const startedAt = Date.parse(slot.startedAt || "");
  if (!Number.isFinite(startedAt)) return Number.NaN;
  return startedAt + (String(slot.upstreamTaskId || "").trim()
    ? acceptedGenerationTimeoutMs()
    : GENERATION_TIMEOUT_MS);
}

function isGenerationSlow(slot, nowMs = Date.now()) {
  const startedAt = Date.parse(slot?.startedAt || "");
  return Boolean(String(slot?.upstreamTaskId || "").trim())
    && Number.isFinite(startedAt)
    && nowMs >= startedAt + GENERATION_TIMEOUT_MS;
}

function isGenerationExpired(slot, nowMs = Date.now()) {
  const deadlineMs = generationDeadlineTime(slot);
  return Number.isFinite(deadlineMs) && nowMs >= deadlineMs;
}

function generationTimeoutError() {
  return Object.assign(new Error("生成超过 5 分钟，请重试"), {
    failureCategory: "timeout",
    providerStatus: "timeout"
  });
}

module.exports = {
  ACCEPTED_GENERATION_TIMEOUT_MS,
  GENERATION_TIMEOUT_MS,
  generationDeadlineTime,
  isGenerationExpired,
  isGenerationSlow,
  generationTimeoutError
};
