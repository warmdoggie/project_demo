const assert = require("node:assert/strict");
require("../config/env");
const { createTemporaryPostgresDatabase, endPostgresPoolFully } = require("./postgresTestDatabase");

async function main() {
  const temporary = await createTemporaryPostgresDatabase(process.env.DATABASE_URL, "frame_error_event_repository");
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = temporary.connectionString;
  const { emptyDatabase } = require("../repositories/jsonRepository");
  const storage = require("../repositories/storageRepository");
  const postgres = require("../repositories/postgresRepository");
  const { listErrorEvents, recordErrorEvent, recordErrorEventWithTimeout } = require("../services/errorEventService");

  try {
    await storage.writeDatabase({
      ...emptyDatabase,
      tasks: [{ id: "task_unrelated", title: "Unrelated", createdAt: "2026-08-19T00:00:00.000Z" }]
    });
    const before = await postgres.getPool().query(
      "SELECT xmin::text AS version FROM records WHERE collection='tasks' AND id='task_unrelated'"
    );
    await recordErrorEvent({ source: "api", message: "Independent diagnostic write", taskId: "task_error" });
    const after = await postgres.getPool().query(
      "SELECT xmin::text AS version FROM records WHERE collection='tasks' AND id='task_unrelated'"
    );
    assert.equal(after.rows[0].version, before.rows[0].version,
      "standalone error persistence must not rewrite unrelated PostgreSQL records");
    assert.equal((await listErrorEvents({ taskId: "task_error" })).length, 1);
    assert.deepEqual((await storage.readDatabase()).errorEvents, [],
      "ordinary PostgreSQL snapshots must not load the diagnostic error archive");

    let releaseUnrelatedMutation;
    let markUnrelatedMutationStarted;
    const unrelatedMutationStarted = new Promise((resolve) => { markUnrelatedMutationStarted = resolve; });
    const unrelatedMutationGate = new Promise((resolve) => { releaseUnrelatedMutation = resolve; });
    const unrelatedMutation = storage.updateDatabase(async (database) => {
      markUnrelatedMutationStarted();
      await unrelatedMutationGate;
      return database;
    });
    await unrelatedMutationStarted;
    try {
      const independent = await recordErrorEventWithTimeout({
        source: "api",
        message: "Diagnostic write bypasses unrelated mutation",
        taskId: "task_independent_error"
      }, { timeoutMs: 100 });
      assert.equal(independent.taskId, "task_independent_error",
        "error-event persistence must not wait behind an unrelated global database mutation");
    } finally {
      releaseUnrelatedMutation();
      await unrelatedMutation;
    }
    assert.equal((await listErrorEvents({ taskId: "task_independent_error" })).length, 1,
      "the independent diagnostic write must persist exactly once");

    await recordErrorEvent({ source: "api", message: "Already expired" }, {
      now: "2020-01-01T00:00:00.000Z",
      retentionDays: 1
    });
    assert.equal((await listErrorEvents({})).some((event) => event.message === "Already expired"), false);
    const expiredRows = await postgres.getPool().query(
      "SELECT count(*)::integer AS count FROM records WHERE collection='errorEvents' AND data->>'message'='Already expired'"
    );
    assert.equal(expiredRows.rows[0].count, 0, "reads physically prune expired PostgreSQL error records");

    const lockClient = await postgres.getPool().connect();
    let replacementSettled = false;
    let replacement;
    try {
      await lockClient.query("BEGIN");
      await lockClient.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", [1163023446, 1702260581]);
      replacement = storage.writeDatabase({
        ...emptyDatabase,
        tasks: [{ id: "task_replacement", title: "Replacement", createdAt: "2026-08-19T00:00:00.000Z" }]
      }).finally(() => { replacementSettled = true; });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(replacementSettled, false,
        "full PostgreSQL replacement must wait for the dedicated error-event lock");
      await lockClient.query("COMMIT");
      await replacement;
    } finally {
      await lockClient.query("ROLLBACK").catch(() => undefined);
      lockClient.release();
    }
    await recordErrorEvent({ source: "api", message: "After replacement", taskId: "task_after_replacement" });
    assert.equal((await listErrorEvents({ taskId: "task_after_replacement" })).length, 1,
      "error-event persistence remains intact after a locked full replacement");

    console.log(JSON.stringify({ ok: true, cases: 8 }, null, 2));
  } finally {
    await endPostgresPoolFully(postgres.getPool()).catch(() => undefined);
    await temporary.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
