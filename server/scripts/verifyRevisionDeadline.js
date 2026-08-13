const assert = require("assert/strict");
const {
  revisionDeadlineAt,
  revisionBudgetExpired,
  revisionTimeoutError
} = require("../services/revisionDeadline");

const startedAt = "2026-08-13T00:00:00.000Z";
const deadline = revisionDeadlineAt(startedAt);
assert.equal(deadline, "2026-08-13T00:10:00.000Z");
const revisionJob = { revisionBudgetMs: 600000 };
const revisionSlot = { startedAt };
assert.equal(revisionBudgetExpired(revisionJob, revisionSlot, Date.parse(deadline) - 1), false);
assert.equal(revisionBudgetExpired(revisionJob, revisionSlot, Date.parse(deadline)), true);
assert.equal(revisionBudgetExpired(revisionJob, {}, Date.parse(deadline) + 1), false);
const error = revisionTimeoutError();
assert.equal(error.failureCategory, "timeout");
assert.equal(error.message, "修改超时（已等待10分钟），请重试");
console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
