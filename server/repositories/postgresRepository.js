const { Pool } = require("pg");
const { emptyDatabase } = require("./jsonRepository");

const collections = Object.keys(emptyDatabase);
const MUTATION_LOCK_KEYS = [1179795789, 1447119954];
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

async function readDatabaseWithClient(client) {
  const normalized = normalizeDatabase();
  const result = await client.query(
    "SELECT collection, data FROM records WHERE collection = ANY($1::text[])",
    [collections]
  );
  for (const row of result.rows) {
    if (Array.isArray(normalized[row.collection])) normalized[row.collection].push(row.data);
  }

  return normalized;
}

async function readDatabase() {
  await ensureDatabase();
  return readDatabaseWithClient(getPool());
}

async function replaceAllRecords(client, normalized) {
  const now = new Date().toISOString();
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
}

async function withMutationTransaction(operation) {
  await ensureDatabase();
  const client = await getPool().connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", MUTATION_LOCK_KEYS);
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function writeDatabase(data) {
  const normalized = normalizeDatabase(data);
  await withMutationTransaction((client) => replaceAllRecords(client, normalized));
  return normalized;
}

async function updateDatabase(updater) {
  return withMutationTransaction(async (client) => {
    const current = await readDatabaseWithClient(client);
    const normalized = normalizeDatabase(await updater(current));
    await replaceAllRecords(client, normalized);
    return normalized;
  });
}

async function claimImageProcessingJob(jobId, claim) {
  const patch = {
    status: "processing",
    workerId: claim.workerId,
    leaseExpiresAt: claim.leaseExpiresAt,
    updatedAt: claim.now
  };
  return withMutationTransaction(async (client) => {
    const result = await client.query(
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
  });
}
async function claimVisualAnnotationProject(projectId, claim) {
  return withMutationTransaction(async (client) => {
    const result = await client.query(`UPDATE records SET data = data || $2::jsonb, updated_at = $3::timestamptz
      WHERE collection = 'visualAnnotationProjects' AND id = $1 AND NOT (data ? 'preparedManifest') AND (data->>'status' = 'draft' OR (data->>'status' = 'activating' AND data->>'activationLeaseExpiresAt' <= $3)) RETURNING data`,
    [projectId, JSON.stringify({ status: "activating", activationClaimId: claim.claimId, activationClaimedAt: claim.now, activationLeaseExpiresAt: claim.leaseExpiresAt, updatedAt: claim.now }), claim.now]);
    return result.rows[0]?.data || null;
  });
}
async function releaseVisualAnnotationProject(projectId, claim) {
  return withMutationTransaction(async (client) => {
    const result = await client.query(`UPDATE records SET data = (data - 'activationClaimId' - 'activationClaimedAt' - 'activationLeaseExpiresAt') || $3::jsonb, updated_at = $4::timestamptz
      WHERE collection = 'visualAnnotationProjects' AND id = $1 AND data->>'status' = 'activating' AND data->>'activationClaimId' = $2
      RETURNING data`,
    [projectId, claim.claimId, JSON.stringify({ status: "draft", updatedAt: claim.now }), claim.now]);
    return result.rows[0]?.data || null;
  });
}

async function insertRecord(client, collection, record) {
  const now = new Date().toISOString();
  await client.query(
    `INSERT INTO records (collection, id, data, created_at, updated_at)
     VALUES ($1, $2, $3::jsonb, $4, $5)`,
    [collection, recordId(record), JSON.stringify(record), record.createdAt || now, record.updatedAt || record.createdAt || now]
  );
}

async function finalizeVisualAnnotationProject(projectId, claim, prepare) {
  return withMutationTransaction(async (client) => {
    const current = await readDatabaseWithClient(client);
    const activeProject = current.visualAnnotationProjects.find((project) => (
      project.id === projectId
      && project.status === "activating"
      && project.activationClaimId === claim.claimId
    ));
    if (!activeProject) return null;

    const finalization = await prepare(current, activeProject);
    const {
      activationClaimId,
      activationClaimedAt,
      activationLeaseExpiresAt,
      ...preparedProject
    } = { ...activeProject, ...finalization.project, id: projectId, status: "prepared" };
    const updatedAt = preparedProject.updatedAt || claim.now;
    const updated = await client.query(
      `UPDATE records
          SET data = $3::jsonb, updated_at = $4::timestamptz
        WHERE collection = 'visualAnnotationProjects'
          AND id = $1
          AND data->>'status' = 'activating'
          AND data->>'activationClaimId' = $2
        RETURNING data`,
      [projectId, claim.claimId, JSON.stringify(preparedProject), updatedAt]
    );
    if (!updated.rowCount) return null;

    for (const sample of finalization.samples || []) {
      await insertRecord(client, "visualAnnotationSamples", sample);
    }
    if (finalization.auditLog) await insertRecord(client, "auditLogs", finalization.auditLog);
    return { ...finalization, project: updated.rows[0].data };
  });
}

module.exports = {
  ensureDatabase,
  claimImageProcessingJob,
  claimVisualAnnotationProject,
  finalizeVisualAnnotationProject,
  getPool,
  readDatabase,
  releaseVisualAnnotationProject,
  updateDatabase,
  writeDatabase
};
