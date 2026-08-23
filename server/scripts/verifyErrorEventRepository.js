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
  const { listErrorEvents, recordErrorEvent } = require("../services/errorEventService");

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

    await recordErrorEvent({ source: "api", message: "Already expired" }, {
      now: "2020-01-01T00:00:00.000Z",
      retentionDays: 1
    });
    assert.equal((await listErrorEvents({})).some((event) => event.message === "Already expired"), false);
    const expiredRows = await postgres.getPool().query(
      "SELECT count(*)::integer AS count FROM records WHERE collection='errorEvents' AND data->>'message'='Already expired'"
    );
    assert.equal(expiredRows.rows[0].count, 0, "reads physically prune expired PostgreSQL error records");

    console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
  } finally {
    await endPostgresPoolFully(postgres.getPool()).catch(() => undefined);
    await temporary.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
