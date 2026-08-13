const REVISION_BUDGET_MS = 10 * 60 * 1000;

function revisionDeadlineAt(startedAt, budgetMs = REVISION_BUDGET_MS) {
  return new Date(Date.parse(startedAt) + budgetMs).toISOString();
}

function revisionBudgetExpired(job = {}, slot = {}, nowMs = Date.now()) {
  const startedAtMs = Date.parse(slot.startedAt || "");
  const budgetMs = Number(job.revisionBudgetMs);
  return Number.isFinite(startedAtMs) && Number.isFinite(budgetMs) && budgetMs > 0
    && nowMs >= startedAtMs + budgetMs;
}

function revisionTimeoutError() {
  return Object.assign(new Error("修改超时（已等待10分钟），请重试"), {
    failureCategory: "timeout",
    providerStatus: "timeout"
  });
}

module.exports = {
  REVISION_BUDGET_MS,
  revisionDeadlineAt,
  revisionBudgetExpired,
  revisionTimeoutError
};
