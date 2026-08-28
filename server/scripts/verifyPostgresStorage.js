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

    const httpVerifier = fs.readFileSync(path.join(__dirname, "verifyHttpApi.js"), "utf8");
    assert(httpVerifier.includes("createTemporaryPostgresDatabase"),
      "HTTP verification should create an isolated PostgreSQL database");
    assert(httpVerifier.includes('STORAGE_DRIVER: "postgres"'),
      "HTTP verification should pass PostgreSQL to the child server");

    console.log(JSON.stringify({ ok: true, cases: 13 }, null, 2));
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
