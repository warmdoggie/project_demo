# FRAME Single-ECS Public Deployment Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deploy FRAME at `https://frame.heciai.net` on one Alibaba Cloud ECS so up to ten internal users can safely use the browser application, with private OSS image storage, PostgreSQL sessions, tested backup/restore, and a reversible release process.

**Architecture:** Host Ubuntu runs Nginx and Certbot; Docker Compose runs one Node.js/Express container and one PostgreSQL 16 container. Image records retain the current frontend-compatible `url`/`thumbnailUrl` fields, while durable bytes move behind a small object-storage adapter into private OSS and authenticated application URLs redirect to short-lived OSS signed URLs.

**Tech Stack:** Node.js 22, Express 5, PostgreSQL 16, Docker Compose, Nginx, Certbot, Alibaba Cloud OSS (`ali-oss`, `@alicloud/credentials`), `connect-pg-simple`, `helmet`, `file-type`, `sharp`.

## Global Constraints

- Production URL is exactly `https://frame.heciai.net`; browsers are Chrome or Edge.
- Target is one Alibaba Cloud ECS in China South 2 (Heyuan), Ubuntu 24.04, 2 vCPU, 8 GiB RAM, 40 GiB system disk.
- Production has exactly two long-running containers: `frame-app` and `frame-postgres`; Nginx and Certbot run on the host.
- PostgreSQL is the only runtime database; do not add RDS, Redis, Kubernetes, ACR, or a second application instance.
- OSS bucket is private `heci-002`, in the same region as ECS, with server-side AES256 encryption and public access blocked.
- ECS accesses only the `frame/` OSS prefix through a RAM instance role; no long-lived OSS AccessKey is committed or sent to the browser.
- Session lifetime is eight hours and the session store is PostgreSQL.
- Python/rembg and the `background-removal` container are excluded; production requires `BACKGROUND_REMOVAL_ENABLED=false`.
- Production code comes from the company private GitLab and is built from an explicit Git tag or commit SHA, never an untraceable `latest` release.
- Preserve existing public response fields (`url`, `thumbnailUrl`, `storageType`) so the current frontend does not need an image-rendering rewrite.
- Formal images must not depend on the ECS system disk after migration; PostgreSQL stores business relationships and stable OSS metadata, not image binaries.
- Do not modify or commit the existing untracked files `a.md`, `baozhen.md`, or `prompt.md`.

## File Structure and Boundaries

### New application files

- `server/storage/objectKeys.js`: validates path segments and produces the four approved ObjectKey families.
- `server/storage/objectStorage.js`: selects one configured object-storage driver and exports the shared contract.
- `server/storage/localObjectStorage.js`: local/test implementation with path containment.
- `server/storage/ossObjectStorage.js`: OSS implementation using an ECS RAM role, an internal data endpoint, and a public-endpoint signer for browser redirects.
- `server/storage/storedObjectUrls.js`: produces stable authenticated application URLs for assets and reference assets.
- `server/services/storedImageService.js`: upload/persist/rollback orchestration and record-to-object resolution.
- `server/services/imageContentService.js`: reads stored image bytes for providers, prompt analysis, and fidelity checks.
- `server/middleware/validateImageUpload.js`: signature, extension, byte-size, and pixel-limit checks.
- `server/routes/storedObjects.js`: authorization boundary that redirects to a short-lived signed OSS URL.
- `server/services/sessionService.js`: PostgreSQL session store construction and session invalidation helpers.
- `server/middleware/loginRateLimit.js`: small single-node login attempt limiter; PostgreSQL user lock fields remain authoritative.
- `server/scripts/migrateLocalImagesToObjectStorage.js`: explicit, resumable migration of legacy `/uploads/` records.
- `server/scripts/uploadPostgresBackup.js`: uploads and verifies one compressed database backup.
- `server/scripts/downloadPostgresBackup.js`: downloads one named backup for a restore drill.

### New deployment files

- `Dockerfile`, `.dockerignore`: reproducible production Node image.
- `deploy/docker-compose.production.yml`: private database network, loopback-only app binding, health checks, persistent database and backup mounts.
- `deploy/env/production.env.example`: non-secret production configuration contract.
- `deploy/nginx/frame.heciai.net.conf`: HTTP-to-HTTPS, reverse proxy, upload/time limits, and login rate limiting.
- `deploy/scripts/bootstrap-ubuntu.sh`: idempotent package and directory setup.
- `deploy/scripts/release.sh`: tagged/SHA release, migration, health check, and rollback entry point.
- `deploy/scripts/backup-postgres.sh`: atomic dump, compression, OSS upload verification, and local cleanup.
- `deploy/scripts/restore-postgres.sh`: isolated restore drill, never an in-place production restore.
- `deploy/scripts/check-frame.sh`: HTTPS, container, disk, certificate, and last-backup checks.
- `deploy/systemd/frame-backup.service`, `deploy/systemd/frame-backup.timer`: daily backup schedule.
- `deploy/systemd/frame-health.service`, `deploy/systemd/frame-health.timer`: five-minute operational checks.
- `deploy/logrotate/frame-nginx`: Nginx application log rotation.
- `docs/operations/frame-production-runbook.md`: Alibaba Cloud console setup, initial release, verification, rollback, restore drill, and user rollout.

### Existing files changed surgically

- `package.json`, `.env.example`: dependencies, scripts, and exact configuration keys.
- `server/config/env.js`, `server/config/validateRuntimeConfig.js`: load and enforce production invariants.
- `server/repositories/postgresRepository.js`: expose the shared pool; remove local-upload directory creation.
- `server/middleware/upload.js`: switch from permanent disk writes to bounded memory uploads.
- `server/routes/assets.js`, `server/routes/referenceAssets.js`: persist bytes through `storedImageService`.
- `server/services/assetService.js`, `server/services/referenceAssetService.js`: store `bucket`/`objectKey`; delete by stable identity and reference count.
- `server/providers/geminiProvider.js`, `server/providers/openaiCompatibleProvider.js`: return bytes or external download descriptors instead of writing permanent local files.
- `server/services/generationService.js`: allocate immutable ObjectKeys before committing generated records.
- `server/services/promptAssetContent.js`, `server/providers/fidelityProvider.js`, `server/services/productFidelityService.js`, `server/services/precisionFidelityService.js`: consume bytes through `imageContentService`.
- `server/index.js`, `server/routes/auth.js`, `server/middleware/auth.js`, `server/services/authService.js`, `server/scripts/resetAdminPassword.js`: proxy-safe cookies, database sessions, auth enforcement, lockout, and invalidation.
- `index.html`, `app.js`: hide the product-standardization entry when unavailable; do not remove its dormant code.

---

### Task 1: Pin the production configuration contract

**Files:**
- Modify: `package.json`
- Modify: `.env.example`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `server/scripts/verifyRuntimeConfig.js`
- Create: `deploy/env/production.env.example`

**Interfaces:**
- Consumes: existing `validateRuntimeConfig(env)` result `{ errors, warnings, ... }`.
- Produces: validated keys `OBJECT_STORAGE_DRIVER`, `OSS_REGION`, `OSS_ENDPOINT`, `OSS_PUBLIC_ENDPOINT`, `OSS_BUCKET`, `OSS_PREFIX`, `OSS_SIGNED_URL_TTL_SECONDS`, `UPLOAD_MAX_PIXELS`, `SESSION_TTL_MS`, `SESSION_TABLE_NAME`, `TRUST_PROXY_HOPS`, and `APP_VERSION`.

- [ ] **Step 1: Add failing production-configuration cases**

Add cases to `server/scripts/verifyRuntimeConfig.js` which assert production rejects local object storage, missing OSS settings, background removal, non-PostgreSQL sessions, and a non-eight-hour session TTL:

```js
const productionBase = {
  NODE_ENV: "production",
  STORAGE_DRIVER: "postgres",
  DATABASE_URL: "postgresql://frame:secret@postgres:5432/frame",
  AUTH_REQUIRED: "true",
  SESSION_SECRET: "a-production-secret-longer-than-thirty-two-characters",
  ALLOWED_ORIGINS: "https://frame.heciai.net",
  OBJECT_STORAGE_DRIVER: "oss",
  OSS_REGION: "oss-cn-heyuan",
  OSS_ENDPOINT: "https://oss-cn-heyuan-internal.aliyuncs.com",
  OSS_PUBLIC_ENDPOINT: "https://oss-cn-heyuan.aliyuncs.com",
  OSS_BUCKET: "heci-002",
  OSS_PREFIX: "frame/",
  SESSION_TTL_MS: "28800000",
  BACKGROUND_REMOVAL_ENABLED: "false"
};

expect(validateRuntimeConfig(productionBase).errors.length === 0, "valid production configuration should pass");
expect(validateRuntimeConfig({ ...productionBase, OBJECT_STORAGE_DRIVER: "local" }).errors.includes(
  "OBJECT_STORAGE_DRIVER=oss is required in production"
), "production should reject local object storage");
expect(validateRuntimeConfig({ ...productionBase, BACKGROUND_REMOVAL_ENABLED: "true" }).errors.includes(
  "BACKGROUND_REMOVAL_ENABLED=false is required for this production release"
), "production should reject the deferred Python service");
```

- [ ] **Step 2: Run the configuration verification and confirm RED**

Run: `npm run verify:config`

Expected: FAIL because the new object-storage and deployment invariants are not validated.

- [ ] **Step 3: Add dependencies and minimal validation**

Add exact direct dependencies with `npm install ali-oss @alicloud/credentials connect-pg-simple helmet file-type sharp`. In `validateRuntimeConfig`, accept `local` for development/test and require all of the following in production:

```js
if (isProduction) {
  if (objectStorageDriver !== "oss") errors.push("OBJECT_STORAGE_DRIVER=oss is required in production");
  if (env.OSS_BUCKET !== "heci-002") errors.push("OSS_BUCKET=heci-002 is required in production");
  if (!/^https:\/\/oss-cn-heyuan-internal\.aliyuncs\.com\/?$/.test(String(env.OSS_ENDPOINT || ""))) {
    errors.push("OSS_ENDPOINT must use the Heyuan internal endpoint in production");
  }
  if (!/^https:\/\/oss-cn-heyuan\.aliyuncs\.com\/?$/.test(String(env.OSS_PUBLIC_ENDPOINT || ""))) {
    errors.push("OSS_PUBLIC_ENDPOINT must use the browser-reachable Heyuan endpoint in production");
  }
  if (String(env.OSS_PREFIX || "") !== "frame/") errors.push("OSS_PREFIX=frame/ is required in production");
  if (Number(env.SESSION_TTL_MS || 28800000) !== 28800000) errors.push("SESSION_TTL_MS must be 28800000 in production");
  if (backgroundRemovalEnabled) errors.push("BACKGROUND_REMOVAL_ENABLED=false is required for this production release");
}
```

The production example must contain literal non-secret values and `<set-on-ecs>` only for secrets:

```dotenv
NODE_ENV=production
PORT=3000
APP_VERSION=<git-tag-or-commit-sha>
DATABASE_URL=postgresql://frame:<set-on-ecs>@postgres:5432/frame
STORAGE_DRIVER=postgres
AUTH_REQUIRED=true
SESSION_SECRET=<set-on-ecs>
SESSION_TTL_MS=28800000
SESSION_TABLE_NAME=user_sessions
TRUST_PROXY_HOPS=1
ALLOWED_ORIGINS=https://frame.heciai.net
OBJECT_STORAGE_DRIVER=oss
OSS_REGION=oss-cn-heyuan
OSS_ENDPOINT=https://oss-cn-heyuan-internal.aliyuncs.com
OSS_PUBLIC_ENDPOINT=https://oss-cn-heyuan.aliyuncs.com
OSS_BUCKET=heci-002
OSS_PREFIX=frame/
OSS_SIGNED_URL_TTL_SECONDS=300
UPLOAD_MAX_SIZE=10485760
UPLOAD_MAX_FILES=8
UPLOAD_MAX_PIXELS=40000000
BACKGROUND_REMOVAL_ENABLED=false
```

- [ ] **Step 4: Verify GREEN and guard the full suite**

Run: `npm run verify:config && npm run encoding:check`

Expected: both commands PASS and the lockfile includes all six new direct dependencies.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json .env.example server/config/validateRuntimeConfig.js server/scripts/verifyRuntimeConfig.js deploy/env/production.env.example
git commit -m "chore: define production deployment configuration"
```

### Task 2: Implement immutable ObjectKey generation

**Files:**
- Create: `server/storage/objectKeys.js`
- Create: `server/scripts/verifyObjectKeys.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `referenceSourceKey({ assetId, extension })`, `referenceVersionKey({ assetId, versionId, extension })`, `taskSourceKey({ taskId, assetId, extension })`, `generationVersionKey({ taskId, generationJobId, slotId, versionId, extension })`, `backupKey(date)`, and `temporaryKey({ executionId, fileName })`; every function returns a key beginning `frame/`.
- Produces: `extensionForMimeType(mimeType)` returning one of `jpg`, `png`, `webp`, `gif` or throwing `UNSUPPORTED_IMAGE_TYPE`.

- [ ] **Step 1: Write ObjectKey contract tests**

```js
const assert = require("assert/strict");
const keys = require("../storage/objectKeys");

assert.equal(keys.referenceSourceKey({ assetId: "reference_1", extension: "png" }), "frame/reference-assets/reference_1/source.png");
assert.equal(keys.taskSourceKey({ taskId: "task_1", assetId: "asset_1", extension: "jpg" }), "frame/tasks/task_1/sources/asset_1.jpg");
assert.equal(
  keys.generationVersionKey({ taskId: "task_1", generationJobId: "job_1", slotId: "hero", versionId: "version_2", extension: "webp" }),
  "frame/tasks/task_1/generations/job_1/hero/version_2.webp"
);
assert.equal(keys.backupKey(new Date("2026-07-28T02:03:04Z")), "frame/backups/postgres/2026/07/2026-07-28-020304.sql.gz");
assert.throws(() => keys.taskSourceKey({ taskId: "../escape", assetId: "asset_1", extension: "png" }), /safe path segment/);
assert.throws(() => keys.temporaryKey({ executionId: "run_1", fileName: "../secret" }), /safe file name/);
```

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyObjectKeys.js`

Expected: FAIL with `Cannot find module '../storage/objectKeys'`.

- [ ] **Step 3: Implement only the approved key families**

Use a strict segment regex and never accept slashes from caller values:

```js
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function safeSegment(value, label) {
  const normalized = String(value || "");
  if (!SAFE_SEGMENT.test(normalized)) throw new Error(`${label} must be a safe path segment`);
  return normalized;
}

function generationVersionKey({ taskId, generationJobId, slotId, versionId, extension }) {
  return `frame/tasks/${safeSegment(taskId, "taskId")}/generations/${safeSegment(generationJobId, "generationJobId")}/${safeSegment(slotId, "slotId")}/${safeSegment(versionId, "versionId")}.${safeExtension(extension)}`;
}
```

- [ ] **Step 4: Verify GREEN**

Run: `node server/scripts/verifyObjectKeys.js`

Expected: PASS and print `{ "ok": true, "cases": 6 }`.

- [ ] **Step 5: Commit**

```bash
git add package.json server/storage/objectKeys.js server/scripts/verifyObjectKeys.js
git commit -m "feat: add immutable object key contract"
```

### Task 3: Add local and OSS object-storage adapters

**Files:**
- Create: `server/storage/objectStorage.js`
- Create: `server/storage/localObjectStorage.js`
- Create: `server/storage/ossObjectStorage.js`
- Create: `server/scripts/verifyObjectStorage.js`
- Modify: `package.json`
- Modify: `server/repositories/postgresRepository.js`

**Interfaces:**
- `createObjectStorage(options)` returns `{ putObject, getObject, deleteObject, createSignedReadUrl, exists }`.
- `putObject({ key, body, contentType, metadata }) -> Promise<{ key, etag, size }>`.
- `getObject({ key }) -> Promise<{ body: Buffer, contentType, etag }>`.
- `deleteObject({ key }) -> Promise<void>`; missing objects are not errors.
- `createSignedReadUrl({ key, expiresSeconds }) -> Promise<string>`.
- `exists({ key }) -> Promise<boolean>`.

- [ ] **Step 1: Write driver contract tests using a temporary local root**

```js
const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const { createLocalObjectStorage } = require("../storage/localObjectStorage");

const root = await fs.mkdtemp(path.join(os.tmpdir(), "frame-object-storage-"));
const storage = createLocalObjectStorage({ rootDir: root, publicBasePath: "/local-objects" });
const stored = await storage.putObject({ key: "frame/tasks/task_1/sources/asset_1.png", body: Buffer.from("image"), contentType: "image/png", metadata: { sha256: "abc" } });
assert.equal(stored.size, 5);
assert.deepEqual((await storage.getObject({ key: stored.key })).body, Buffer.from("image"));
assert.equal(await storage.exists({ key: stored.key }), true);
assert.equal(await storage.createSignedReadUrl({ key: stored.key, expiresSeconds: 300 }), "/local-objects/frame/tasks/task_1/sources/asset_1.png");
await storage.deleteObject({ key: stored.key });
assert.equal(await storage.exists({ key: stored.key }), false);
assert.throws(() => storage.getObject({ key: "../outside" }), /frame prefix/);
```

Also inject fake OSS data/signing clients into `createOssObjectStorage`; assert `put`, `get`, `delete`, and `head` use the internal data client, while `signatureUrl` uses the public signing client, with the exact key and AES256 header.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyObjectStorage.js`

Expected: FAIL because both storage adapters are absent.

- [ ] **Step 3: Implement local path containment and driver selection**

```js
function createObjectStorage(options = {}) {
  const driver = String(options.driver || process.env.OBJECT_STORAGE_DRIVER || "local").toLowerCase();
  if (driver === "local") return createLocalObjectStorage(options.local);
  if (driver === "oss") return createOssObjectStorage(options.oss);
  throw new Error(`Unsupported object storage driver: ${driver}`);
}
```

Resolve local keys with `path.resolve(rootDir, ...key.split('/'))` and require the resolved path to start with `${path.resolve(rootDir)}${path.sep}`.

- [ ] **Step 4: Implement ECS RAM-role OSS credentials and AES256 writes**

`createOssObjectStorage` accepts injected `dataClient` and `signingClient` values for tests. Production construction obtains temporary credentials with `@alicloud/credentials`, initializes the data client for `https://oss-cn-heyuan-internal.aliyuncs.com` and the signing client for browser-reachable `https://oss-cn-heyuan.aliyuncs.com`, both on bucket `heci-002`, and refreshes the same security token before expiry. Upload/get/head/delete use only the internal client; `createSignedReadUrl` uses only the public signing client. Every write supplies:

```js
headers: {
  "x-oss-server-side-encryption": "AES256",
  "Content-Type": contentType,
  ...Object.fromEntries(Object.entries(metadata || {}).map(([key, value]) => [`x-oss-meta-${key}`, String(value)]))
}
```

Reject any key not starting with configured `OSS_PREFIX=frame/` before invoking the SDK.

- [ ] **Step 5: Remove the database repository's local upload side effect**

Delete only `fs`, `uploadsDir`, and `fs.mkdirSync(uploadsDir, ...)` from `postgresRepository.js`; export the existing `getPool` unchanged for the session store.

- [ ] **Step 6: Verify GREEN**

Run: `node server/scripts/verifyObjectStorage.js && npm run verify:postgres`

Expected: storage contract PASS; PostgreSQL repository verification PASS.

- [ ] **Step 7: Commit**

```bash
git add package.json server/storage/objectStorage.js server/storage/localObjectStorage.js server/storage/ossObjectStorage.js server/scripts/verifyObjectStorage.js server/repositories/postgresRepository.js
git commit -m "feat: add local and oss object storage adapters"
```

### Task 4: Validate uploads and persist source images atomically

**Files:**
- Modify: `server/middleware/upload.js`
- Create: `server/middleware/validateImageUpload.js`
- Create: `server/storage/storedObjectUrls.js`
- Create: `server/services/storedImageService.js`
- Modify: `server/services/assetService.js`
- Modify: `server/services/referenceAssetService.js`
- Modify: `server/routes/assets.js`
- Modify: `server/routes/referenceAssets.js`
- Create: `server/scripts/verifyStoredImageUpload.js`
- Modify: `package.json`

**Interfaces:**
- `validateImageFile(file, limits) -> Promise<{ extension, mimeType, width, height, sha256 }>`.
- `persistTaskUpload({ taskId, type, file, actorId, metadata, sortOrder }) -> Promise<Asset>`.
- `persistReferenceUpload({ file, actorId }) -> Promise<ReferenceAsset>`.
- `storedAssetUrl(assetId) -> /api/stored-objects/assets/:assetId`.
- `storedReferenceUrl(referenceId) -> /api/stored-objects/reference-assets/:referenceId`.
- Stored records add `bucket`, `objectKey`, `sha256`, `width`, and `height`; `url` and `thumbnailUrl` remain strings.

- [ ] **Step 1: Write failing upload tests**

Use an actual 1x1 PNG fixture Buffer in `verifyStoredImageUpload.js`. Assert MIME spoofing (`text.txt` declared `image/png`), unsupported signatures, >40,000,000 pixels, and >10 MiB are rejected. With a fake object storage and fake record writer, assert a task upload produces:

```js
assert.deepEqual({
  id: created.id, taskId: created.taskId, storageType: created.storageType,
  bucket: created.bucket, objectKey: created.objectKey,
  url: created.url, thumbnailUrl: created.thumbnailUrl,
  mimeType: created.mimeType, width: created.width, height: created.height
}, {
  id: "asset_1",
  taskId: "task_1",
  storageType: "oss",
  bucket: "heci-002",
  objectKey: "frame/tasks/task_1/sources/asset_1.png",
  url: "/api/stored-objects/assets/asset_1",
  thumbnailUrl: "/api/stored-objects/assets/asset_1",
  mimeType: "image/png",
  width: 1,
  height: 1
});
```

Force the database writer to throw and assert `deleteObject({ key })` is called exactly once, preventing an orphan after a record failure.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyStoredImageUpload.js`

Expected: FAIL because upload validation and persistence orchestration do not exist.

- [ ] **Step 3: Switch Multer to bounded memory storage**

Keep the existing maximum of eight files and 10 MiB per file:

```js
const uploadImages = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: Number(process.env.UPLOAD_MAX_SIZE || 10 * 1024 * 1024),
    files: Number(process.env.UPLOAD_MAX_FILES || 8)
  }
});
```

Do not create or write `server/storage/uploads` in upload middleware.

- [ ] **Step 4: Validate content from bytes**

Load the ESM-only signature library from CommonJS with `const { fileTypeFromBuffer } = await import("file-type")`; use it on `file.buffer`, then use `sharp(file.buffer).metadata()` for dimensions. Require declared MIME, detected MIME, and allowed extension to agree; allow GIF/JPEG/PNG/WebP; compute SHA-256 with Node `crypto`.

- [ ] **Step 5: Make service IDs injectable and persist in write-then-record order**

Extend `createAsset(taskId, input)` and `createReferenceAsset(input)` to accept a preallocated `input.id` only from the internal service; keep existing callers working. `storedImageService` must allocate the ID, derive the immutable key, write OSS, then write PostgreSQL. If PostgreSQL fails, delete the just-written key before rethrowing.

- [ ] **Step 6: Replace route-local `/uploads/` construction**

Both upload routes call `persistTaskUpload`/`persistReferenceUpload` sequentially for each validated file. Preserve response status `201` and response property names. Keep metadata-only `POST /assets` for development verification, but reject it in production unless the request is an internal stored-image call carrying a validated `objectKey`; public production clients must use the upload or reference-library endpoint.

- [ ] **Step 7: Verify GREEN and existing upload behavior**

Run: `node server/scripts/verifyStoredImageUpload.js && npm run verify:multi-upload && npm run verify:reference-library`

Expected: all PASS; new records contain ObjectKeys while existing API response shapes remain accepted.

- [ ] **Step 8: Commit**

```bash
git add package.json server/middleware/upload.js server/middleware/validateImageUpload.js server/storage/storedObjectUrls.js server/services/storedImageService.js server/services/assetService.js server/services/referenceAssetService.js server/routes/assets.js server/routes/referenceAssets.js server/scripts/verifyStoredImageUpload.js
git commit -m "feat: store uploaded images in object storage"
```

### Task 5: Serve private objects only through authenticated redirects

**Files:**
- Create: `server/routes/storedObjects.js`
- Modify: `server/services/storedImageService.js`
- Modify: `server/services/referenceAssetService.js`
- Modify: `server/index.js`
- Create: `server/scripts/verifyPrivateObjectHttp.js`
- Modify: `package.json`

**Interfaces:**
- `resolveStoredRecord({ kind, id }) -> Promise<{ bucket, objectKey }>` for `assets` and `reference-assets`.
- `GET /api/stored-objects/assets/:id` and `GET /api/stored-objects/reference-assets/:id` require a valid session and answer `302 Location: <signed-url>`.
- Missing records return `404 NOT_FOUND`; records without `objectKey` return `409 OBJECT_NOT_MIGRATED`.

- [ ] **Step 1: Write authenticated redirect tests**

Start the app with an injected fake object storage signer. Assert no cookie returns 401, a valid cookie returns 302, the signer receives `expiresSeconds: 300`, a missing ID returns 404, and the JSON API never includes OSS credentials.

```js
assert.equal(anonymous.response.status, 401);
assert.equal(authenticated.response.status, 302);
assert.match(authenticated.response.headers.get("location"), /^https:\/\/heci-002\.oss-cn-heyuan\.aliyuncs\.com\//);
assert.equal(signCalls[0].expiresSeconds, 300);
```

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyPrivateObjectHttp.js`

Expected: FAIL with route not found.

- [ ] **Step 3: Add the route behind unconditional authentication**

Mount auth and health first, then enforce authentication for all remaining production API routes:

```js
app.use("/api/auth", authRoutes);
app.use("/api/health", healthRoutes);
app.use("/api", requireAuth);
app.use("/api/stored-objects", storedObjectRoutes);
```

Keep development's `AUTH_REQUIRED=false` behavior for existing offline verification, but `storedObjects` itself uses `requireAuthAlways` because it protects private bytes in every environment.

- [ ] **Step 4: Delete by ObjectKey after reference checking**

In `deleteReferenceAsset`, compare `(bucket, objectKey)` rather than URL. Delete the object only when neither remaining `referenceAssets` nor `assets` refers to the same pair. Legacy `/uploads/` deletion remains temporarily for records without ObjectKeys until Task 8 completes.

- [ ] **Step 5: Verify GREEN**

Run: `node server/scripts/verifyPrivateObjectHttp.js && npm run verify:http`

Expected: private-object tests PASS and the existing HTTP contract remains PASS.

- [ ] **Step 6: Commit**

```bash
git add package.json server/routes/storedObjects.js server/services/storedImageService.js server/services/referenceAssetService.js server/index.js server/scripts/verifyPrivateObjectHttp.js
git commit -m "feat: protect private image delivery"
```

### Task 6: Persist generated images without provider-local files

**Files:**
- Modify: `server/providers/geminiProvider.js`
- Modify: `server/providers/openaiCompatibleProvider.js`
- Modify: `server/services/generationService.js`
- Modify: `server/services/generationRunner.js`
- Create: `server/scripts/verifyGeneratedObjectPersistence.js`
- Modify: `server/scripts/verifyProviderContracts.js`
- Modify: `package.json`

**Interfaces:**
- Provider output becomes `{ body?: Buffer, downloadUrl?: string, mimeType, fileName, width?, height?, metadata }`; it must not return a newly written `/uploads/` path.
- `persistGeneratedOutput({ job, slot, output }) -> Promise<{ assetFields, versionId }>` writes exactly one immutable generation key.
- `completeSlot(jobId, slotId, output)` continues to return `{ job, asset, version, ... }`.

- [ ] **Step 1: Write failing provider and persistence tests**

Assert base64 provider output returns a Buffer and no `/uploads/` URL. Assert remote provider output is downloaded server-side, limited to `BACKGROUND_REMOVAL_RESULT_MAX_BYTES` is not reused; introduce `GENERATED_IMAGE_MAX_BYTES=31457280`. Assert the generated key contains job, slot, and version IDs:

```js
assert.equal(putCalls[0].key, "frame/tasks/task_1/generations/job_1/slot_hero/version_1.png");
assert.equal(result.asset.objectKey, putCalls[0].key);
assert.equal(result.asset.url, `/api/stored-objects/assets/${result.asset.id}`);
assert.equal(result.version.assetId, result.asset.id);
```

Force object write failure and database write failure separately; neither may produce a usable generated version, and the latter deletes the new object.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyGeneratedObjectPersistence.js && npm run verify:providers`

Expected: FAIL because providers still create local files and `completeSlot` expects `output.url`.

- [ ] **Step 3: Return bytes/descriptors from providers**

Replace `writeImageFile` with `imageOutputFromBase64`; replace `downloadImageFile` with a bounded downloader returning bytes. Force `APIMART_DOWNLOAD_IMAGES=true` in production validation so durable records never depend on expiring external provider URLs.

- [ ] **Step 4: Allocate record IDs before generating the key**

In `completeSlot`, preallocate `assetId` and `versionId`, derive `generationVersionKey({ taskId, generationJobId: jobId, slotId: job.canvasSlotId || slotId, versionId, extension })`, persist the bytes, and only then append the asset/version records. Store `storageType: "oss"` in production and preserve provider diagnostics in metadata.

- [ ] **Step 5: Preserve retry and restart semantics**

Use the already persisted `job`/`slot` attempt state before calling the provider. An interrupted slot can retry with a fresh version ID and cannot overwrite a previous ObjectKey. Do not add automatic unbounded retries.

- [ ] **Step 6: Verify GREEN**

Run: `node server/scripts/verifyGeneratedObjectPersistence.js && npm run verify:providers && npm run verify:async-generation && npm run verify:revision-batches`

Expected: all PASS; no provider test observes a permanent write under `server/storage/uploads`.

- [ ] **Step 7: Commit**

```bash
git add package.json server/providers/geminiProvider.js server/providers/openaiCompatibleProvider.js server/services/generationService.js server/services/generationRunner.js server/scripts/verifyGeneratedObjectPersistence.js server/scripts/verifyProviderContracts.js server/config/validateRuntimeConfig.js
git commit -m "feat: persist generated images in object storage"
```

### Task 7: Read private images for provider, prompt, and fidelity workflows

**Files:**
- Create: `server/services/imageContentService.js`
- Modify: `server/providers/openaiCompatibleProvider.js`
- Modify: `server/services/promptAssetContent.js`
- Modify: `server/providers/fidelityProvider.js`
- Modify: `server/services/productFidelityService.js`
- Modify: `server/services/precisionFidelityService.js`
- Create: `server/scripts/verifyPrivateImageConsumers.js`
- Modify: `package.json`

**Interfaces:**
- `readImageAsset(asset) -> Promise<{ body: Buffer, mimeType: string }>` accepts OSS/local ObjectKey records and legacy `/uploads/` records during migration.
- `assetToDataUrl(asset) -> Promise<string>` returns `data:<mime>;base64,<data>` after MIME and byte-limit checks.
- Existing prompt/fidelity provider payload shapes do not change.

- [ ] **Step 1: Write consumer tests against a fake object storage**

```js
const value = await assetToDataUrl({
  id: "asset_1", storageType: "oss", bucket: "heci-002",
  objectKey: "frame/tasks/task_1/sources/asset_1.png", mimeType: "image/png"
});
assert.equal(value, "data:image/png;base64,aW1hZ2U=");
assert.deepEqual(getCalls, [{ key: "frame/tasks/task_1/sources/asset_1.png" }]);
```

Also assert a legacy `/uploads/file.png` record is readable only from contained `uploadsDir`, an unsupported MIME fails, and a missing object returns a safe domain error without exposing an OSS SDK stack.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyPrivateImageConsumers.js`

Expected: FAIL because consumers still open local paths directly.

- [ ] **Step 3: Implement one image-byte reader**

Prefer `objectKey`; retain a tightly contained legacy branch only for Task 8 migration. Never fetch the application's own signed URL over public HTTP. For genuine external HTTPS references used only as transient provider inputs, use the existing bounded provider transport.

- [ ] **Step 4: Replace direct local-file reads**

Route prompt analysis, OpenAI-compatible reference inputs, and both fidelity flows through `readImageAsset`/`assetToDataUrl`. Remove only imports of `uploadsDir`, `fs`, and `path` made unused by this change.

- [ ] **Step 5: Verify GREEN and workflow regressions**

Run: `node server/scripts/verifyPrivateImageConsumers.js && npm run verify:prompt-visual-provider && npm run verify:fidelity-provider && npm run verify:precision-provider`

Expected: all PASS with object-backed fixtures.

- [ ] **Step 6: Commit**

```bash
git add package.json server/services/imageContentService.js server/providers/openaiCompatibleProvider.js server/services/promptAssetContent.js server/providers/fidelityProvider.js server/services/productFidelityService.js server/services/precisionFidelityService.js server/scripts/verifyPrivateImageConsumers.js
git commit -m "feat: read private images through storage adapter"
```

### Task 8: Migrate legacy local image records safely

**Files:**
- Create: `server/scripts/migrateLocalImagesToObjectStorage.js`
- Create: `server/scripts/verifyImageStorageMigration.js`
- Modify: `package.json`
- Create: `docs/operations/frame-production-runbook.md`

**Interfaces:**
- CLI: `node server/scripts/migrateLocalImagesToObjectStorage.js --dry-run` performs no writes.
- CLI: `node server/scripts/migrateLocalImagesToObjectStorage.js --apply --checkpoint <absolute-file>` uploads and patches records idempotently.
- Checkpoint entries are JSON Lines `{ collection, id, sourcePath, objectKey, sha256, status }`.

- [ ] **Step 1: Write migration tests with two records sharing one file**

Build a temporary PostgreSQL database and uploads directory containing one PNG referenced by a `referenceAssets` record and a task `assets` record. Assert dry-run reports two records/one physical upload and changes nothing. Assert apply uploads once, patches both records to the same `(bucket, objectKey)` identity, preserves IDs/business links, and rerunning performs zero uploads.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyImageStorageMigration.js`

Expected: FAIL because the migration CLI does not exist.

- [ ] **Step 3: Implement dry-run, apply, checkpoint, and rollback-on-patch-failure**

Use SHA-256 to group identical legacy files. Canonicalize reusable reference files under `frame/reference-assets/{referenceId}/source.{ext}`; task-only sources use `frame/tasks/{taskId}/sources/{assetId}.{ext}`. Generated records use their task/job/slot/version relationship. When two records share one source, both point to the canonical reference ObjectKey. Do not delete local files in this command.

- [ ] **Step 4: Add explicit production migration procedure**

The runbook sequence is: create database backup; run dry-run; reconcile counts; run apply with checkpoint under `/srv/frame/backups/migrations/`; run integrity query; test five random images; only then move legacy files to `/srv/frame/backups/legacy-uploads-<date>/` for a 30-day recovery window.

- [ ] **Step 5: Verify GREEN**

Run: `node server/scripts/verifyImageStorageMigration.js`

Expected: PASS with dry-run, apply, shared-reference, restart, and idempotency cases.

- [ ] **Step 6: Commit**

```bash
git add package.json server/scripts/migrateLocalImagesToObjectStorage.js server/scripts/verifyImageStorageMigration.js docs/operations/frame-production-runbook.md
git commit -m "feat: migrate legacy images to object storage"
```

### Task 9: Persist sessions and invalidate stale authentication

**Files:**
- Create: `server/services/sessionService.js`
- Modify: `server/index.js`
- Modify: `server/middleware/auth.js`
- Modify: `server/services/authService.js`
- Modify: `server/routes/auth.js`
- Modify: `server/scripts/resetAdminPassword.js`
- Create: `server/scripts/verifyPostgresSessions.js`
- Modify: `package.json`

**Interfaces:**
- `createSessionStore({ pool, tableName }) -> connect-pg-simple Store`.
- Session contains `{ userId, sessionVersion }`, not a permanent user snapshot.
- User records contain integer `sessionVersion` defaulting to `1`.
- `invalidateUserSessions(userId) -> Promise<void>` deletes stored sessions for that user.
- `PATCH /api/auth/users/:id/status` accepts only `{ status: "active" | "disabled" }` from an administrator; disabling increments `sessionVersion` and destroys existing sessions.
- Cookie remains `frame.sid`, `HttpOnly`, `Secure` in production, `SameSite=Strict`, max age `28800000` ms.

- [ ] **Step 1: Write restart and invalidation tests**

Start app instance A against a temporary PostgreSQL database, log in, stop A, start B, and assert the same cookie still returns the user. Reset that user's password, assert the old cookie returns 401, then log in with the new password. Assert `user_sessions` exists and no session row contains `passwordHash`.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyPostgresSessions.js`

Expected: FAIL because MemoryStore loses the session across restart.

- [ ] **Step 3: Add proxy-safe PostgreSQL sessions**

```js
app.set("trust proxy", Number(process.env.TRUST_PROXY_HOPS || 1));
app.use(session({
  store: createSessionStore({ pool: getPool(), tableName: process.env.SESSION_TABLE_NAME || "user_sessions" }),
  name: "frame.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: isProduction ? "strict" : "lax", secure: isProduction, maxAge: Number(process.env.SESSION_TTL_MS || 28800000) }
}));
```

Configure `connect-pg-simple` with `createTableIfMissing: true` and the existing shared `pg.Pool`.

- [ ] **Step 4: Resolve the current user from PostgreSQL per request**

On login set `req.session.userId` and `req.session.sessionVersion`. `attachCurrentUser` loads the current user, requires `status === "active"`, and compares versions. On mismatch, destroy the session and leave `req.currentUser=null`. Add the administrator-only status route above; increment `sessionVersion` on password reset or account disable and delete matching session rows as defense in depth.

- [ ] **Step 5: Verify GREEN**

Run: `node server/scripts/verifyPostgresSessions.js && npm run verify:http`

Expected: restart, logout, password-reset invalidation, secure-cookie proxy, and existing HTTP cases PASS.

- [ ] **Step 6: Commit**

```bash
git add package.json server/services/sessionService.js server/index.js server/middleware/auth.js server/services/authService.js server/routes/auth.js server/scripts/resetAdminPassword.js server/scripts/verifyPostgresSessions.js
git commit -m "feat: persist and invalidate postgres sessions"
```

### Task 10: Enforce public-application security and defer Python UI

**Files:**
- Create: `server/middleware/loginRateLimit.js`
- Modify: `server/services/authService.js`
- Modify: `server/routes/auth.js`
- Modify: `server/index.js`
- Modify: `index.html`
- Modify: `app.js`
- Create: `server/scripts/verifyProductionSecurity.js`
- Modify: `server/scripts/verifyProductImageStandardizationUi.js`
- Modify: `package.json`

**Interfaces:**
- Five failed logins in 15 minutes lock the account for 15 minutes; responses remain generic `Invalid email or password`.
- `GET /api/health` is public and contains no secrets; all business API routes require authentication in production.
- `GET /api/image-processing/availability` may report disabled, but the normal production UI does not expose an actionable standardization button.

- [ ] **Step 1: Write security behavior tests**

Assert five wrong passwords set `lockedUntil`; a correct password while locked returns 401; advancing the injected clock 15 minutes permits login and clears counters. Assert login success/failure audit entries contain actor/email/IP/result but never a password. Assert Helmet headers include `X-Content-Type-Options: nosniff`, Express omits `X-Powered-By`, unauthorized task/history/reference requests return 401, and health remains 200.

Add a UI assertion that when availability is false, the product-standardization trigger is hidden and no modal opens; the displayed message is `商品图标准化暂未开放` rather than the English backend error.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyProductionSecurity.js && npm run verify:product-standardization-ui`

Expected: FAIL on lockout, security headers, and hidden-entry assertions.

- [ ] **Step 3: Implement minimum single-node defenses**

Use `helmet()` and `app.disable("x-powered-by")`. Apply an in-memory per-IP limiter to `/api/auth/login` as a fast first layer (20 attempts/15 minutes); keep PostgreSQL user fields `failedLoginCount`, `failedLoginWindowStartedAt`, and `lockedUntil` as the durable account lock. Clear all three after successful login. Append sanitized `auth.login_succeeded`/`auth.login_failed` audit events without password, hash, session ID, or provider secrets.

- [ ] **Step 4: Hide the deferred product-standardization action**

Keep the existing modal/module for later work, but default the trigger to hidden. Only show it after the availability endpoint returns `{ enabled: true }`. When disabled, render the Chinese unavailable label in the existing status area and do not submit a processing job.

- [ ] **Step 5: Verify GREEN and full non-live suite**

Run: `node server/scripts/verifyProductionSecurity.js && npm run verify:product-standardization-ui && npm run verify`

Expected: every command PASS; live/billed provider smoke commands are not run.

- [ ] **Step 6: Commit**

```bash
git add package.json server/middleware/loginRateLimit.js server/services/authService.js server/routes/auth.js server/index.js index.html app.js server/scripts/verifyProductionSecurity.js server/scripts/verifyProductImageStandardizationUi.js
git commit -m "feat: harden public authentication surface"
```

### Task 11: Build the production containers

**Files:**
- Create: `Dockerfile`
- Create: `.dockerignore`
- Create: `deploy/docker-compose.production.yml`
- Create: `server/scripts/verifyProductionArtifacts.js`
- Modify: `package.json`

**Interfaces:**
- Image build argument/label `APP_VERSION` identifies the Git tag or SHA.
- Compose services are exactly `app` and `postgres`.
- Host binding is `127.0.0.1:3000:3000`; PostgreSQL has no host port.
- Persistent database path is `/srv/frame/postgres:/var/lib/postgresql/data`.

- [ ] **Step 1: Write static artifact assertions**

Assert the Dockerfile uses `node:22-bookworm-slim`, `npm ci --omit=dev`, a non-root user, `NODE_ENV=production`, and a health check. Assert Compose uses `postgres:16-alpine`, no `background-removal`, no `latest`, database health dependency, `restart: unless-stopped`, log limits, and the exact bindings above.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyProductionArtifacts.js`

Expected: FAIL because production artifacts do not exist.

- [ ] **Step 3: Add the minimal multi-stage image**

```dockerfile
FROM node:22-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim
ARG APP_VERSION
ENV NODE_ENV=production APP_VERSION=$APP_VERSION
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY --chown=node:node . .
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server/index.js"]
```

- [ ] **Step 4: Add production Compose without Python**

Use an internal Docker network; mount `/srv/frame/backups:/var/backups/frame` into `app`; inject root-only `/etc/frame/production.env` with `env_file`; set JSON log rotation `max-size: 10m`, `max-file: 5`; give app `depends_on.postgres.condition: service_healthy`.

- [ ] **Step 5: Validate and build**

Run: `node server/scripts/verifyProductionArtifacts.js`

Run: `docker compose --env-file deploy/env/production.env.example -f deploy/docker-compose.production.yml config`

Run: `docker build --build-arg APP_VERSION=plan-verification -t frame-app:plan-verification .`

Expected: static test PASS, Compose renders without a Python service, and image build completes.

- [ ] **Step 6: Commit**

```bash
git add package.json Dockerfile .dockerignore deploy/docker-compose.production.yml server/scripts/verifyProductionArtifacts.js
git commit -m "build: add production docker deployment"
```

### Task 12: Configure Nginx and HTTPS boundaries

**Files:**
- Create: `deploy/nginx/frame.heciai.net.conf`
- Modify: `server/scripts/verifyProductionArtifacts.js`
- Modify: `docs/operations/frame-production-runbook.md`

**Interfaces:**
- Nginx upstream is exactly `http://127.0.0.1:3000`.
- HTTP port 80 retains `/.well-known/acme-challenge/` and redirects all other paths to HTTPS.
- Login uses `limit_req_zone` at 10 requests/minute per IP with burst 5.
- Upload body limit is 90 MiB; provider/generation requests time out after 360 seconds.

- [ ] **Step 1: Add failing Nginx artifact assertions**

Assert host name, HTTP redirect, TLS include files, proxy headers (`Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`), loopback upstream, request limit, 90 MiB body limit, and dedicated access/error logs.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyProductionArtifacts.js`

Expected: FAIL because the Nginx configuration is missing.

- [ ] **Step 3: Write the Nginx configuration**

The HTTPS location must contain:

```nginx
client_max_body_size 90m;
proxy_connect_timeout 10s;
proxy_send_timeout 360s;
proxy_read_timeout 360s;
proxy_set_header Host $host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_pass http://127.0.0.1:3000;
```

Use Certbot-managed certificate paths for `/etc/letsencrypt/live/frame.heciai.net/`. Do not put an IP address or secret in the file.

- [ ] **Step 4: Document DNS/certificate order**

Runbook order: verify ECS public IP; add Alibaba Cloud DNS A record host `frame`; wait until `dig +short frame.heciai.net` equals that IP; install HTTP-only site; run `certbot --nginx -d frame.heciai.net`; run `certbot renew --dry-run`; then enable the final HTTPS file.

- [ ] **Step 5: Verify GREEN**

Run: `node server/scripts/verifyProductionArtifacts.js`

On Ubuntu staging host run: `sudo nginx -t`

Expected: artifact test PASS and Nginx reports configuration syntax successful.

- [ ] **Step 6: Commit**

```bash
git add deploy/nginx/frame.heciai.net.conf server/scripts/verifyProductionArtifacts.js docs/operations/frame-production-runbook.md
git commit -m "ops: add nginx and https configuration"
```

### Task 13: Automate backup, restore drill, health checks, and rotation

**Files:**
- Create: `server/scripts/uploadPostgresBackup.js`
- Create: `server/scripts/downloadPostgresBackup.js`
- Create: `deploy/scripts/backup-postgres.sh`
- Create: `deploy/scripts/restore-postgres.sh`
- Create: `deploy/scripts/check-frame.sh`
- Create: `deploy/systemd/frame-backup.service`
- Create: `deploy/systemd/frame-backup.timer`
- Create: `deploy/systemd/frame-health.service`
- Create: `deploy/systemd/frame-health.timer`
- Create: `deploy/logrotate/frame-nginx`
- Create: `server/scripts/verifyOperationsArtifacts.js`
- Modify: `package.json`

**Interfaces:**
- Backup key is `frame/backups/postgres/YYYY/MM/YYYY-MM-DD-HHmmss.sql.gz`.
- `uploadPostgresBackup.js <absolute-path> <object-key>` exits nonzero unless upload and `exists()` verification succeed.
- `downloadPostgresBackup.js <object-key> <absolute-path>` refuses destinations outside `/var/backups/frame/restore/` in production.
- Health script reports warning at disk >=70%, critical at disk >=85%, and exits nonzero on HTTPS failure, unhealthy containers, either disk threshold, certificate <=14 days, or last successful backup older than 36 hours.

- [ ] **Step 1: Write artifact and fake-storage tests**

Assert upload calls `putObject` then `exists`; a false verification exits 1 and preserves the local file. Assert restore targets database `frame_restore_drill`, never `frame`. Assert backup timer is daily at `02:30 Asia/Shanghai`, health timer every five minutes, logrotate is daily/14 rotations/compress, and all scripts use `set -Eeuo pipefail`.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyOperationsArtifacts.js`

Expected: FAIL because operational artifacts are absent.

- [ ] **Step 3: Implement atomic daily backup**

`backup-postgres.sh` creates a timestamped `.sql.gz` file under `/srv/frame/backups/staging`, runs `docker compose exec -T postgres pg_dump --format=plain --no-owner --no-acl | gzip -9`, calculates SHA-256, and asks the running app container to upload/verify. Move verified local copies to `/srv/frame/backups/verified`; delete local verified copies older than seven days only after the current upload succeeds.

- [ ] **Step 4: Implement isolated restore drill**

`restore-postgres.sh <object-key>` downloads the explicit key, creates `frame_restore_drill`, restores with `gzip -dc <backup.sql.gz> | psql --set ON_ERROR_STOP=on --dbname frame_restore_drill`, runs record-count and admin-user queries, records success under `/srv/frame/backups/restore/last-success.json`, and drops only `frame_restore_drill` after confirmation. Validate the literal database name before any drop command.

- [ ] **Step 5: Add failure notification and health markers**

Systemd services append structured results to the journal. On failure, call the root-owned `/usr/local/sbin/frame-notify-ops` outside the checkout with service name and message; this local script posts to the company-configured `OPS_ALERT_WEBHOOK_URL` and is intentionally not stored with the secret. The runbook includes a safe sample that sends only hostname, service, timestamp, and error summary.

- [ ] **Step 6: Verify GREEN**

Run: `node server/scripts/verifyOperationsArtifacts.js`

On a staging ECS run: `sudo systemd-analyze verify deploy/systemd/frame-backup.service deploy/systemd/frame-backup.timer deploy/systemd/frame-health.service deploy/systemd/frame-health.timer`

Expected: tests PASS; systemd reports no unit errors.

- [ ] **Step 7: Commit**

```bash
git add package.json server/scripts/uploadPostgresBackup.js server/scripts/downloadPostgresBackup.js deploy/scripts/backup-postgres.sh deploy/scripts/restore-postgres.sh deploy/scripts/check-frame.sh deploy/systemd deploy/logrotate/frame-nginx server/scripts/verifyOperationsArtifacts.js
git commit -m "ops: automate backup restore and health checks"
```

### Task 14: Add bootstrap, release, rollback, and the complete runbook

**Files:**
- Create: `deploy/scripts/bootstrap-ubuntu.sh`
- Create: `deploy/scripts/release.sh`
- Modify: `docs/operations/frame-production-runbook.md`
- Modify: `server/scripts/verifyOperationsArtifacts.js`

**Interfaces:**
- `bootstrap-ubuntu.sh` creates `/srv/frame/{app,postgres,backups,logs,releases}` with least-privilege ownership.
- `release.sh <git-tag-or-sha>` refuses an empty or dirty checkout, exports the approved commit into a root-only validated Git archive context, builds `frame-app:<sha>`, retains commit/archive SHA-256 evidence, backs up, starts, waits for health, and records the active SHA.
- `release.sh --rollback <sha>` starts an already-built prior image; database rollback requires the runbook's explicit restore decision.

- [ ] **Step 1: Extend failing artifact tests**

Assert bootstrap installs Docker Engine/Compose plugin, Nginx, Certbot, `python3-certbot-nginx`, logrotate, and curl; enables Docker/Nginx; never opens ports itself; and creates a non-login deployment user. Assert release never uses `git pull` without a target, rejects `latest`, runs backup before Compose replacement, builds normal and preparation releases only from the replacement-disabled exact-SHA archive rather than `/srv/frame/app`, rejects escaping archive paths/symlinks, atomically retains root-only build evidence, and polls `/api/health` before success.

- [ ] **Step 2: Run and confirm RED**

Run: `node server/scripts/verifyOperationsArtifacts.js`

Expected: FAIL on missing bootstrap/release contracts.

- [ ] **Step 3: Implement bootstrap and release scripts**

Release sequence is fixed:

```text
fetch exact Git ref -> verify clean checkout -> checkout detached SHA -> backup -> export and validate exact-SHA Git archive context -> docker build frame-app:<SHA> from that context -> atomically record commit plus archive SHA-256
-> docker compose up postgres -> wait database healthy -> start app with IMAGE_TAG=<SHA>
-> poll loopback /api/health -> poll public HTTPS -> atomically publish /srv/frame/releases/state
```

On health failure, restart the SHA from `/srv/frame/releases/previous`. Do not automatically reverse a database migration; all migrations in this release must be additive, and destructive changes require a separately approved restore.

- [ ] **Step 4: Complete the Alibaba Cloud runbook**

Include exact console checks:

1. ECS public IP and security group allow 80/443 publicly, 22 only from company/admin fixed IP, and do not expose 3000/5432.
2. DNS A record has host `frame` and target ECS public IP.
3. OSS `heci-002` is private, blocks public access, uses AES256, enables versioning, expires `frame/tmp/` after 7 days and non-current versions/backups after 30 days as designed; its CORS rule allows only `GET`/`HEAD` from `https://frame.heciai.net` with no wildcard credentials.
4. RAM instance role grants `GetObject`, `PutObject`, `DeleteObject`, and list/head access only to `acs:oss:*:*:heci-002/frame/*`; no browser or repository key.
5. Root-owned `/etc/frame` mode is `700`, and `/etc/frame/production.env` mode is `600`.
6. First release creates admin, changes the temporary password, validates the ObjectKey write/read/redirect, runs a backup, and completes one restore drill.
7. Rollout is administrator first, then one designer plus one reviewer for 2–3 days, then at most ten accounts.

- [ ] **Step 5: Verify GREEN**

Run: `node server/scripts/verifyOperationsArtifacts.js && npm run encoding:check`

Expected: PASS with no secret, public IP, or `latest` production image embedded.

- [ ] **Step 6: Commit**

```bash
git add deploy/scripts/bootstrap-ubuntu.sh deploy/scripts/release.sh docs/operations/frame-production-runbook.md server/scripts/verifyOperationsArtifacts.js
git commit -m "ops: document reproducible release and rollback"
```

### Task 15: Execute full staging acceptance before public rollout

**Files:**
- Create: `docs/operations/frame-acceptance-checklist.md`
- Modify: `server/scripts/verifyProductionArtifacts.js`
- Modify: `package.json`

**Interfaces:**
- `npm run verify:production` runs all non-billed application, storage, security, deployment, and operations verifications.
- Acceptance checklist records release SHA, tester, timestamp, evidence, and PASS/FAIL for every launch criterion.

- [ ] **Step 1: Add a failing aggregate verification**

Add the script only after all referenced commands exist:

```json
"verify:production": "npm run verify && node server/scripts/verifyObjectKeys.js && node server/scripts/verifyObjectStorage.js && node server/scripts/verifyStoredImageUpload.js && node server/scripts/verifyPrivateObjectHttp.js && node server/scripts/verifyGeneratedObjectPersistence.js && node server/scripts/verifyPrivateImageConsumers.js && node server/scripts/verifyImageStorageMigration.js && node server/scripts/verifyPostgresSessions.js && node server/scripts/verifyProductionSecurity.js && node server/scripts/verifyProductionArtifacts.js && node server/scripts/verifyOperationsArtifacts.js"
```

- [ ] **Step 2: Run locally and fix only regressions caused by this plan**

Run: `npm run verify:production`

Expected: PASS. Do not run billed/live provider smoke tests.

- [ ] **Step 3: Build and inspect the exact release SHA**

Run: `docker build --build-arg APP_VERSION=$(git rev-parse HEAD) -t frame-app:$(git rev-parse --short=12 HEAD) .`

Run: `docker image inspect frame-app:$(git rev-parse --short=12 HEAD) --format '{{json .Config.Labels}} {{json .Config.Env}}'`

Expected: build succeeds; `APP_VERSION` identifies the commit; no secret values appear in image metadata.

- [ ] **Step 4: Perform staging/public technical acceptance**

Record evidence for: HTTP redirects to HTTPS; valid certificate; 3000/5432 unreachable publicly; admin/designer/reviewer permissions; PostgreSQL session survives app/ECS restart; source upload lands in private OSS; one suite creates distinct job/slot/version keys; generated result, history, prompt analysis, and fidelity image reads work; unauthorized private image returns 401; expired signed URL fails; daily backup exists; isolated restore passes; logs rotate; Python container is absent and UI entry is unavailable.

- [ ] **Step 5: Perform 2–3 day pilot acceptance**

Administrator completes one task first. Then one designer uploads sources, creates a multi-slot suite, revises one result, and reopens history; one reviewer completes review. Record resource peaks (`docker stats`, disk, Nginx 5xx), duplicate billing/job incidents, and blocking defects. Open remaining accounts only if no data-loss/security blocker exists and backup/restore evidence is present.

- [ ] **Step 6: Commit the completed checklist**

```bash
git add package.json docs/operations/frame-acceptance-checklist.md server/scripts/verifyProductionArtifacts.js
git commit -m "test: record production deployment acceptance"
```

## Final Release Gate

Before declaring the deployment ready, all statements below must be true:

- The running container label and `/api/health` identify the same immutable Git SHA.
- `frame.heciai.net` serves only valid HTTPS and HTTP redirects to it.
- ECS security group and host listeners expose no public 3000 or 5432.
- Every formal source/generated image record used in acceptance has `storageType=oss`, `bucket=heci-002`, and an immutable `frame/` ObjectKey.
- Browser image URLs are authenticated application URLs; OSS signed URLs expire within 300 seconds.
- PostgreSQL stores sessions, and restart/password-reset invalidation tests pass.
- A verified database backup exists in OSS and one isolated restore drill has passed.
- Docker and Nginx log rotation, disk alerts, certificate checks, and backup-failure notification are active.
- No `background-removal` container is running and the product-standardization action is unavailable in the production UI.
- The administrator, one designer, and one reviewer have passed the pilot flow before remaining users are created.
