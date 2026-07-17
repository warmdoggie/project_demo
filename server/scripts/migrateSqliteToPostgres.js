require("../config/env");

const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const { Pool } = require("pg");
const { storageDir } = require("../config/storagePaths");

const defaultSourcePath = path.join(storageDir, "app.sqlite");

function migrationSourcePath() {
  return path.resolve(process.env.SQLITE_MIGRATION_SOURCE || defaultSourcePath);
}

function databaseUrl() {
  const value = String(process.env.DATABASE_URL || "").trim();
  if (value) return value;
  throw new Error("DATABASE_URL is required for SQLite-to-PostgreSQL migration");
}

function readSqliteRecords(sourcePath) {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`SQLite migration source does not exist: ${sourcePath}`);
  }

  const source = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    const records = source.prepare(`
      SELECT collection, id, data, created_at, updated_at
      FROM records
      ORDER BY collection, id
    `).all();

    return records.map((record) => {
      try {
        JSON.parse(record.data);
      } catch (error) {
        throw new Error(`SQLite record has invalid JSON: ${record.collection}/${record.id}`);
      }
      return record;
    });
  } finally {
    source.close();
  }
}

async function ensureRecordsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      data JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (collection, id)
    );
    CREATE INDEX IF NOT EXISTS idx_records_collection ON records(collection);
  `);
}

function countByCollection(records) {
  return records.reduce((counts, record) => {
    counts[record.collection] = (counts[record.collection] || 0) + 1;
    return counts;
  }, {});
}

async function migrate({ sourcePath = migrationSourcePath(), connectionString = databaseUrl() } = {}) {
  const records = readSqliteRecords(sourcePath);
  const pool = new Pool({ connectionString });
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    await ensureRecordsTable(client);
    for (const record of records) {
      await client.query(
        `INSERT INTO records (collection, id, data, created_at, updated_at)
         VALUES ($1, $2, $3::jsonb, $4, $5)
         ON CONFLICT (collection, id) DO UPDATE SET
           data = EXCLUDED.data,
           created_at = EXCLUDED.created_at,
           updated_at = EXCLUDED.updated_at`,
        [record.collection, record.id, record.data, record.created_at, record.updated_at]
      );
    }
    await client.query("COMMIT");
    return { sourcePath, totalRecords: records.length, collections: countByCollection(records) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  migrate()
    .then((summary) => console.log(JSON.stringify(summary, null, 2)))
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = {
  migrate,
  readSqliteRecords
};
