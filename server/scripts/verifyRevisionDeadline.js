const assert = require("assert/strict");
const {
  revisionDeadlineAt,
  revisionBudgetExpired,
  revisionTimeoutError
} = require("../services/revisionDeadline");

const startedAt = "2026-08-13T00:00:00.000Z";
const deadline = revisionDeadlineAt(startedAt);
assert.equal(deadline, "2026-08-13T00:10:00.000Z");
assert.equal(revisionBudgetExpired({ revisionDeadlineAt: deadline }, Date.parse(deadline) - 1), false);
assert.equal(revisionBudgetExpired({ revisionDeadlineAt: deadline }, Date.parse(deadline)), true);
assert.equal(revisionBudgetExpired({}, Date.parse(deadline) + 1), false);
const error = revisionTimeoutError();
assert.equal(error.failureCategory, "timeout");
assert.equal(error.message, "修改超时（已等待10分钟），请重试");
console.log(JSON.stringify({ ok: true, cases: 5 }, null, 2));
