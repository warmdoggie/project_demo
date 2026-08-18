const GENERATION_TIMEOUT_MS = 180000;

function generationDeadlineTime(slot = {}) {
  const startedAt = Date.parse(slot.startedAt || "");
  return Number.isFinite(startedAt) ? startedAt + GENERATION_TIMEOUT_MS : Number.NaN;
}

function isGenerationExpired(slot, nowMs = Date.now()) {
  const deadlineMs = generationDeadlineTime(slot);
  return Number.isFinite(deadlineMs) && nowMs >= deadlineMs;
}

function generationTimeoutError() {
  return Object.assign(new Error("生成超过 3 分钟，请重试"), {
    failureCategory: "timeout",
    providerStatus: "timeout"
  });
}

module.exports = {
  GENERATION_TIMEOUT_MS,
  generationDeadlineTime,
  isGenerationExpired,
  generationTimeoutError
};
