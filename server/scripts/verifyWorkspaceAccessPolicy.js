const assert = require("assert/strict");
const policy = require("../services/workspaceAccessService");

const userA = { id: "user_a", role: "designer" };
const userB = { id: "user_b", role: "operator" };
const admin = { id: "user_admin", role: "admin" };

let cases = 0;

function verify(name, assertion) {
  assertion();
  cases += 1;
}

const database = {
  users: [
    { id: "user_a", name: "A User", email: "a@example.com", role: "designer" },
    { id: "user_b", name: "B User", email: "b@example.com", role: "operator" },
    { id: "user_admin", name: "Admin", email: "admin@example.com", role: "admin" }
  ],
  tasks: [
    { id: "task_a", ownerUserId: "user_a", ownershipState: "owned" },
    { id: "task_b", ownerUserId: "user_b", ownershipState: "owned" },
    { id: "task_legacy", ownerUserId: null, ownershipState: "legacy-unowned" }
  ],
  referenceAssets: [
    { id: "reference_a", ownerUserId: "user_a", ownershipState: "owned" },
    { id: "reference_b", ownerUserId: "user_b", ownershipState: "owned" },
    { id: "reference_legacy", ownerUserId: null, ownershipState: "legacy-unowned" }
  ]
};

verify("normalizes an authenticated actor", () => {
  assert.deepEqual(policy.normalizeActor({ id: " user_a ", role: " designer " }), userA);
});
verify("rejects a missing actor", () => {
  assert.throws(() => policy.normalizeActor(null), (error) => error.status === 401 && error.code === "UNAUTHORIZED");
});
verify("allows an owner to read", () => assert.equal(policy.canReadOwner(userA, "user_a"), true));
verify("allows an owner to write", () => assert.equal(policy.canWriteOwner(userA, "user_a"), true));
verify("does not normalize malformed stored owner IDs into ownership", () => {
  assert.equal(policy.canReadOwner(userA, " user_a "), false);
  assert.equal(policy.canWriteOwner(userA, " user_a "), false);
});
verify("denies a foreign user read", () => assert.equal(policy.canReadOwner(userA, "user_b"), false));
verify("denies a foreign user write", () => assert.equal(policy.canWriteOwner(userA, "user_b"), false));
verify("allows an administrator to read a foreign owner", () => assert.equal(policy.canReadOwner(admin, "user_b"), true));
verify("keeps administrator foreign access read-only", () => assert.equal(policy.canWriteOwner(admin, "user_b"), false));
verify("allows an administrator to write the administrator workspace", () => assert.equal(policy.canWriteOwner(admin, "user_admin"), true));
verify("allows an administrator to read legacy-unowned records", () => assert.equal(policy.canReadOwner(admin, null), true));
verify("denies ordinary users legacy-unowned records", () => assert.equal(policy.canReadOwner(userA, null), false));
verify("conceals a foreign owner from ordinary reads", () => {
  assert.throws(() => policy.requireOwnerRead(userA, "user_b"), (error) => error.status === 404 && error.code === "NOT_FOUND");
});
verify("reports administrator foreign writes as read-only", () => {
  assert.throws(() => policy.requireOwnerWrite(admin, "user_b"), (error) => error.status === 403 && error.code === "READ_ONLY_ADMIN_ACCESS");
});
verify("conceals ownership corruption from ordinary users", () => {
  assert.throws(() => policy.ownershipInconsistent(userA, "Asset parent task is missing"), (error) => error.status === 404 && error.code === "NOT_FOUND");
});
verify("reports a safe ownership diagnostic to administrators", () => {
  assert.throws(
    () => policy.ownershipInconsistent(admin, "Asset parent task is missing"),
    (error) => error.status === 409 && error.code === "OWNERSHIP_INCONSISTENT" && error.message === "Asset parent task is missing"
  );
});
verify("resolves task access for owner and administrator", () => {
  assert.equal(policy.findTaskForAccess(database, "task_a", userA, "read").id, "task_a");
  assert.equal(policy.findTaskForAccess(database, "task_a", admin, "read").id, "task_a");
  assert.throws(() => policy.findTaskForAccess(database, "task_b", userA, "read"), (error) => error.status === 404);
});
verify("enforces task write access", () => {
  assert.equal(policy.findTaskForAccess(database, "task_a", userA, "write").id, "task_a");
  assert.throws(() => policy.findTaskForAccess(database, "task_b", admin, "write"), (error) => error.status === 403);
});
verify("resolves reference access and missing IDs", () => {
  assert.equal(policy.findReferenceForAccess(database, "reference_a", userA, "read").id, "reference_a");
  assert.throws(() => policy.findReferenceForAccess(database, "reference_b", userA, "read"), (error) => error.status === 404);
  assert.throws(() => policy.findReferenceForAccess(database, "missing", admin, "read"), (error) => error.status === 404);
});
verify("filters root collections without leaking legacy records", () => {
  assert.deepEqual(policy.filterTasksForRead(database.tasks, userA).map((item) => item.id), ["task_a"]);
  assert.deepEqual(policy.filterReferencesForRead(database.referenceAssets, userB).map((item) => item.id), ["reference_b"]);
  assert.deepEqual(policy.filterTasksForRead(database.tasks, admin).map((item) => item.id), ["task_a", "task_b", "task_legacy"]);
});
verify("returns owner summaries only to administrators", () => {
  assert.equal(policy.ownerSummary(database, "user_a", userA), undefined);
  assert.deepEqual(policy.ownerSummary(database, "user_a", admin), {
    id: "user_a",
    name: "A User",
    email: "a@example.com"
  });
  assert.deepEqual(policy.ownerSummary(database, null, admin), {
    id: null,
    name: "Legacy unowned",
    email: ""
  });
});

assert.equal(cases, 21);
console.log(JSON.stringify({ ok: true, cases }, null, 2));
