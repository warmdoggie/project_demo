const { Pool } = require("pg");
const { isDeepStrictEqual } = require("node:util");
const { emptyDatabase } = require("./jsonRepository");
const { ensureCommerceSchema } = require("./commerceSchema");

const collections = Object.keys(emptyDatabase);
const snapshotCollections = collections.filter((collection) => collection !== "errorEvents");
const MUTATION_LOCK_KEYS = [1179795789, 1447119954];
const ERROR_EVENT_LOCK_KEYS = [1163023446, 1702260581];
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
        CREATE TABLE IF NOT EXISTS generation_slot_claims (
          job_id TEXT NOT NULL,
          slot_id TEXT NOT NULL,
          claim_id TEXT NOT NULL,
          worker_id TEXT NOT NULL,
          lease_expires_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          PRIMARY KEY (job_id, slot_id)
        );
      `);
      await ensureCommerceSchema(getPool());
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
    [snapshotCollections]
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

function taskWorkspaceSummaryActor(actor = {}) {
  return {
    id: String(actor.id || "").trim(),
    isAdmin: String(actor.role || "").trim() === "admin"
  };
}

async function readTaskWorkspaceSummaryDatabase(actor) {
  await ensureDatabase();
  const { id: actorId, isAdmin } = taskWorkspaceSummaryActor(actor);
  const result = await getPool().query(`
    WITH visible_tasks AS (
      SELECT id, data
      FROM records
      WHERE collection = 'tasks'
        AND ($2::boolean OR data->>'ownerUserId' = $1)
    ), visible_records AS (
      SELECT records.collection, records.data
      FROM records
      JOIN visible_tasks ON visible_tasks.id = records.id
      WHERE records.collection = 'tasks'
      UNION ALL
      SELECT records.collection, records.data
      FROM records
      JOIN visible_tasks ON visible_tasks.id = records.data->>'taskId'
      WHERE records.collection = ANY(ARRAY['generationJobs', 'generatedVersions']::text[])
      UNION ALL
      SELECT records.collection, records.data
      FROM records
      JOIN (
        SELECT DISTINCT data->>'ownerUserId' AS owner_user_id
        FROM visible_tasks
        WHERE NULLIF(data->>'ownerUserId', '') IS NOT NULL
      ) visible_owners ON visible_owners.owner_user_id = records.id
      WHERE $2::boolean AND records.collection = 'users'
    )
    SELECT collection,
      CASE collection
        WHEN 'users' THEN jsonb_strip_nulls(jsonb_build_object(
          'id', data->'id',
          'name', data->'name',
          'email', data->'email'
        ))
        WHEN 'tasks' THEN jsonb_strip_nulls(jsonb_build_object(
          'id', data->'id',
          'title', data->'title',
          'ownerUserId', data->'ownerUserId',
          'workflowType', data->'workflowType',
          'status', data->'status',
          'submissionStatus', data->'submissionStatus',
          'sidebarHiddenAt', data->'sidebarHiddenAt',
          'updatedAt', data->'updatedAt'
        ))
        WHEN 'generationJobs' THEN jsonb_strip_nulls(jsonb_build_object(
          'id', data->'id',
          'taskId', data->'taskId',
          'status', data->'status',
          'progress', data->'progress',
          'completedCount', data->'completedCount',
          'requestedCount', data->'requestedCount',
          'failedCount', data->'failedCount',
          'createdAt', data->'createdAt',
          'updatedAt', data->'updatedAt',
          'completedAt', data->'completedAt',
          'slots', COALESCE((
            SELECT jsonb_agg(
              jsonb_strip_nulls(jsonb_build_object('status', slot->'status'))
              ORDER BY ordinality
            )
            FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(data->'slots') = 'array' THEN data->'slots' ELSE '[]'::jsonb END
            ) WITH ORDINALITY AS slots(slot, ordinality)
          ), '[]'::jsonb)
        ))
        WHEN 'generatedVersions' THEN jsonb_strip_nulls(jsonb_build_object(
          'id', data->'id',
          'taskId', data->'taskId',
          'status', data->'status',
          'createdAt', data->'createdAt'
        ))
      END AS data
    FROM visible_records
  `, [actorId, isAdmin]);
  const database = { users: [], tasks: [], generationJobs: [], generatedVersions: [] };
  for (const row of result.rows) database[row.collection].push(row.data);
  return database;
}

async function getTaskWorkspaceSummaryVersion(actor) {
  await ensureDatabase();
  const { id: actorId, isAdmin } = taskWorkspaceSummaryActor(actor);
  const result = await getPool().query(
    `WITH visible_tasks AS (
       SELECT id, data, xmin
       FROM records
       WHERE collection = 'tasks'
         AND ($2::boolean OR data->>'ownerUserId' = $1)
     ), visible_records AS (
       SELECT 'tasks'::text AS collection, id, xmin FROM visible_tasks
       UNION ALL
       SELECT records.collection, records.id, records.xmin
       FROM records
       JOIN visible_tasks ON visible_tasks.id = records.data->>'taskId'
       WHERE records.collection = ANY(ARRAY['generationJobs', 'generatedVersions']::text[])
       UNION ALL
       SELECT records.collection, records.id, records.xmin
       FROM records
       JOIN (
         SELECT DISTINCT data->>'ownerUserId' AS owner_user_id
         FROM visible_tasks
         WHERE NULLIF(data->>'ownerUserId', '') IS NOT NULL
       ) visible_owners ON visible_owners.owner_user_id = records.id
       WHERE $2::boolean AND records.collection = 'users'
     )
     SELECT md5(COALESCE(
         string_agg(collection || ':' || id || ':' || xmin::text, ',' ORDER BY collection, id),
         ''
       )) AS version
       FROM visible_records`,
    [actorId, isAdmin]
  );
  return String(result.rows[0]?.version || "");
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

async function withMutationTransaction(operation, lockKeys = MUTATION_LOCK_KEYS) {
  await ensureDatabase();
  const client = await getPool().connect();

  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", lockKeys);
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

async function lockErrorEventCollection(client) {
  await client.query("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", ERROR_EVENT_LOCK_KEYS);
}

async function writeDatabase(data) {
  const normalized = normalizeDatabase(data);
  await withMutationTransaction(async (client) => {
    await lockErrorEventCollection(client);
    return replaceAllRecords(client, normalized);
  });
  return normalized;
}

async function appendErrorEventRecord(event, options = {}) {
  const maxEvents = Math.min(1000000, Math.max(1, Number(options.maxEvents) || 20000));
  await withMutationTransaction(async (client) => {
    const now = new Date().toISOString();
    await client.query(
      "DELETE FROM records WHERE collection = 'errorEvents' AND NULLIF(data->>'expiresAt', '')::timestamptz <= $1::timestamptz",
      [now]
    );
    await client.query(
      `INSERT INTO records (collection, id, data, created_at, updated_at)
       VALUES ('errorEvents', $1, $2::jsonb, $3::timestamptz, $3::timestamptz)
       ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
      [event.id, JSON.stringify(event), event.createdAt]
    );
    await client.query(
      `DELETE FROM records
         WHERE collection = 'errorEvents'
           AND id IN (
             SELECT id FROM records
              WHERE collection = 'errorEvents'
              ORDER BY data->>'createdAt' DESC, id DESC
              OFFSET $1
           )`,
      [maxEvents]
    );
  }, ERROR_EVENT_LOCK_KEYS);
  return event;
}

async function listErrorEventRecords(filters = {}) {
  const allowed = ["source", "severity", "errorCode", "failureCategory", "provider", "taskId", "jobId", "slotId", "upstreamTaskId", "fingerprint"];
  const limit = Math.min(1000, Math.max(1, Number(filters.limit) || 100));
  return withMutationTransaction(async (client) => {
    const now = new Date().toISOString();
    await client.query(
      "DELETE FROM records WHERE collection = 'errorEvents' AND NULLIF(data->>'expiresAt', '')::timestamptz <= $1::timestamptz",
      [now]
    );
    const clauses = ["collection = 'errorEvents'"];
    const values = [];
    for (const field of allowed) {
      if (filters[field] === undefined || filters[field] === "") continue;
      values.push(String(filters[field]));
      clauses.push(`data->>'${field}' = $${values.length}`);
    }
    values.push(limit);
    const result = await client.query(
      `SELECT data FROM records
        WHERE ${clauses.join(" AND ")}
        ORDER BY data->>'createdAt' DESC, id DESC
        LIMIT $${values.length}`,
      values
    );
    return result.rows.map((row) => row.data);
  }, ERROR_EVENT_LOCK_KEYS);
}

async function updateDatabase(updater) {
  return withMutationTransaction(async (client) => {
    const current = await readDatabaseWithClient(client);
    const before = structuredClone(current);
    const normalized = normalizeDatabase(await updater(current));
    const now = new Date().toISOString();
    for (const collection of snapshotCollections) {
      const previousById = new Map(before[collection].map((record) => [recordId(record), record]).filter(([id]) => id));
      const nextById = new Map(normalized[collection].map((record) => [recordId(record), record]).filter(([id]) => id));
      const removedIds = [...previousById.keys()].filter((id) => !nextById.has(id));
      if (removedIds.length) {
        await client.query("DELETE FROM records WHERE collection = $1 AND id = ANY($2::text[])", [collection, removedIds]);
      }
      for (const [id, record] of nextById) {
        if (previousById.has(id) && isDeepStrictEqual(previousById.get(id), record)) continue;
        await client.query(
          `INSERT INTO records (collection, id, data, created_at, updated_at)
           VALUES ($1, $2, $3::jsonb, $4, $5)
           ON CONFLICT (collection, id) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at`,
          [collection, id, JSON.stringify(record), record.createdAt || now, record.updatedAt || now]
        );
      }
    }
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

async function claimGenerationSlot(jobId, slotId, claim, options = {}) {
  if (typeof options.beforePersistClaim === "function") {
    options.beforePersistClaim(options.pipelineContext);
  }
  await ensureDatabase();
  if (typeof options.beforePersistClaim === "function") {
    options.beforePersistClaim(options.pipelineContext);
  }
  const result = await getPool().query(
    `INSERT INTO generation_slot_claims (
       job_id, slot_id, claim_id, worker_id, lease_expires_at, updated_at
     ) VALUES ($1, $2, $3, $4, $6::timestamptz, $5::timestamptz)
     ON CONFLICT (job_id, slot_id) DO UPDATE SET
       claim_id = EXCLUDED.claim_id,
       worker_id = EXCLUDED.worker_id,
       lease_expires_at = EXCLUDED.lease_expires_at,
       updated_at = EXCLUDED.updated_at
     WHERE generation_slot_claims.lease_expires_at <= $5::timestamptz
     RETURNING lease_expires_at`,
    [jobId, slotId, claim.claimId, claim.workerId, claim.now, claim.leaseExpiresAt]
  );
  if (result.rowCount) {
    return { claimed: true, leaseExpiresAt: result.rows[0].lease_expires_at.toISOString() };
  }
  const active = await getPool().query(
    `SELECT lease_expires_at FROM generation_slot_claims WHERE job_id = $1 AND slot_id = $2`,
    [jobId, slotId]
  );
  return {
    claimed: false,
    leaseExpiresAt: active.rows[0]?.lease_expires_at?.toISOString()
  };
}

async function renewGenerationSlotClaim(jobId, slotId, claim) {
  await ensureDatabase();
  const result = await getPool().query(
    `UPDATE generation_slot_claims
     SET lease_expires_at = $4::timestamptz, updated_at = CURRENT_TIMESTAMP
     WHERE job_id = $1 AND slot_id = $2 AND claim_id = $3`,
    [jobId, slotId, claim.claimId, claim.leaseExpiresAt]
  );
  return result.rowCount === 1;
}

async function releaseGenerationSlotClaim(jobId, slotId, claim) {
  await ensureDatabase();
  const result = await getPool().query(
    `DELETE FROM generation_slot_claims WHERE job_id = $1 AND slot_id = $2 AND claim_id = $3`,
    [jobId, slotId, claim.claimId]
  );
  return result.rowCount === 1;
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
  appendErrorEventRecord,
  ensureDatabase,
  claimGenerationSlot,
  claimImageProcessingJob,
  claimVisualAnnotationProject,
  finalizeVisualAnnotationProject,
  getTaskWorkspaceSummaryVersion,
  getPool,
  listErrorEventRecords,
  readDatabase,
  readTaskWorkspaceSummaryDatabase,
  releaseGenerationSlotClaim,
  releaseVisualAnnotationProject,
  renewGenerationSlotClaim,
  updateDatabase,
  writeDatabase
};
