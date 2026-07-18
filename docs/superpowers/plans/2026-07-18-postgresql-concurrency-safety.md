# PostgreSQL Concurrency Safety Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make PostgreSQL FRAME's only runtime store and guarantee that concurrent read-modify-write operations cannot lose committed updates.

**Architecture:** Keep the existing `readDatabase`/`writeDatabase`/`updateDatabase` business boundary, but route it directly to one PostgreSQL repository. Every mutation uses one client, explicit `READ COMMITTED`, transaction-local timeouts, a fixed transaction advisory lock, and JSONB-aware differential UPSERT/DELETE operations. All storage-backed verification scripts run against isolated temporary PostgreSQL databases.

**Tech Stack:** Node.js CommonJS, Express 5, `pg` 8, PostgreSQL 16, Docker Compose, assertion-based verification scripts

## Global Constraints

- PostgreSQL is the only runtime and automated integration-test storage.
- Preserve the public repository functions `ensureDatabase()`, `readDatabase()`, `writeDatabase(data)`, and `updateDatabase(updater)`.
- Use `READ COMMITTED`, `FRAME_WRITE_LOCK_NAMESPACE = 1179795789`, and `FRAME_WRITE_LOCK_ID = 1` for every full-database mutation.
- Default `lock_timeout` is 3000 ms; default `statement_timeout` is 15000 ms; lock timeout must remain lower.
- All SQL inside a transaction uses the same checked-out client.
- Updaters may perform local computation but no Provider, filesystem, HTTP, polling, timer, or other external I/O.
- `records.created_at` and `records.updated_at` come from `transaction_timestamp()`; business JSON timestamps remain inside `data`.
- PostgreSQL JSONB equality is the final no-change guard.
- Do not modify unrelated user files or the untracked historical plan at `docs/superpowers/plans/2026-07-17-postgresql-storage-migration.md`.

---

### Task 1: Isolated PostgreSQL Verification Runner

**Files:**
- Create: `server/scripts/runWithPostgres.js`
- Test: `server/scripts/verifyRuntimeConfig.js`

**Interfaces:**
- Consumes: `DATABASE_URL` or the local Docker default `postgresql://frame:frame_dev_password@127.0.0.1:5432/frame`
- Produces: `node server/scripts/runWithPostgres.js <script-path>`; the child receives an isolated `DATABASE_URL`

- [ ] **Step 1: Add a failing runner contract to the runtime verification**

Add these imports and assertions to `server/scripts/verifyRuntimeConfig.js` before its final success output:

```js
const fs = require("fs");
const path = require("path");

const postgresRunnerPath = path.join(__dirname, "runWithPostgres.js");
expect(fs.existsSync(postgresRunnerPath), "PostgreSQL verification runner should exist");
const postgresRunnerSource = fs.readFileSync(postgresRunnerPath, "utf8");
expect(postgresRunnerSource.includes("CREATE DATABASE"), "Runner should create an isolated PostgreSQL database");
expect(postgresRunnerSource.includes("DROP DATABASE IF EXISTS"), "Runner should remove its isolated PostgreSQL database");
expect(postgresRunnerSource.includes("DATABASE_URL"), "Runner should pass the isolated URL to the child script");
```

- [ ] **Step 2: Run the contract and verify RED**

Run: `node server/scripts/verifyRuntimeConfig.js`

Expected: FAIL with `PostgreSQL verification runner should exist`.

- [ ] **Step 3: Implement the temporary-database runner**

Create `server/scripts/runWithPostgres.js` with this structure:

```js
const path = require("path");
const { spawn } = require("child_process");
const { Pool } = require("pg");

function safeIdentifier(value) {
  return String(value).replace(/[^a-zA-Z0-9_]/g, "_");
}

function runChild(scriptPath, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      env,
      stdio: "inherit"
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
}

async function main() {
  const requestedScript = process.argv[2];
  if (!requestedScript) throw new Error("Usage: node server/scripts/runWithPostgres.js <script-path>");

  const scriptPath = path.resolve(process.cwd(), requestedScript);
  const adminUrl = process.env.TEST_DATABASE_ADMIN_URL
    || process.env.DATABASE_URL
    || "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame";
  const databaseName = safeIdentifier(`frame_verify_${path.basename(scriptPath, ".js")}_${process.pid}_${Date.now()}`);
  const verificationUrl = new URL(adminUrl);
  verificationUrl.pathname = `/${databaseName}`;
  const adminPool = new Pool({ connectionString: adminUrl });

  try {
    await adminPool.query(`CREATE DATABASE ${databaseName}`);
    const result = await runChild(scriptPath, {
      ...process.env,
      DATABASE_URL: verificationUrl.toString()
    });
    if (result.code !== 0) process.exitCode = result.code || 1;
  } finally {
    await adminPool.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
    await adminPool.end();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
```

Do not interpolate user input into the identifier: `safeIdentifier` must be used before both database statements.

- [ ] **Step 4: Run the contract and runner smoke check**

Run: `node server/scripts/verifyRuntimeConfig.js`

Expected: PASS and JSON `{ "ok": true, ... }`.

Run: `node server/scripts/runWithPostgres.js server/scripts/verifyRuntimeConfig.js`

Expected: PASS, followed by successful temporary database cleanup.

- [ ] **Step 5: Commit**

```bash
git add server/scripts/runWithPostgres.js server/scripts/verifyRuntimeConfig.js
git commit -m "test: add isolated PostgreSQL verification runner"
```

### Task 2: Transactional PostgreSQL Repository

**Files:**
- Rewrite: `server/scripts/verifyPostgresStorage.js`
- Create: `server/repositories/collectionCatalog.js`
- Create: `server/repositories/postgresConcurrency.js`
- Modify: `server/repositories/postgresRepository.js`
- Modify: `server/repositories/storageRepository.js`
- Modify: `server/services/authService.js`
- Test: `server/scripts/verifyPostgresStorage.js`

**Interfaces:**
- Consumes: isolated `DATABASE_URL` supplied by `runWithPostgres.js`
- Produces: repeatable evidence and implementation for concurrency, rollback, JSONB equality, timestamps, timeouts, and lock-key reuse

- [ ] **Step 1: Replace migration-era verification with repository behavior tests**

Rewrite `server/scripts/verifyPostgresStorage.js` so `main()` performs these concrete cases against the isolated database:

```js
const assert = require("assert");

async function main() {
  assert(process.env.DATABASE_URL, "DATABASE_URL is required for PostgreSQL verification");
  const repository = require("../repositories/postgresRepository");
  await repository.ensureDatabase();

  await repository.writeDatabase({
    tasks: [{ id: "task_base", title: "Base", createdAt: "2099-01-01T00:00:00.000Z" }]
  });

  const before = await repository.getPool().query(
    "SELECT data, created_at, updated_at FROM records WHERE collection = $1 AND id = $2",
    ["tasks", "task_base"]
  );
  assert.notStrictEqual(
    before.rows[0].created_at.toISOString(),
    "2099-01-01T00:00:00.000Z",
    "Storage timestamps must come from PostgreSQL"
  );

  let releaseFirst;
  let firstEntered;
  const firstEnteredPromise = new Promise((resolve) => { firstEntered = resolve; });
  const holdFirst = new Promise((resolve) => { releaseFirst = resolve; });
  const first = repository.updateDatabase(async (db) => {
    firstEntered();
    await holdFirst;
    return { ...db, tasks: [{ id: "task_first", title: "First" }, ...db.tasks] };
  });
  await firstEnteredPromise;
  let secondEntered;
  const secondEnteredPromise = new Promise((resolve) => { secondEntered = resolve; });
  const second = repository.updateDatabase((db) => {
    secondEntered();
    return {
      ...db,
      tasks: [{ id: "task_second", title: "Second" }, ...db.tasks]
    };
  });
  await Promise.race([
    secondEnteredPromise,
    new Promise((resolve) => setTimeout(resolve, 50))
  ]);
  releaseFirst();
  await Promise.all([first, second]);

  const afterConcurrent = await repository.readDatabase();
  assert(afterConcurrent.tasks.some((item) => item.id === "task_first"), "First concurrent write should remain");
  assert(afterConcurrent.tasks.some((item) => item.id === "task_second"), "Second concurrent write should see and preserve the first commit");

  const beforeRollback = await repository.readDatabase();
  await assert.rejects(
    repository.updateDatabase(() => { throw new Error("rollback-contract"); }),
    /rollback-contract/
  );
  assert.deepStrictEqual(await repository.readDatabase(), beforeRollback, "Failed updater should roll back completely");

  const timestampBeforeNoop = await repository.getPool().query(
    "SELECT updated_at FROM records WHERE collection = 'tasks' AND id = 'task_base'"
  );
  await repository.updateDatabase((db) => ({
    ...db,
    tasks: db.tasks.map((item) => item.id === "task_base"
      ? { createdAt: item.createdAt, title: item.title, id: item.id }
      : item)
  }));
  const timestampAfterNoop = await repository.getPool().query(
    "SELECT updated_at FROM records WHERE collection = 'tasks' AND id = 'task_base'"
  );
  assert.strictEqual(
    timestampAfterNoop.rows[0].updated_at.toISOString(),
    timestampBeforeNoop.rows[0].updated_at.toISOString(),
    "JSONB-equivalent data should not refresh updated_at"
  );

  console.log(JSON.stringify({ ok: true, cases: 7 }, null, 2));
  await repository.closePool();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
```

Add two more cases in the same script:

```js
await repository.updateDatabase((db) => ({
  ...db,
  tasks: db.tasks.filter((item) => item.id !== "task_first")
}));
assert(!(await repository.readDatabase()).tasks.some((item) => item.id === "task_first"), "Deleted record should be removed precisely");

const unchangedBase = await repository.getPool().query(
  "SELECT created_at FROM records WHERE collection = 'tasks' AND id = 'task_base'"
);
assert.strictEqual(unchangedBase.rowCount, 1, "Differential write should not rebuild unchanged records");
```

Add a real lock-timeout case using the same centralized constants:

```js
const {
  FRAME_WRITE_LOCK_ID,
  FRAME_WRITE_LOCK_NAMESPACE,
  timeoutConfig
} = require("../repositories/postgresConcurrency");

assert.throws(
  () => timeoutConfig({ POSTGRES_LOCK_TIMEOUT_MS: "3000", POSTGRES_STATEMENT_TIMEOUT_MS: "3000" }),
  (error) => error.code === "DATABASE_CONFIGURATION_ERROR",
  "Lock timeout must remain lower than statement timeout"
);

const lockHolder = await repository.getPool().connect();
await lockHolder.query("BEGIN");
await lockHolder.query("SELECT pg_advisory_xact_lock($1, $2)", [FRAME_WRITE_LOCK_NAMESPACE, FRAME_WRITE_LOCK_ID]);
const previousLockTimeout = process.env.POSTGRES_LOCK_TIMEOUT_MS;
const previousStatementTimeout = process.env.POSTGRES_STATEMENT_TIMEOUT_MS;
process.env.POSTGRES_LOCK_TIMEOUT_MS = "25";
process.env.POSTGRES_STATEMENT_TIMEOUT_MS = "500";
try {
  await assert.rejects(
    repository.updateDatabase((db) => db),
    (error) => error.code === "DATABASE_BUSY"
  );
  const snapshot = await repository.readDatabase();
  await assert.rejects(
    repository.writeDatabase(snapshot),
    (error) => error.code === "DATABASE_BUSY"
  );
} finally {
  if (previousLockTimeout === undefined) delete process.env.POSTGRES_LOCK_TIMEOUT_MS;
  else process.env.POSTGRES_LOCK_TIMEOUT_MS = previousLockTimeout;
  if (previousStatementTimeout === undefined) delete process.env.POSTGRES_STATEMENT_TIMEOUT_MS;
  else process.env.POSTGRES_STATEMENT_TIMEOUT_MS = previousStatementTimeout;
  await lockHolder.query("ROLLBACK");
  lockHolder.release();
}
```

- [ ] **Step 2: Run the new repository contract and verify RED**

Run: `node server/scripts/runWithPostgres.js server/scripts/verifyPostgresStorage.js`

Expected: FAIL because the current repository loses one concurrent update, trusts business timestamps, refreshes unchanged rows, and does not export `closePool()`.

- [ ] **Step 3: Create the collection catalog**

Create `server/repositories/collectionCatalog.js`:

```js
const COLLECTIONS = Object.freeze([
  "users",
  "referenceAssets",
  "tasks",
  "assets",
  "generationJobs",
  "generatedVersions",
  "promptOptimizationPlans",
  "promptOptimizationItems",
  "verificationReports",
  "revisionBatches",
  "revisionRequests",
  "reviewRecords",
  "precisionItems",
  "precisionOperations",
  "performanceFeedback",
  "auditLogs"
]);

function emptyDatabase() {
  return Object.fromEntries(COLLECTIONS.map((collection) => [collection, []]));
}

function normalizeDatabase(data = {}) {
  return Object.fromEntries(COLLECTIONS.map((collection) => [
    collection,
    Array.isArray(data[collection]) ? data[collection] : []
  ]));
}

module.exports = { COLLECTIONS, emptyDatabase, normalizeDatabase };
```

- [ ] **Step 4: Create the transaction boundary and fixed lock definition**

Create `server/repositories/postgresConcurrency.js`:

```js
const FRAME_WRITE_LOCK_NAMESPACE = 1179795789;
const FRAME_WRITE_LOCK_ID = 1;
const DEFAULT_LOCK_TIMEOUT_MS = 3000;
const DEFAULT_STATEMENT_TIMEOUT_MS = 15000;

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function timeoutConfig(env = process.env) {
  const lockTimeoutMs = positiveInteger(env.POSTGRES_LOCK_TIMEOUT_MS, DEFAULT_LOCK_TIMEOUT_MS);
  const statementTimeoutMs = positiveInteger(env.POSTGRES_STATEMENT_TIMEOUT_MS, DEFAULT_STATEMENT_TIMEOUT_MS);
  if (lockTimeoutMs >= statementTimeoutMs) {
    const error = new Error("POSTGRES_LOCK_TIMEOUT_MS must be lower than POSTGRES_STATEMENT_TIMEOUT_MS");
    error.code = "DATABASE_CONFIGURATION_ERROR";
    throw error;
  }
  return { lockTimeoutMs, statementTimeoutMs };
}

async function beginWriteTransaction(client, env = process.env) {
  const { lockTimeoutMs, statementTimeoutMs } = timeoutConfig(env);
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await client.query("SELECT set_config('lock_timeout', $1, true)", [`${lockTimeoutMs}ms`]);
  await client.query("SELECT set_config('statement_timeout', $1, true)", [`${statementTimeoutMs}ms`]);
  await client.query("SELECT pg_advisory_xact_lock($1, $2)", [FRAME_WRITE_LOCK_NAMESPACE, FRAME_WRITE_LOCK_ID]);
}

module.exports = {
  DEFAULT_LOCK_TIMEOUT_MS,
  DEFAULT_STATEMENT_TIMEOUT_MS,
  FRAME_WRITE_LOCK_ID,
  FRAME_WRITE_LOCK_NAMESPACE,
  beginWriteTransaction,
  timeoutConfig
};
```

- [ ] **Step 5: Implement one-client reads and differential writes**

Refactor `server/repositories/postgresRepository.js` so internal helpers accept a queryable client and mutations use this outline:

```js
const { isDeepStrictEqual } = require("util");

function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: databaseUrl(), allowExitOnIdle: true });
  }
  return pool;
}

async function readDatabaseWith(queryable) {
  const normalized = emptyDatabase();
  const result = await queryable.query("SELECT collection, data FROM records ORDER BY collection, id");
  for (const row of result.rows) {
    if (normalized[row.collection]) normalized[row.collection].push(row.data);
  }
  return normalized;
}

function recordMap(database) {
  const records = new Map();
  for (const collection of COLLECTIONS) {
    for (const record of database[collection]) {
      const id = String(record?.id || "");
      if (id) records.set(`${collection}\u0000${id}`, { collection, id, data: record });
    }
  }
  return records;
}

async function applyDifference(client, previous, next) {
  const before = recordMap(previous);
  const after = recordMap(next);
  for (const [key, record] of after) {
    const existing = before.get(key);
    if (existing && isDeepStrictEqual(existing.data, record.data)) continue;
    await client.query(
      `INSERT INTO records (collection, id, data, created_at, updated_at)
       VALUES ($1, $2, $3::jsonb, transaction_timestamp(), transaction_timestamp())
       ON CONFLICT (collection, id) DO UPDATE SET
         data = EXCLUDED.data,
         updated_at = transaction_timestamp()
       WHERE records.data IS DISTINCT FROM EXCLUDED.data`,
      [record.collection, record.id, JSON.stringify(record.data)]
    );
  }
  for (const [key, record] of before) {
    if (!after.has(key)) {
      await client.query("DELETE FROM records WHERE collection = $1 AND id = $2", [record.collection, record.id]);
    }
  }
}

function mapDatabaseError(error) {
  if (error?.code === "55P03") {
    error.databaseCode = error.code;
    error.status = 503;
    error.code = "DATABASE_BUSY";
  } else if (error?.code === "57014") {
    error.databaseCode = error.code;
    error.status = 503;
    error.code = "DATABASE_TIMEOUT";
  }
  return error;
}

async function mutateDatabase(updater) {
  await ensureDatabase();
  const client = await getPool().connect();
  try {
    await beginWriteTransaction(client);
    const current = await readDatabaseWith(client);
    const next = normalizeDatabase(await updater(current));
    await applyDifference(client, current, next);
    await client.query("COMMIT");
    return next;
  } catch (error) {
    await client.query("ROLLBACK").catch((rollbackError) => {
      console.error("PostgreSQL rollback failed", rollbackError);
    });
    throw mapDatabaseError(error);
  } finally {
    client.release();
  }
}

async function updateDatabase(updater) {
  return mutateDatabase(updater);
}

async function writeDatabase(data) {
  return mutateDatabase(() => data);
}

async function closePool() {
  if (!pool) return;
  const activePool = pool;
  pool = undefined;
  databaseReady = undefined;
  await activePool.end();
}
```

`readDatabase()` calls `ensureDatabase()` and `readDatabaseWith(getPool())`. Export `closePool`, `getPool`, and the four existing public functions.

- [ ] **Step 6: Remove the process-local mutation queue**

Replace `server/repositories/storageRepository.js` with direct PostgreSQL delegation:

```js
const postgresRepository = require("./postgresRepository");

module.exports = {
  ensureDatabase: postgresRepository.ensureDatabase,
  readDatabase: postgresRepository.readDatabase,
  updateDatabase: postgresRepository.updateDatabase,
  writeDatabase: postgresRepository.writeDatabase
};
```

- [ ] **Step 7: Move password hashing outside the write transaction**

In `server/services/authService.js`, compute hashes before `updateDatabase`:

```js
const passwordHash = await bcrypt.hash(password, 10);
await updateDatabase((db) => {
  // uniqueness validation remains inside the locked transaction
  createdUser = {
    id: createId("user"),
    name,
    email,
    passwordHash,
    role,
    status: "active",
    createdAt: now,
    updatedAt: now
  };
  // return the existing appendAuditLog result
});
```

Apply the same pattern to `resetDefaultAdminPassword`: hash `DEFAULT_ADMIN_PASSWORD` before entering `updateDatabase`, then synchronously map the users.

- [ ] **Step 8: Run GREEN repository verification**

Run: `node server/scripts/runWithPostgres.js server/scripts/verifyPostgresStorage.js`

Expected: PASS with all concurrency, rollback, timestamp, delete, and no-op cases.

Run: `node server/scripts/verifyRuntimeConfig.js`

Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add server/repositories/collectionCatalog.js server/repositories/postgresConcurrency.js server/repositories/postgresRepository.js server/repositories/storageRepository.js server/services/authService.js server/scripts/verifyPostgresStorage.js
git commit -m "feat: make PostgreSQL writes transaction-safe"
```

### Task 3: PostgreSQL-Only Runtime Configuration

**Files:**
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `server/scripts/verifyRuntimeConfig.js`
- Modify: `.env.example`
- Modify: `package.json`
- Modify mechanically: `package-lock.json`
- Delete: `server/repositories/jsonRepository.js`
- Delete: `server/repositories/sqliteRepository.js`
- Delete: `server/scripts/migrateSqliteToPostgres.js`
- Test: `server/scripts/verifyRuntimeConfig.js`

**Interfaces:**
- Consumes: required `DATABASE_URL`
- Produces: runtime validation with no storage-driver branching

- [ ] **Step 1: Change runtime verification expectations first**

Replace storage-driver cases in `server/scripts/verifyRuntimeConfig.js` with:

```js
const missingDatabase = validateRuntimeConfig({ NODE_ENV: "development", AI_PROVIDER: "mock" });
expect(missingDatabase.errors.some((message) => message.includes("DATABASE_URL")), "DATABASE_URL should always be required");

const postgresDevelopment = validateRuntimeConfig({
  NODE_ENV: "development",
  DATABASE_URL: "postgresql://frame:frame_dev_password@127.0.0.1:5432/frame",
  AI_PROVIDER: "mock"
});
expect(postgresDevelopment.errors.length === 0, `Expected valid PostgreSQL config: ${postgresDevelopment.errors.join(", ")}`);

```

Update every remaining valid test environment in this script to include `DATABASE_URL`; remove expectations for `STORAGE_DRIVER=json`.

- [ ] **Step 2: Run verification and confirm RED**

Run: `node server/scripts/verifyRuntimeConfig.js`

Expected: FAIL because `DATABASE_URL` is still conditional and storage-driver validation still exists.

- [ ] **Step 3: Make PostgreSQL configuration unconditional**

In `server/config/validateRuntimeConfig.js`:

```js
if (!env.DATABASE_URL) errors.push("DATABASE_URL is required");
```

Remove `SUPPORTED_STORAGE_DRIVERS`, `storageDriver`, all driver validation, the JSON production rejection, and `storageDriver` from the returned object. Preserve Provider, authentication, origin, upload, and fidelity validation.

Add timeout validation:

```js
const lockTimeout = Number(env.POSTGRES_LOCK_TIMEOUT_MS || 3000);
const statementTimeout = Number(env.POSTGRES_STATEMENT_TIMEOUT_MS || 15000);
if (!Number.isInteger(lockTimeout) || lockTimeout < 1) errors.push("POSTGRES_LOCK_TIMEOUT_MS must be a positive integer");
if (!Number.isInteger(statementTimeout) || statementTimeout < 1) errors.push("POSTGRES_STATEMENT_TIMEOUT_MS must be a positive integer");
if (Number.isInteger(lockTimeout) && Number.isInteger(statementTimeout) && lockTimeout >= statementTimeout) {
  errors.push("POSTGRES_LOCK_TIMEOUT_MS must be lower than POSTGRES_STATEMENT_TIMEOUT_MS");
}
```

- [ ] **Step 4: Remove obsolete runtime files and dependency**

Delete:

```text
server/repositories/jsonRepository.js
server/repositories/sqliteRepository.js
server/scripts/migrateSqliteToPostgres.js
```

Run: `npm uninstall better-sqlite3`

Remove `db:migrate:sqlite-to-postgres` from `package.json` and remove `STORAGE_DRIVER` from `.env.example`. Add:

```env
POSTGRES_LOCK_TIMEOUT_MS=3000
POSTGRES_STATEMENT_TIMEOUT_MS=15000
```

- [ ] **Step 5: Verify configuration and stale references**

Run: `node server/scripts/verifyRuntimeConfig.js`

Expected: PASS.

Run:

```powershell
rg -n "better-sqlite3|sqliteRepository|jsonRepository|migrateSqliteToPostgres|db:migrate:sqlite-to-postgres|STORAGE_DRIVER" package.json package-lock.json .env.example server
```

Expected: no matches.

- [ ] **Step 6: Commit**

```bash
git add server/config/validateRuntimeConfig.js server/scripts/verifyRuntimeConfig.js .env.example package.json package-lock.json server/repositories server/scripts/migrateSqliteToPostgres.js
git commit -m "refactor: remove non-PostgreSQL storage drivers"
```

### Task 4: Convert Storage-Backed Verification Scripts

**Files:**
- Modify: `server/scripts/verifyAsyncGeneration.js`
- Modify: `server/scripts/verifyHttpApi.js`
- Modify: `server/scripts/verifyPhase3.js`
- Modify: `server/scripts/verifyPhase4.js`
- Modify: `server/scripts/verifyPrecisionDomain.js`
- Modify: `server/scripts/verifyPrecisionHttp.js`
- Modify: `server/scripts/verifyPrecisionProvider.js`
- Modify: `server/scripts/verifyPromptOptimization.js`
- Modify: `server/scripts/verifyReferenceLibrary.js`
- Modify: `server/scripts/verifyRevisionBatches.js`
- Modify: `package.json`
- Test: all scripts above

**Interfaces:**
- Consumes: isolated `DATABASE_URL` from Task 1 runner
- Produces: every storage-backed verification running against real PostgreSQL

- [ ] **Step 1: Remove per-script driver selection**

In each listed script, delete assignments such as:

```js
process.env.STORAGE_DRIVER = "json";
process.env.STORAGE_DRIVER = "sqlite";
```

Keep temporary `STORAGE_DIR` setup because uploads still need test isolation. At the start of each `main()` add:

```js
if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for this verification");
```

In `verifyPhase4.js`, remove `getStorageDriverName`, remove the `sqlite` assertion, rename fixture text from “SQLite” to “PostgreSQL”, and report `storage: "postgres"` in its final JSON.

In `verifyHttpApi.js`, replace driver branching with:

```js
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for HTTP verification");
```

Pass `DATABASE_URL: databaseUrl` unconditionally to the child environment and remove `STORAGE_DRIVER` from that environment.

- [ ] **Step 2: Route storage-backed npm scripts through the runner**

Update these `package.json` scripts to use the runner:

```json
{
  "verify:postgres": "node server/scripts/runWithPostgres.js server/scripts/verifyPostgresStorage.js",
  "verify:phase4": "node server/scripts/runWithPostgres.js server/scripts/verifyPhase4.js",
  "verify:phase3": "node server/scripts/runWithPostgres.js server/scripts/verifyPhase3.js",
  "verify:async-generation": "node server/scripts/runWithPostgres.js server/scripts/verifyAsyncGeneration.js",
  "verify:revision-batches": "node server/scripts/runWithPostgres.js server/scripts/verifyRevisionBatches.js",
  "verify:reference-library": "node server/scripts/runWithPostgres.js server/scripts/verifyReferenceLibrary.js",
  "verify:prompt-optimization": "node server/scripts/runWithPostgres.js server/scripts/verifyPromptOptimization.js",
  "verify:http": "node server/scripts/runWithPostgres.js server/scripts/verifyHttpApi.js",
  "verify:precision-domain": "node server/scripts/runWithPostgres.js server/scripts/verifyPrecisionDomain.js",
  "verify:precision-http": "node server/scripts/runWithPostgres.js server/scripts/verifyPrecisionHttp.js",
  "verify:precision-provider": "node server/scripts/runWithPostgres.js server/scripts/verifyPrecisionProvider.js"
}
```

Keep purely static/provider-contract scripts direct. Ensure the top-level `verify` script includes `verify:postgres` before other storage-backed checks.

- [ ] **Step 3: Run each migrated verification independently**

Run:

```powershell
npm run verify:postgres
npm run verify:phase3
npm run verify:phase4
npm run verify:async-generation
npm run verify:revision-batches
npm run verify:reference-library
npm run verify:prompt-optimization
npm run verify:http
npm run verify:precision-domain
npm run verify:precision-http
npm run verify:precision-provider
```

Expected: every command exits 0 and its temporary database is dropped.

- [ ] **Step 4: Fix failures one script at a time**

For a failing script, preserve its business assertions and only replace storage setup/cleanup. If a child process holds a connection, terminate and await it before the wrapper drops the database. Do not weaken assertions to make PostgreSQL pass.

- [ ] **Step 5: Commit**

```bash
git add package.json server/scripts/verifyAsyncGeneration.js server/scripts/verifyHttpApi.js server/scripts/verifyPhase3.js server/scripts/verifyPhase4.js server/scripts/verifyPrecisionDomain.js server/scripts/verifyPrecisionHttp.js server/scripts/verifyPrecisionProvider.js server/scripts/verifyPromptOptimization.js server/scripts/verifyReferenceLibrary.js server/scripts/verifyRevisionBatches.js
git commit -m "test: run storage verification on PostgreSQL"
```

### Task 5: Runtime Documentation and Full Regression

**Files:**
- Modify: `README.md`
- Modify: `ARCHITECTURE.md`
- Modify: `PROJECT_ROADMAP.md`
- Modify: `.env.example`
- Test: full project verification

**Interfaces:**
- Produces: PostgreSQL-only operator guidance consistent with runtime behavior

- [ ] **Step 1: Update current documentation**

In `README.md` and `ARCHITECTURE.md`:

- State PostgreSQL is the only runtime storage.
- Remove SQLite/JSON fallback, migration, and `STORAGE_DRIVER` instructions.
- Document `DATABASE_URL`, `POSTGRES_LOCK_TIMEOUT_MS=3000`, and `POSTGRES_STATEMENT_TIMEOUT_MS=15000`.
- State that PostgreSQL must be running before `npm run verify`.
- Explain that writes use a transaction-scoped global advisory lock and are intended for a 3–10 person single-instance pilot.
- Preserve warnings about in-memory sessions and local upload storage.

In `PROJECT_ROADMAP.md`, replace future SQLite session/storage language with PostgreSQL-backed session and backup language. Do not rewrite dated historical spec/plan documents.

- [ ] **Step 2: Run static stale-reference checks**

Run:

```powershell
rg -n "STORAGE_DRIVER|better-sqlite3|sqliteRepository|jsonRepository|migrateSqliteToPostgres|db:migrate:sqlite-to-postgres" package.json package-lock.json .env.example README.md ARCHITECTURE.md PROJECT_ROADMAP.md server
```

Expected: no matches.

- [ ] **Step 3: Run syntax and configuration verification**

Run:

```powershell
node --check server/repositories/collectionCatalog.js
node --check server/repositories/postgresConcurrency.js
node --check server/repositories/postgresRepository.js
node --check server/repositories/storageRepository.js
node --check server/scripts/runWithPostgres.js
npm run encoding:check
npm run verify:config
```

Expected: all commands exit 0.

- [ ] **Step 4: Run the full regression suite**

Run: `npm run verify`

Expected: exit 0; every offline/static check and every isolated PostgreSQL integration check passes with no billable Provider request.

- [ ] **Step 5: Inspect the final diff**

Run:

```powershell
git status --short
git diff --check
git diff --stat
```

Expected: only files named by this plan are changed; no whitespace errors; unrelated existing untracked files remain untouched.

- [ ] **Step 6: Commit**

```bash
git add README.md ARCHITECTURE.md PROJECT_ROADMAP.md .env.example
git commit -m "docs: document PostgreSQL-only runtime"
```

## Final Acceptance Checklist

- [ ] PostgreSQL is the only runtime storage and `DATABASE_URL` is always required.
- [ ] Two concurrent repository writers preserve both changes across independent connections.
- [ ] Every mutation uses explicit `READ COMMITTED`, fixed transaction advisory lock, and one client.
- [ ] No-op JSONB writes preserve `updated_at`; storage timestamps come from PostgreSQL.
- [ ] Failed updaters roll back all inserts, updates, and deletes.
- [ ] SQLite/JSON repositories, migration command, and native dependency are removed.
- [ ] Storage-backed verification scripts use isolated real PostgreSQL databases.
- [ ] `npm run verify` passes without billable Provider calls.
- [ ] Existing unrelated working-tree files are untouched.
