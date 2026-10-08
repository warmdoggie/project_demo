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

async function readUserById(userId) {
  await ensureDatabase();
  const result = await getPool().query(`
    SELECT jsonb_strip_nulls(jsonb_build_object(
      'id', data->'id', 'name', data->'name', 'email', data->'email',
      'role', data->'role', 'status', data->'status',
      'sessionVersion', data->'sessionVersion', 'preferences', data->'preferences'
    )) AS data
    FROM records
    WHERE collection = 'users' AND id = $1
    LIMIT 1
  `, [String(userId || "")]);
  return result.rows[0]?.data || null;
}

async function readTaskListDatabase(actor = {}) {
  await ensureDatabase();
  const { id: actorId, isAdmin } = taskWorkspaceSummaryActor(actor);
  const result = await getPool().query(`
    WITH visible_tasks AS (
      SELECT id, data FROM records
      WHERE collection = 'tasks' AND ($2::boolean OR data->>'ownerUserId' = $1)
    ), latest_jobs AS (
      SELECT DISTINCT ON (records.data->>'taskId') records.data
      FROM records JOIN visible_tasks ON visible_tasks.id = records.data->>'taskId'
      WHERE records.collection = 'generationJobs'
      ORDER BY records.data->>'taskId', records.data->>'createdAt' DESC NULLS LAST, records.id DESC
    ), visible_owners AS (
      SELECT DISTINCT data->>'ownerUserId' AS id FROM visible_tasks
      WHERE NULLIF(data->>'ownerUserId', '') IS NOT NULL
    )
    SELECT collection, data FROM (
      SELECT 'tasks'::text AS collection, jsonb_strip_nulls(jsonb_build_object(
        'id', data->'id', 'title', data->'title', 'sku', data->'sku',
        'productName', data->'productName', 'ownerUserId', data->'ownerUserId',
        'workflowType', data->'workflowType', 'status', data->'status',
        'platform', data->'platform', 'imageTypes', data->'imageTypes',
        'createdAt', data->'createdAt', 'updatedAt', data->'updatedAt',
        'brief', jsonb_strip_nulls(jsonb_build_object('promptText', data#>'{brief,promptText}'))
      )) AS data FROM visible_tasks
      UNION ALL
      SELECT 'generationJobs', jsonb_strip_nulls(jsonb_build_object(
        'id', data->'id', 'taskId', data->'taskId', 'status', data->'status',
        'progress', data->'progress', 'completedCount', data->'completedCount',
        'requestedCount', data->'requestedCount', 'failedCount', data->'failedCount',
        'createdAt', data->'createdAt', 'updatedAt', data->'updatedAt'
      )) FROM latest_jobs
      UNION ALL
      SELECT 'users', jsonb_strip_nulls(jsonb_build_object(
        'id', records.data->'id', 'name', records.data->'name', 'email', records.data->'email'
      )) FROM records JOIN visible_owners ON visible_owners.id = records.id
      WHERE $2::boolean AND records.collection = 'users'
    ) projected
  `, [actorId, isAdmin]);
  const database = { users: [], tasks: [], generationJobs: [] };
  for (const row of result.rows) database[row.collection].push(row.data);
  return database;
}

async function readGenerationAdoptionMetricsDatabase(actor = {}) {
  await ensureDatabase();
  const { id: actorId, isAdmin } = taskWorkspaceSummaryActor(actor);
  const result = await getPool().query(`
    WITH visible_tasks AS (
      SELECT id, data FROM records
      WHERE collection = 'tasks' AND ($2::boolean OR data->>'ownerUserId' = $1)
    ), visible_versions AS (
      SELECT records.id, records.data FROM records
      JOIN visible_tasks ON visible_tasks.id = records.data->>'taskId'
      WHERE records.collection = 'generatedVersions'
    ), visible_jobs AS (
      SELECT records.id, records.data FROM records
      JOIN visible_tasks ON visible_tasks.id = records.data->>'taskId'
      WHERE records.collection = 'generationJobs'
    ), visible_plans AS (
      SELECT records.id, records.data FROM records
      JOIN visible_tasks ON visible_tasks.id = records.data->>'taskId'
      WHERE records.collection = 'promptOptimizationPlans'
    ), visible_item_ids AS (
      SELECT data->>'promptOptimizationItemId' AS id FROM visible_versions
      WHERE NULLIF(data->>'promptOptimizationItemId', '') IS NOT NULL
      UNION
      SELECT data->>'promptOptimizationItemId' AS id FROM visible_jobs
      WHERE NULLIF(data->>'promptOptimizationItemId', '') IS NOT NULL
    ), visible_cards AS (
      SELECT DISTINCT data#>>'{brief,productCardSource,productCardId}' AS id FROM visible_tasks
      WHERE NULLIF(data#>>'{brief,productCardSource,productCardId}', '') IS NOT NULL
    )
    SELECT collection, data FROM (
      SELECT 'tasks'::text AS collection, jsonb_strip_nulls(jsonb_build_object(
        'id', data->'id', 'ownerUserId', data->'ownerUserId',
        'brief', jsonb_strip_nulls(jsonb_build_object(
          'category', data#>'{brief,category}',
          'productCardSource', jsonb_strip_nulls(jsonb_build_object(
            'productCardId', data#>'{brief,productCardSource,productCardId}'
          ))
        ))
      )) AS data FROM visible_tasks
      UNION ALL
      SELECT 'assets', jsonb_strip_nulls(jsonb_build_object(
        'id', records.data->'id', 'taskId', records.data->'taskId', 'type', records.data->'type',
        'metadata', jsonb_strip_nulls(jsonb_build_object(
          'model', records.data#>'{metadata,model}', 'providerCost', records.data#>'{metadata,providerCost}',
          'cost', records.data#>'{metadata,cost}'
        ))
      )) FROM records JOIN visible_tasks ON visible_tasks.id = records.data->>'taskId'
      WHERE records.collection = 'assets'
      UNION ALL
      SELECT 'generatedVersions', jsonb_strip_nulls(jsonb_build_object(
        'id', data->'id', 'taskId', data->'taskId', 'jobId', data->'jobId',
        'promptOptimizationItemId', data->'promptOptimizationItemId', 'assetId', data->'assetId',
        'slotId', data->'slotId', 'pipelineVersion', data->'pipelineVersion',
        'imageType', data->'imageType', 'sourceType', data->'sourceType', 'status', data->'status',
        'selectionCount', data->'selectionCount', 'isSelected', data->'isSelected',
        'downloadCount', data->'downloadCount',
        'createdAt', data->'createdAt', 'versionNumber', data->'versionNumber'
      )) FROM visible_versions
      UNION ALL
      SELECT 'generationJobs', jsonb_strip_nulls(jsonb_build_object(
        'id', records.data->'id', 'taskId', records.data->'taskId',
        'promptOptimizationItemId', records.data->'promptOptimizationItemId',
        'repairOfVersionId', records.data->'repairOfVersionId', 'fidelityRepairPlan', records.data->'fidelityRepairPlan',
        'pipelineVersion', records.data->'pipelineVersion',
        'modelConfig', jsonb_strip_nulls(jsonb_build_object('model', records.data#>'{modelConfig,model}')),
        'imageType', records.data->'imageType', 'createdAt', records.data->'createdAt',
        'slots', COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
          'id', slot->'id', 'versionId', slot->'versionId', 'attemptCount', slot->'attemptCount',
          'startedAt', slot->'startedAt', 'completedAt', slot->'completedAt',
          'billing', jsonb_strip_nulls(jsonb_build_object('cost', slot#>'{billing,cost}')),
          'usage', jsonb_strip_nulls(jsonb_build_object('cost', slot#>'{usage,cost}'))
        )) ORDER BY ordinality)
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(records.data->'slots') = 'array' THEN records.data->'slots' ELSE '[]'::jsonb END)
        WITH ORDINALITY AS slots(slot, ordinality)), '[]'::jsonb)
      )) FROM visible_jobs AS records
      UNION ALL
      SELECT 'generationOutcomes', jsonb_strip_nulls(jsonb_build_object(
        'id', records.data->'id', 'versionId', records.data->'versionId', 'outcome', records.data->'outcome'
      )) FROM records JOIN visible_versions ON visible_versions.id = records.data->>'versionId'
      WHERE records.collection = 'generationOutcomes'
      UNION ALL
      SELECT 'promptOptimizationPlans', jsonb_strip_nulls(jsonb_build_object(
        'id', records.data->'id', 'taskId', records.data->'taskId',
        'pipelineVersion', records.data->'pipelineVersion',
        'brief', jsonb_strip_nulls(jsonb_build_object('category', records.data#>'{brief,category}'))
      )) FROM visible_plans AS records
      UNION ALL
      SELECT 'promptOptimizationItems', jsonb_strip_nulls(jsonb_build_object(
        'id', records.data->'id', 'taskId', records.data->'taskId', 'planId', records.data->'planId',
        'pipelineVersion', records.data->'pipelineVersion', 'slotType', records.data->'slotType',
        'englishAdCopy', records.data->'englishAdCopy',
        'copy', jsonb_strip_nulls(jsonb_build_object(
          'text', records.data#>'{copy,text}', 'factRefs', records.data#>'{copy,factRefs}',
          'factRef', records.data#>'{copy,factRef}'
        ))
      )) FROM records
      WHERE records.collection = 'promptOptimizationItems' AND (
        EXISTS (SELECT 1 FROM visible_tasks WHERE visible_tasks.id = records.data->>'taskId')
        OR EXISTS (SELECT 1 FROM visible_item_ids WHERE visible_item_ids.id = records.id)
        OR EXISTS (SELECT 1 FROM visible_plans WHERE visible_plans.id = records.data->>'planId')
      )
      UNION ALL
      SELECT 'verificationReports', jsonb_strip_nulls(jsonb_build_object(
        'id', records.data->'id', 'versionId', records.data->'versionId',
        'createdAt', records.data->'createdAt', 'checks', records.data->'checks'
      )) FROM records JOIN visible_versions ON visible_versions.id = records.data->>'versionId'
      WHERE records.collection = 'verificationReports'
      UNION ALL
      SELECT 'productCards', jsonb_strip_nulls(jsonb_build_object(
        'id', records.data->'id', 'category', records.data->'category'
      )) FROM records JOIN visible_cards ON visible_cards.id = records.id
      WHERE records.collection = 'productCards'
    ) projected
  `, [actorId, isAdmin]);
  const database = {
    tasks: [], assets: [], generatedVersions: [], generationJobs: [], generationOutcomes: [],
    promptOptimizationPlans: [], promptOptimizationItems: [], verificationReports: [], productCards: []
  };
  for (const row of result.rows) database[row.collection].push(row.data);
  return database;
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
  readGenerationAdoptionMetricsDatabase,
  readTaskListDatabase,
  readTaskWorkspaceSummaryDatabase,
  readUserById,
  releaseGenerationSlotClaim,
  releaseVisualAnnotationProject,
  renewGenerationSlotClaim,
  updateDatabase,
  writeDatabase
};
