# PostgreSQL Storage Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run PostgreSQL locally through Docker, make it the default storage driver, and migrate the existing SQLite records without changing application business models.

**Architecture:** Keep `storageRepository` as the sole storage boundary. Add a `postgresRepository` with the same interface as the existing SQLite repository and use PostgreSQL's single `records` table with JSONB payloads. Add an explicit, transactional SQLite-to-PostgreSQL command; it never runs during application startup.

**Tech Stack:** Node.js, `pg`, `better-sqlite3`, Docker Compose, PostgreSQL 16, existing script-based Node verification.

## Global Constraints

- `records(collection, id, data, created_at, updated_at)` remains the only persistence model; do not split domain objects into new tables.
- `STORAGE_DRIVER=postgres` is the documented default; `sqlite` and `json` remain supported explicit drivers.
- PostgreSQL credentials only come from environment variables. Do not add secrets to tracked files.
- The migration reads but never deletes or modifies `server/storage/app.sqlite`.
- The migration UPSERT key is `(collection, id)` and preserves JSON payload plus timestamps.
- `npm run verify` remains usable without Docker; PostgreSQL-specific verification is an explicit separate command.

---

### Task 1: Define the local PostgreSQL runtime and configuration

**Files:**
- Create: `docker-compose.yml`
- Modify: `.env.example`
- Modify: `package.json`
- Modify: `README.md`

**Interfaces:**
- Produces `DATABASE_URL`, consumed by `server/repositories/postgresRepository.js`.
- Produces `npm run db:up`, `npm run db:down`, and `npm run db:migrate:sqlite-to-postgres` command entry points.

- [ ] **Step 1: Add the failing runtime-configuration assertion to `server/scripts/verifyPostgresStorage.js`**

```js
expect(fs.existsSync(path.join(projectRoot, "docker-compose.yml")), "PostgreSQL Compose runtime should exist");
expect(envExample.includes("STORAGE_DRIVER=postgres"), "PostgreSQL should be the documented default driver");
expect(envExample.includes("DATABASE_URL="), "PostgreSQL connection URL should be documented");
```

- [ ] **Step 2: Run the assertion before adding Compose files**

Run: `node server/scripts/verifyPostgresStorage.js`

Expected: fails with `PostgreSQL Compose runtime should exist`.

- [ ] **Step 3: Add the Docker and environment configuration**

Create `docker-compose.yml` with a `postgres:16-alpine` service, health check using `pg_isready`, named `postgres_data` volume, `5432:5432` port mapping, and environment variables `POSTGRES_DB`, `POSTGRES_USER`, and `POSTGRES_PASSWORD`. Add this `.env.example` section:

```text
# postgres is the default runtime. json and sqlite remain explicit fallbacks.
STORAGE_DRIVER=postgres
DATABASE_URL=postgresql://frame:frame_dev_password@127.0.0.1:5432/frame
POSTGRES_DB=frame
POSTGRES_USER=frame
POSTGRES_PASSWORD=frame_dev_password
```

Add package scripts:

```json
"db:up": "docker compose up -d postgres",
"db:down": "docker compose down",
"db:migrate:sqlite-to-postgres": "node server/scripts/migrateSqliteToPostgres.js",
"verify:postgres": "node server/scripts/verifyPostgresStorage.js"
```

- [ ] **Step 4: Re-run the configuration assertion**

Run: `node server/scripts/verifyPostgresStorage.js`

Expected: advances past the Docker and environment checks and fails on the not-yet-created PostgreSQL repository.

- [ ] **Step 5: Document local startup and migration**

Add README instructions:

```powershell
npm run db:up
npm run db:migrate:sqlite-to-postgres
npm run dev
```

State that the migration is safe to re-run, preserves the SQLite source file, and that `npm run db:down` preserves the Docker volume.

- [ ] **Step 6: Commit the runtime configuration**

```bash
git add docker-compose.yml .env.example package.json README.md server/scripts/verifyPostgresStorage.js
git commit -m "feat: add local PostgreSQL runtime configuration"
```

### Task 2: Add the PostgreSQL repository behind the storage boundary

**Files:**
- Create: `server/repositories/postgresRepository.js`
- Modify: `server/repositories/storageRepository.js`
- Modify: `server/scripts/verifyPostgresStorage.js`
- Modify: `package.json`

**Interfaces:**
- Produces `ensureDatabase()`, `readDatabase()`, `writeDatabase(data)`, and `updateDatabase(updater)` from `postgresRepository`.
- `storageRepository.getRepository()` maps `STORAGE_DRIVER=postgres` to `postgresRepository`.

- [ ] **Step 1: Extend the failing repository assertion**

```js
process.env.STORAGE_DRIVER = "postgres";
const storage = require("../repositories/storageRepository");
expect(storage.getStorageDriverName() === "postgres", "PostgreSQL should be a supported storage driver");
```

Add a test connection with a temporary `DATABASE_URL`, then assert an empty `readDatabase()` returns all `emptyDatabase` collections as arrays.

- [ ] **Step 2: Run the repository assertion**

Run: `npm run verify:postgres`

Expected: fails with `Unsupported storage driver: postgres`.

- [ ] **Step 3: Install the PostgreSQL client and implement the repository**

Run: `npm install pg`

Implement `server/repositories/postgresRepository.js` with a lazily-created `Pool` from `process.env.DATABASE_URL`. If the URL is absent, throw an error with `status = 500` and `code = "STORAGE_DRIVER_ERROR"`. In `ensureDatabase`, execute:

```sql
CREATE TABLE IF NOT EXISTS records (
  collection TEXT NOT NULL,
  id TEXT NOT NULL,
  data JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (collection, id)
);
CREATE INDEX IF NOT EXISTS idx_records_collection ON records(collection);
```

Implement `readDatabase` by selecting `data` for each collection in `emptyDatabase`; implement `writeDatabase` in one transaction by deleting each collection then batch-upserting each normalized record; implement `updateDatabase` by read-update-write, matching the current repository contract.

Add `postgres: postgresRepository` to `DRIVER_MODULES`.

- [ ] **Step 4: Re-run the repository assertion**

Run: `npm run verify:postgres`

Expected: PostgreSQL repository checks pass; any migration checks fail because the migration command does not yet exist.

- [ ] **Step 5: Commit the repository adapter**

```bash
git add package.json package-lock.json server/repositories/postgresRepository.js server/repositories/storageRepository.js server/scripts/verifyPostgresStorage.js
git commit -m "feat: add PostgreSQL storage repository"
```

### Task 3: Implement the transactional SQLite migration command

**Files:**
- Create: `server/scripts/migrateSqliteToPostgres.js`
- Modify: `server/repositories/postgresRepository.js`
- Modify: `server/scripts/verifyPostgresStorage.js`

**Interfaces:**
- Produces an executable command that exits `0` after a successful migration and emits a summary without sensitive values.
- Consumes `DATABASE_URL` and optional `SQLITE_MIGRATION_SOURCE`; the latter defaults to `server/storage/app.sqlite`.

- [ ] **Step 1: Add the failing migration assertion**

Create a temporary SQLite database with two `records` rows in different collections, invoke `migrateSqliteToPostgres.js` twice with `SQLITE_MIGRATION_SOURCE` set to that database, then assert PostgreSQL has exactly two rows and both original timestamps and JSON objects are unchanged.

- [ ] **Step 2: Run the migration assertion**

Run: `npm run verify:postgres`

Expected: fails because `server/scripts/migrateSqliteToPostgres.js` does not exist.

- [ ] **Step 3: Implement the migration script**

Open SQLite read-only with `new Database(sourcePath, { readonly: true })`; select `collection, id, data, created_at, updated_at` from `records`; reject a missing source file and malformed JSON payload with a non-zero exit code. Use a PostgreSQL transaction and this statement for every row:

```sql
INSERT INTO records (collection, id, data, created_at, updated_at)
VALUES ($1, $2, $3::jsonb, $4, $5)
ON CONFLICT (collection, id) DO UPDATE SET
  data = EXCLUDED.data,
  created_at = EXCLUDED.created_at,
  updated_at = EXCLUDED.updated_at;
```

After commit, print JSON containing only `sourcePath`, `totalRecords`, and per-collection counts. Roll back before setting `process.exitCode = 1` on any failure.

- [ ] **Step 4: Re-run the migration assertion**

Run: `npm run verify:postgres`

Expected: migration test passes twice with two PostgreSQL rows; the second run does not add rows.

- [ ] **Step 5: Commit the migration command**

```bash
git add server/scripts/migrateSqliteToPostgres.js server/repositories/postgresRepository.js server/scripts/verifyPostgresStorage.js
git commit -m "feat: migrate SQLite records to PostgreSQL"
```

### Task 4: Verify the default PostgreSQL application path and migrate local data

**Files:**
- Modify: `server/scripts/verifyHttpApi.js`
- Modify: `server/scripts/verifyRuntimeConfig.js`
- Modify: `.env.example`

**Interfaces:**
- `verifyHttpApi.js` accepts `STORAGE_DRIVER=postgres` and a provided `DATABASE_URL`.
- Local data migration consumes the existing `server/storage/app.sqlite` and the local Docker PostgreSQL service.

- [ ] **Step 1: Add the failing PostgreSQL HTTP assertion**

In `verifyPostgresStorage.js`, start the existing HTTP verifier with `STORAGE_DRIVER=postgres` and the Compose `DATABASE_URL`, then assert its JSON result contains `"ok": true`.

- [ ] **Step 2: Run the HTTP assertion**

Run: `npm run verify:postgres`

Expected: fails until the verifier passes the PostgreSQL environment through to the spawned Node process.

- [ ] **Step 3: Pass database configuration into HTTP verification**

Update `verifyHttpApi.js` so its child environment uses a caller-supplied `STORAGE_DRIVER` and `DATABASE_URL`, but keeps its current SQLite behavior when they are absent. Update `verifyRuntimeConfig.js` so PostgreSQL requires `DATABASE_URL` only when `STORAGE_DRIVER=postgres`.

- [ ] **Step 4: Run all verification**

Run: `npm run verify`

Expected: all existing offline checks pass.

Run: `npm run db:up; npm run verify:postgres; npm run db:migrate:sqlite-to-postgres`

Expected: Compose health check is healthy, PostgreSQL contract and HTTP checks pass, and migration prints a non-secret summary.

- [ ] **Step 5: Confirm migrated local data**

Run: `docker compose exec -T postgres psql -U frame -d frame -c "SELECT collection, COUNT(*) FROM records GROUP BY collection ORDER BY collection;"`

Expected: one count per migrated collection, matching the migration summary.

- [ ] **Step 6: Commit the verification and default-driver update**

```bash
git add .env.example server/scripts/verifyHttpApi.js server/scripts/verifyRuntimeConfig.js server/scripts/verifyPostgresStorage.js
git commit -m "test: verify PostgreSQL storage migration"
```

### Task 5: Final review and handoff

**Files:**
- Modify: `README.md`
- Modify: `ARCHITECTURE.md`

- [ ] **Step 1: Document the final operator workflow**

Document the exact commands to start PostgreSQL, migrate SQLite data, start the application, run offline checks, and run PostgreSQL checks. State that application data lives in the Docker `postgres_data` volume.

- [ ] **Step 2: Run final verification**

Run: `npm run verify; npm run db:up; npm run verify:postgres; npm run db:migrate:sqlite-to-postgres`

Expected: each command exits `0`; no command prints a password or complete stored record.

- [ ] **Step 3: Check the worktree and commit final documentation**

```bash
git diff --check
git status --short
git add README.md ARCHITECTURE.md
git commit -m "docs: document PostgreSQL storage operations"
```
