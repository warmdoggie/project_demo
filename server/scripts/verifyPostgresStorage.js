const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const projectRoot = path.join(__dirname, "..", "..");
const envExample = fs.readFileSync(path.join(projectRoot, ".env.example"), "utf8");
const composeConfig = fs.readFileSync(path.join(projectRoot, "docker-compose.yml"), "utf8");

async function main() {
  assert(fs.existsSync(path.join(projectRoot, "docker-compose.yml")), "PostgreSQL Compose runtime should exist");
  assert(composeConfig.includes("name: postgresql-storage-migration"), "Compose should reuse the migrated PostgreSQL project and data volume");
  assert(envExample.includes("STORAGE_DRIVER=postgres"), "PostgreSQL should be the documented default driver");
  assert(envExample.includes("DATABASE_URL="), "PostgreSQL connection URL should be documented");

  const baseDatabaseUrl = process.env.DATABASE_URL || "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame";
  const databaseName = `frame_postgres_verify_${process.pid}_${Date.now()}`;
  const verificationUrl = new URL(baseDatabaseUrl);
  verificationUrl.pathname = `/${databaseName}`;
  const adminPool = new Pool({ connectionString: baseDatabaseUrl });
  let postgresRepository;

  await adminPool.query(`CREATE DATABASE ${databaseName}`);
  try {
    process.env.STORAGE_DRIVER = "postgres";
    process.env.DATABASE_URL = verificationUrl.toString();
    const storageRepository = require("../repositories/storageRepository");
    postgresRepository = require("../repositories/postgresRepository");
    assert.strictEqual(storageRepository.getStorageDriverName(), "postgres", "PostgreSQL should be the selected storage driver");
    await storageRepository.ensureDatabase();

    const expectedTables = await postgresRepository.getPool().query(
      "SELECT to_regclass('public.records') AS records, to_regclass('public.generation_slot_claims') AS generation_slot_claims"
    );
    assert.strictEqual(expectedTables.rows[0].records, "records", "PostgreSQL records table should exist");
    assert.strictEqual(expectedTables.rows[0].generation_slot_claims, "generation_slot_claims",
      "PostgreSQL generation slot claim table should exist");

    const roundTripTask = {
      id: "task-postgres-round-trip",
      title: "PostgreSQL round trip",
      createdAt: "2026-01-02T03:04:05.000Z",
      updatedAt: "2026-01-03T04:05:06.000Z"
    };
    const stableErrorEvent = {
      id: "error-event-must-not-be-rewritten",
      createdAt: "2026-01-01T00:00:00.000Z",
      message: "Unrelated durable diagnostic"
    };
    await storageRepository.updateDatabase((db) => ({
      ...db,
      tasks: [roundTripTask]
    }));
    await storageRepository.appendErrorEventRecord(stableErrorEvent, { maxEvents: 20000 });
    const persisted = await storageRepository.readDatabase();
    assert.deepStrictEqual(persisted.tasks, [roundTripTask], "PostgreSQL repository should round-trip current records");

    const stableTimestamp = "2000-01-01T00:00:00.000Z";
    await postgresRepository.getPool().query(
      "UPDATE records SET updated_at = $1::timestamptz WHERE collection = 'errorEvents' AND id = $2",
      [stableTimestamp, stableErrorEvent.id]
    );
    await storageRepository.updateDatabase((db) => ({
      ...db,
      tasks: db.tasks.map((task) => task.id === roundTripTask.id ? { ...task, title: "Incremental task update" } : task)
    }));
    const incrementalRows = await postgresRepository.getPool().query(
      "SELECT collection, id, data, updated_at FROM records WHERE id = ANY($1::text[]) ORDER BY collection, id",
      [[stableErrorEvent.id, roundTripTask.id]]
    );
    const unchangedErrorEvent = incrementalRows.rows.find((row) => row.id === stableErrorEvent.id);
    const changedTask = incrementalRows.rows.find((row) => row.id === roundTripTask.id);
    assert.strictEqual(unchangedErrorEvent.updated_at.toISOString(), stableTimestamp,
      "Updating one task must not rewrite an unrelated persisted error event");
    assert.deepStrictEqual(unchangedErrorEvent.data, stableErrorEvent,
      "Incremental persistence must preserve unrelated durable diagnostics");
    assert.strictEqual(changedTask.data.title, "Incremental task update",
      "Incremental persistence should update the changed record");

    await storageRepository.updateDatabase((db) => ({
      ...db,
      users: [
        {
          id: "summary-user",
          name: "Summary User",
          email: "summary@example.com",
          passwordHash: "must-not-load"
        },
        {
          id: "other-summary-user",
          name: "Other Summary User",
          email: "other-summary@example.com",
          passwordHash: "must-not-load"
        }
      ],
      tasks: [
        {
          id: roundTripTask.id,
          title: "Projected task",
          ownerUserId: "summary-user",
          workflowType: "suite",
          status: "generating",
          submissionStatus: "submitted",
          updatedAt: "2026-01-04T04:05:06.000Z",
          brief: { promptText: "must-not-load" }
        },
        {
          id: "other-summary-task",
          title: "Other projected task",
          ownerUserId: "other-summary-user",
          status: "generating",
          updatedAt: "2026-01-04T05:05:06.000Z"
        }
      ],
      generationJobs: [
        {
          id: "summary-job",
          taskId: roundTripTask.id,
          status: "running",
          progress: 25,
          completedCount: 1,
          requestedCount: 4,
          failedCount: 0,
          createdAt: "2026-01-04T04:06:00.000Z",
          slots: [
            { status: "polling", upstreamTaskId: "must-not-load" },
            { status: "saving", upstreamTaskId: "must-not-load" }
          ],
          requestSnapshot: { body: "must-not-load" }
        },
        {
          id: "other-summary-job",
          taskId: "other-summary-task",
          status: "running",
          createdAt: "2026-01-04T05:06:00.000Z"
        }
      ],
      generatedVersions: [
        {
          id: "summary-version",
          taskId: roundTripTask.id,
          status: "generated",
          createdAt: "2026-01-04T04:07:00.000Z",
          objectKey: "must-not-load"
        },
        {
          id: "other-summary-version",
          taskId: "other-summary-task",
          status: "generated",
          createdAt: "2026-01-04T05:07:00.000Z"
        }
      ]
    }));
    const summaryActor = { id: "summary-user", role: "designer" };
    const otherSummaryActor = { id: "other-summary-user", role: "operator" };
    const adminSummaryActor = { id: "summary-admin", role: "admin" };
    const summaryDatabase = await storageRepository.readTaskWorkspaceSummaryDatabase(summaryActor);
    assert.deepStrictEqual(summaryDatabase, {
      users: [],
      tasks: [{
        id: roundTripTask.id,
        title: "Projected task",
        ownerUserId: "summary-user",
        workflowType: "suite",
        status: "generating",
        submissionStatus: "submitted",
        updatedAt: "2026-01-04T04:05:06.000Z"
      }],
      generationJobs: [{
        id: "summary-job",
        taskId: roundTripTask.id,
        status: "running",
        progress: 25,
        completedCount: 1,
        requestedCount: 4,
        failedCount: 0,
        createdAt: "2026-01-04T04:06:00.000Z",
        slots: [{ status: "polling" }, { status: "saving" }]
      }],
      generatedVersions: [{
        id: "summary-version",
        taskId: roundTripTask.id,
        status: "generated",
        createdAt: "2026-01-04T04:07:00.000Z"
      }]
    }, "Task summaries must project only the current user's records and preserve slot order");
    const adminSummaryDatabase = await storageRepository.readTaskWorkspaceSummaryDatabase(adminSummaryActor);
    assert.deepStrictEqual(adminSummaryDatabase.tasks.map((task) => task.id).sort(),
      [roundTripTask.id, "other-summary-task"].sort(),
      "Administrators must retain the global task summary view");
    assert.deepStrictEqual(adminSummaryDatabase.users.sort((left, right) => left.id.localeCompare(right.id)), [
      { id: "other-summary-user", name: "Other Summary User", email: "other-summary@example.com" },
      { id: "summary-user", name: "Summary User", email: "summary@example.com" }
    ], "Administrator summaries should load only the visible owners' minimal user fields");
    const startupUser = await storageRepository.readUserById("summary-user");
    assert.deepStrictEqual(startupUser, {
      id: "summary-user", name: "Summary User", email: "summary@example.com"
    }, "Session attachment must read one projected user instead of the database snapshot");
    const startupTasks = await storageRepository.readTaskListDatabase(summaryActor);
    assert.deepStrictEqual(startupTasks.tasks, [{
      id: roundTripTask.id,
      title: "Projected task",
      ownerUserId: "summary-user",
      workflowType: "suite",
      status: "generating",
      updatedAt: "2026-01-04T04:05:06.000Z",
      brief: { promptText: "must-not-load" }
    }]);
    assert.deepStrictEqual(startupTasks.generationJobs, [{
      id: "summary-job", taskId: roundTripTask.id, status: "running", progress: 25,
      completedCount: 1, requestedCount: 4, failedCount: 0,
      createdAt: "2026-01-04T04:06:00.000Z"
    }], "The workspace list must load only its latest projected job");
    const startupMetrics = await storageRepository.readGenerationAdoptionMetricsDatabase(summaryActor);
    assert.deepStrictEqual(startupMetrics.tasks, [{
      id: roundTripTask.id,
      ownerUserId: "summary-user",
      brief: { productCardSource: {} }
    }]);
    assert.equal(startupMetrics.generatedVersions[0].objectKey, undefined,
      "Metrics projections must never load generated object keys");
    assert.equal(startupMetrics.generationJobs[0].requestSnapshot, undefined,
      "Metrics projections must never load provider request snapshots");
    const summaryVersionBefore = await storageRepository.getTaskWorkspaceSummaryVersion(summaryActor);
    const otherSummaryVersionBefore = await storageRepository.getTaskWorkspaceSummaryVersion(otherSummaryActor);
    await storageRepository.appendErrorEventRecord({
      id: "summary-unrelated-error",
      createdAt: "2026-03-01T00:00:00.000Z",
      message: "Must not invalidate task summaries"
    });
    assert.strictEqual(await storageRepository.getTaskWorkspaceSummaryVersion(summaryActor), summaryVersionBefore,
      "Error archive writes must not invalidate the task summary projection");
    await storageRepository.updateDatabase((db) => ({
      ...db,
      tasks: db.tasks.map((task) => task.id === "other-summary-task"
        ? { ...task, title: "Other version changed", updatedAt: "2026-04-01T00:00:00.000Z" }
        : task)
    }));
    assert.strictEqual(await storageRepository.getTaskWorkspaceSummaryVersion(summaryActor), summaryVersionBefore,
      "Another user's task change must not invalidate the current user's summary version");
    assert.notStrictEqual(await storageRepository.getTaskWorkspaceSummaryVersion(otherSummaryActor), otherSummaryVersionBefore,
      "A user's own task change must invalidate that user's summary version");

    const httpVerifier = fs.readFileSync(path.join(__dirname, "verifyHttpApi.js"), "utf8");
    assert(httpVerifier.includes("createTemporaryPostgresDatabase"),
      "HTTP verification should create an isolated PostgreSQL database");
    assert(httpVerifier.includes('STORAGE_DRIVER: "postgres"'),
      "HTTP verification should pass PostgreSQL to the child server");

    console.log(JSON.stringify({ ok: true, cases: 21 }, null, 2));
  } finally {
    if (postgresRepository) await postgresRepository.getPool().end();
    await adminPool.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await adminPool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
