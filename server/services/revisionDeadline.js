const REVISION_BUDGET_MS = 10 * 60 * 1000;

function revisionDeadlineAt(startedAt, budgetMs = REVISION_BUDGET_MS) {
  return new Date(Date.parse(startedAt) + budgetMs).toISOString();
}

function revisionBudgetExpired(job = {}, nowMs = Date.now()) {
  const deadlineMs = Date.parse(job.revisionDeadlineAt || "");
  return Number.isFinite(deadlineMs) && nowMs >= deadlineMs;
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
