const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const Database = require("better-sqlite3");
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

    const migrationScript = path.join(__dirname, "migrateSqliteToPostgres.js");
    assert(fs.existsSync(migrationScript), "SQLite-to-PostgreSQL migration command should exist");

    const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "frame-sqlite-source-"));
    const sourcePath = path.join(sourceDir, "app.sqlite");
    const source = new Database(sourcePath);
    source.exec(`
    CREATE TABLE records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (collection, id)
    );
    `);
    source.prepare("INSERT INTO records VALUES (?, ?, ?, ?, ?)").run(
    "tasks",
    "task-postgres-migration",
    JSON.stringify({ id: "task-postgres-migration", title: "Migrated task" }),
    "2026-01-02T03:04:05.000Z",
    "2026-01-03T04:05:06.000Z"
    );
    source.prepare("INSERT INTO records VALUES (?, ?, ?, ?, ?)").run(
    "users",
    "user-postgres-migration",
    JSON.stringify({ id: "user-postgres-migration", email: "migration@example.com" }),
    "2026-01-04T05:06:07.000Z",
    "2026-01-05T06:07:08.000Z"
    );
    source.close();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const migrated = spawnSync(process.execPath, [migrationScript], {
        env: { ...process.env, SQLITE_MIGRATION_SOURCE: sourcePath },
        encoding: "utf8"
      });
      assert.strictEqual(migrated.status, 0, migrated.stderr || "SQLite migration should exit successfully");
    }

    const migratedRecords = await postgresRepository.getPool().query(
      "SELECT collection, id, data, created_at, updated_at FROM records ORDER BY collection, id"
    );
    assert.strictEqual(migratedRecords.rowCount, 2, "Repeated migrations should not duplicate records");
    assert.deepStrictEqual(migratedRecords.rows[0].data, { id: "task-postgres-migration", title: "Migrated task" });
    assert.strictEqual(migratedRecords.rows[0].created_at.toISOString(), "2026-01-02T03:04:05.000Z");
    assert.strictEqual(migratedRecords.rows[0].updated_at.toISOString(), "2026-01-03T04:05:06.000Z");
    assert.deepStrictEqual(migratedRecords.rows[1].data, { id: "user-postgres-migration", email: "migration@example.com" });

    const httpVerifier = fs.readFileSync(path.join(__dirname, "verifyHttpApi.js"), "utf8");
    assert(httpVerifier.includes('const storageDriver = process.env.STORAGE_DRIVER || "sqlite"'), "HTTP verification should accept an explicit PostgreSQL driver");
    assert(httpVerifier.includes("STORAGE_DRIVER: storageDriver"), "HTTP verification should pass the selected driver to the child server");

    console.log(JSON.stringify({ ok: true, cases: 14 }, null, 2));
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
