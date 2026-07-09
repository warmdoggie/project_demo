const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const { storageDir, uploadsDir } = require("../config/storagePaths");
const { emptyDatabase } = require("./jsonRepository");

const databasePath = path.join(storageDir, "app.sqlite");
const legacyJsonPath = path.join(storageDir, "db.json");
const collections = Object.keys(emptyDatabase);

let connection;

function getConnection() {
  if (!connection) {
    fs.mkdirSync(uploadsDir, { recursive: true });
    connection = new Database(databasePath);
    connection.pragma("journal_mode = WAL");
    connection.pragma("foreign_keys = ON");
  }

  return connection;
}

function normalizeDatabase(data = {}) {
  return collections.reduce((normalized, collection) => {
    normalized[collection] = Array.isArray(data[collection]) ? data[collection] : [];
    return normalized;
  }, {});
}

function ensureDatabase() {
  const db = getConnection();

  db.exec(`
    CREATE TABLE IF NOT EXISTS records (
      collection TEXT NOT NULL,
      id TEXT NOT NULL,
      data TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (collection, id)
    );

    CREATE INDEX IF NOT EXISTS idx_records_collection
      ON records(collection);
  `);

  migrateLegacyJsonIfEmpty();
}

function rowToRecord(row) {
  return JSON.parse(row.data);
}

function readDatabase() {
  ensureDatabase();
  const db = getConnection();
  const normalized = normalizeDatabase();

  for (const collection of collections) {
    normalized[collection] = db
      .prepare("SELECT data FROM records WHERE collection = ?")
      .all(collection)
      .map(rowToRecord);
  }

  return normalized;
}

function recordId(record) {
  return String(record?.id || "");
}

function replaceAllRecords(normalized) {
  const db = getConnection();

  const replaceRecords = db.transaction(() => {
    const deleteCollection = db.prepare("DELETE FROM records WHERE collection = ?");
    const insertRecord = db.prepare(`
      INSERT INTO records (collection, id, data, created_at, updated_at)
      VALUES (@collection, @id, @data, @createdAt, @updatedAt)
      ON CONFLICT(collection, id) DO UPDATE SET
        data = excluded.data,
        updated_at = excluded.updated_at
    `);
    const now = new Date().toISOString();

    for (const collection of collections) {
      deleteCollection.run(collection);

      for (const record of normalized[collection]) {
        const id = recordId(record);
        if (!id) continue;

        insertRecord.run({
          collection,
          id,
          data: JSON.stringify(record),
          createdAt: record.createdAt || now,
          updatedAt: record.updatedAt || now
        });
      }
    }
  });

  replaceRecords();
}

function migrateLegacyJsonIfEmpty() {
  const db = getConnection();
  const count = db.prepare("SELECT COUNT(*) AS count FROM records").get().count;

  if (count > 0 || !fs.existsSync(legacyJsonPath)) return;

  try {
    const legacy = JSON.parse(fs.readFileSync(legacyJsonPath, "utf8"));
    replaceAllRecords(normalizeDatabase(legacy));
  } catch (error) {
    const migrationError = new Error(`Failed to migrate legacy JSON database from ${legacyJsonPath}`);
    migrationError.status = 500;
    migrationError.code = "STORAGE_ERROR";
    migrationError.cause = error;
    throw migrationError;
  }
}

function writeDatabase(data) {
  ensureDatabase();
  const normalized = normalizeDatabase(data);

  replaceAllRecords(normalized);
  return normalized;
}

async function updateDatabase(updater) {
  const current = readDatabase();
  const next = await updater(current);
  return writeDatabase(next);
}

module.exports = {
  databasePath,
  ensureDatabase,
  readDatabase,
  updateDatabase,
  writeDatabase
};
