const { Pool } = require("pg");
const { emptyDatabase } = require("./jsonRepository");

const collections = Object.keys(emptyDatabase);
let pool;
let databaseReady;

function databaseUrl() {
  const value = String(process.env.DATABASE_URL || "").trim();
  if (value) return value;

  const error = new Error("DATABASE_URL is required when STORAGE_DRIVER=postgres");
  error.status = 500;
  error.code = "STORAGE_DRIVER_ERROR";
  throw error;
}

function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: databaseUrl() });
  }
  return pool;
}

function normalizeDatabase(data = {}) {
  return collections.reduce((normalized, collection) => {
    normalized[collection] = Array.isArray(data[collection]) ? data[collection] : [];
    return normalized;
  }, {});
}

async function ensureDatabase() {
  if (!databaseReady) {
    databaseReady = (async () => {
      await getPool().query(`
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
    })().catch((error) => {
      databaseReady = undefined;
      throw error;
    });
  }

  return databaseReady;
}

function recordId(record) {
  return String(record?.id || "");
}

async function readDatabase() {
  await ensureDatabase();
  const normalized = normalizeDatabase();
  const result = await getPool().query(
    "SELECT collection, data FROM records WHERE collection = ANY($1::text[])",
    [collections]
  );
  for (const row of result.rows) {
    if (Array.isArray(normalized[row.collection])) normalized[row.collection].push(row.data);
  }

  return normalized;
}

async function replaceAllRecords(normalized) {
  const client = await getPool().connect();
  const now = new Date().toISOString();

  try {
    await client.query("BEGIN");
    for (const collection of collections) {
      await client.query("DELETE FROM records WHERE collection = $1", [collection]);

      for (const record of normalized[collection]) {
        const id = recordId(record);
        if (!id) continue;

        await client.query(
          `INSERT INTO records (collection, id, data, created_at, updated_at)
           VALUES ($1, $2, $3::jsonb, $4, $5)
           ON CONFLICT (collection, id) DO UPDATE SET
             data = EXCLUDED.data,
             updated_at = EXCLUDED.updated_at`,
          [collection, id, JSON.stringify(record), record.createdAt || now, record.updatedAt || now]
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function writeDatabase(data) {
  await ensureDatabase();
  const normalized = normalizeDatabase(data);
  await replaceAllRecords(normalized);
  return normalized;
}

async function updateDatabase(updater) {
  const current = await readDatabase();
  const next = await updater(current);
  return writeDatabase(next);
}

async function claimImageProcessingJob(jobId, claim) {
  await ensureDatabase();
  const patch = {
    status: "processing",
    workerId: claim.workerId,
    leaseExpiresAt: claim.leaseExpiresAt,
    updatedAt: claim.now
  };
  const result = await getPool().query(
    `UPDATE records
     SET data = (data || $2::jsonb) || jsonb_build_object(
           'startedAt', COALESCE(data->>'startedAt', $4::text)
         ),
         updated_at = $3::timestamptz
     WHERE collection = 'imageProcessingJobs'
       AND id = $1
       AND (
         data->>'status' = 'queued'
         OR (
           data->>'status' = 'processing'
           AND data->>'leaseExpiresAt' IS NOT NULL
           AND (data->>'leaseExpiresAt')::timestamptz <= $3::timestamptz
         )
       )
     RETURNING data`,
    [jobId, JSON.stringify(patch), claim.now, claim.now]
  );
  return result.rows[0]?.data || null;
}
async function claimVisualAnnotationProject(projectId, claim) {
  await ensureDatabase();
  const result = await getPool().query(`UPDATE records SET data = data || $2::jsonb, updated_at = $3::timestamptz
    WHERE collection = 'visualAnnotationProjects' AND id = $1 AND NOT (data ? 'preparedManifest') AND (data->>'status' = 'draft' OR (data->>'status' = 'activating' AND data->>'activationLeaseExpiresAt' <= $3)) RETURNING data`,
  [projectId, JSON.stringify({ status: "activating", activationClaimId: claim.claimId, activationClaimedAt: claim.now, activationLeaseExpiresAt: claim.leaseExpiresAt, updatedAt: claim.now }), claim.now]);
  return result.rows[0]?.data || null;
}
async function releaseVisualAnnotationProject(projectId, claim) {
  await ensureDatabase();
  await getPool().query(`UPDATE records SET data = (data - 'activationClaimId' - 'activationClaimedAt' - 'activationLeaseExpiresAt') || $3::jsonb, updated_at = $4::timestamptz
    WHERE collection = 'visualAnnotationProjects' AND id = $1 AND data->>'status' = 'activating' AND data->>'activationClaimId' = $2`,
  [projectId, claim.claimId, JSON.stringify({ status: "draft", updatedAt: claim.now }), claim.now]);
}

module.exports = {
  ensureDatabase,
  claimImageProcessingJob,
  claimVisualAnnotationProject,
  getPool,
  readDatabase,
  releaseVisualAnnotationProject,
  updateDatabase,
  writeDatabase
};
