# Product Image Standardization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a button-triggered, versioned product-image standardization flow that preserves the source image and produces a transparent cutout, product mask, and standard white-background image through an internal Python `rembg` service.

**Architecture:** The existing browser calls authenticated Node.js/Express endpoints. Node.js persists an asynchronous processing job, sends immutable source bytes to a separately running Python 3.12 service, validates the returned ZIP bundle, saves derivative assets, and exposes preview/confirmation state. The same private HTTP contract uses loopback on Windows and a Docker private network on Alibaba Cloud Linux.

**Tech Stack:** Node.js CommonJS, Express 5, PostgreSQL/legacy JSON repository adapters, `undici`, `adm-zip`, Python 3.12, FastAPI, Pillow, `rembg[cpu]`, ONNX Runtime, pytest, Docker.

## Global Constraints

- Keep the original upload and every standardization version; never overwrite source bytes or an earlier result.
- Create exactly `product_cutout_rgba`, `product_mask`, and `product_standard_white` derivatives for a successful run.
- Build the cutout from the original RGB pixels plus the inferred alpha channel; do not use a generative model to redraw product RGB.
- Require explicit user confirmation before a result is eligible as a product identity asset.
- Keep the Python service private; browsers call Node.js only.
- Support Python 3.12 on Windows now and the same HTTP contract in a Linux container later.
- Bind Windows Python to `127.0.0.1:8001`; configure Node.js with `BACKGROUND_REMOVAL_URL`.
- Default timeout is `120000` ms and initial concurrency is `1`; both values are environment-configurable positive integers.
- Accept PNG, JPEG, and WebP inputs up to the existing `UPLOAD_MAX_SIZE` default of 10 MiB; GIF is not accepted for standardization.
- Keep manual edge painting, complete product cards, OSS migration, GPU provisioning, and background generation outside this implementation.

---

## File Structure

### Python service

- Create `services/background-removal/app/config.py`: validated runtime limits and service credential settings.
- Create `services/background-removal/app/contracts.py`: metadata and risk-flag response contracts.
- Create `services/background-removal/app/image_pipeline.py`: source decoding, alpha application, mask/white rendering, and risk metrics.
- Create `services/background-removal/app/rembg_engine.py`: cached `rembg` session and alpha inference boundary.
- Create `services/background-removal/app/bundle.py`: deterministic ZIP response construction.
- Create `services/background-removal/app/main.py`: FastAPI health and inference routes.
- Create `services/background-removal/tests/test_image_pipeline.py`: deterministic pixel-preservation and risk tests.
- Create `services/background-removal/tests/test_api.py`: API, authentication, limits, and ZIP-contract tests using a fake engine.
- Create `services/background-removal/requirements.txt`: pinned Python 3.12 dependencies.
- Create `services/background-removal/Dockerfile`: non-root Linux runtime with a persistent model-cache path.
- Create `services/background-removal/README.md`: Windows, smoke-test, and Docker operations.

### Node.js backend

- Modify `package.json` and `package-lock.json`: add `adm-zip` and focused verification commands.
- Modify `server/repositories/jsonRepository.js`: add `imageProcessingJobs` to normalized storage.
- Modify `server/repositories/postgresRepository.js`: include the new collection and add an atomic job-claim operation.
- Modify `server/repositories/storageRepository.js`: expose the repository-neutral claim operation.
- Modify `server/config/validateRuntimeConfig.js`: validate background-removal URL, timeout, concurrency, and production credential requirements.
- Modify `.env.example`: document local and production configuration.
- Create `server/providers/backgroundRemovalProvider.js`: private HTTP client and transport-error mapping.
- Create `server/services/backgroundRemovalBundle.js`: safe ZIP and PNG-header validation.
- Create `server/services/imageProcessingService.js`: job creation, state transitions, derivative persistence, confirmation, and audit logs.
- Create `server/services/imageProcessingRunner.js`: bounded queue, atomic claim, execution, timeout failure, and stale-job recovery.
- Create `server/routes/imageProcessingJobs.js`: start, poll, confirm, and private availability endpoints.
- Modify `server/index.js`: mount routes, serve the frontend helper, and recover interrupted image-processing jobs.
- Create `server/scripts/verifyImageProcessingState.js`: offline job/domain verification.
- Create `server/scripts/verifyBackgroundRemovalProvider.js`: fake-server provider and bundle verification.
- Create `server/scripts/verifyImageProcessingHttp.js`: authenticated HTTP lifecycle verification.

### Browser UI

- Create `productImageStandardization.js`: testable polling/controller state independent of DOM layout.
- Modify `index.html`: load the helper and add the result preview/confirmation modal.
- Modify `app.js`: add a **产品图标准化** action to reference-library assets and connect API state to the modal.
- Modify `styles.css`: button, progress, three-background preview, risk, failure, and responsive states.
- Create `server/scripts/verifyProductImageStandardizationUi.js`: static and controller-contract verification.

### Deployment

- Modify `docker-compose.yml`: add a loopback-bound development service and persistent model cache.
- Modify `README.md`: add feature operation, configuration, health check, and Alibaba Cloud boundary notes.

---

### Task 1: Deterministic Python Image Pipeline

**Files:**
- Create: `services/background-removal/app/__init__.py`
- Create: `services/background-removal/app/contracts.py`
- Create: `services/background-removal/app/image_pipeline.py`
- Create: `services/background-removal/tests/__init__.py`
- Create: `services/background-removal/tests/test_image_pipeline.py`
- Create: `services/background-removal/requirements.txt`

**Interfaces:**
- Consumes: source image bytes and an `L`-mode alpha mask generated by a later inference adapter.
- Produces: `standardize_image(source_bytes: bytes, alpha: Image.Image, model_name: str, model_version: str, duration_ms: int) -> StandardizationResult` where `StandardizationResult` contains `cutout_png`, `mask_png`, `white_png`, and `metadata`.

- [ ] **Step 1: Add pinned Python 3.12 dependencies and the failing pixel-preservation tests**

Create `requirements.txt` with tested pins:

```text
fastapi==0.116.1
httpx==0.28.1
onnxruntime==1.22.0
pillow==11.3.0
python-multipart==0.0.20
pytest==8.4.1
rembg[cpu]==2.0.67
uvicorn[standard]==0.35.0
```

Write tests that construct a 4×4 RGB source and a gray alpha mask in memory. Assert that:

```python
result = standardize_image(source_bytes, alpha, "fake", "1", 7)
cutout = Image.open(io.BytesIO(result.cutout_png)).convert("RGBA")
assert cutout.getpixel((1, 1))[:3] == source.getpixel((1, 1))
assert cutout.getpixel((1, 1))[3] == alpha.getpixel((1, 1))
assert Image.open(io.BytesIO(result.mask_png)).mode == "L"
assert Image.open(io.BytesIO(result.white_png)).convert("RGB").getpixel((0, 0)) == (255, 255, 255)
```

Also test `EMPTY_FOREGROUND`, `FULL_FRAME_FOREGROUND`, `SEMITRANSPARENT_BOUNDARY`, and `TOUCHES_IMAGE_EDGE` flags with fixed masks.

- [ ] **Step 2: Run the focused tests and confirm the missing module failure**

Run:

```powershell
py -3.12 -m pytest services/background-removal/tests/test_image_pipeline.py -v
```

Expected: collection fails because `app.image_pipeline` does not exist.

- [ ] **Step 3: Implement contracts and deterministic image standardization**

Define:

```python
@dataclass(frozen=True)
class StandardizationResult:
    cutout_png: bytes
    mask_png: bytes
    white_png: bytes
    metadata: dict[str, object]
```

Decode with Pillow, apply `ImageOps.exif_transpose`, reject animated images, convert the source to RGBA, resize only the inferred alpha if its dimensions do not match, copy the original RGB channels into the output, and apply alpha with `putalpha`. Generate `mask.png` from the exact alpha and generate `white.png` via `Image.alpha_composite(Image.new("RGBA", size, "white"), cutout).convert("RGB")`.

Metadata keys are exactly:

```python
{
    "schemaVersion": 1,
    "width": width,
    "height": height,
    "modelName": model_name,
    "modelVersion": model_version,
    "durationMs": duration_ms,
    "foregroundBoundingBox": [left, top, right, bottom] | None,
    "foregroundAreaRatio": float,
    "semiTransparentRatio": float,
    "riskFlags": list[str],
    "sha256": {"cutout.png": str, "mask.png": str, "white.png": str},
}
```

- [ ] **Step 4: Run the pipeline tests**

Run:

```powershell
py -3.12 -m pytest services/background-removal/tests/test_image_pipeline.py -v
```

Expected: all pipeline tests pass and no model is downloaded.

- [ ] **Step 5: Commit the deterministic pipeline**

```powershell
git add services/background-removal/app services/background-removal/tests/test_image_pipeline.py services/background-removal/tests/__init__.py services/background-removal/requirements.txt
git commit -m "feat: add deterministic product image pipeline"
```

---

### Task 2: Private FastAPI Inference Contract

**Files:**
- Create: `services/background-removal/app/config.py`
- Create: `services/background-removal/app/rembg_engine.py`
- Create: `services/background-removal/app/bundle.py`
- Create: `services/background-removal/app/main.py`
- Create: `services/background-removal/tests/test_api.py`

**Interfaces:**
- Consumes: `standardize_image(...)` from Task 1 and multipart field `file`.
- Produces: `GET /health/live`, `GET /health/ready`, and `POST /v1/remove-background`; successful inference returns `application/zip` containing exactly `cutout.png`, `mask.png`, `white.png`, and `metadata.json`.

- [ ] **Step 1: Write API contract tests with a fake alpha engine**

Construct the app through `create_app(settings, engine)` so tests never load ONNX. Cover:

```python
response = client.post(
    "/v1/remove-background",
    headers={"X-Service-Token": "test-token"},
    files={"file": ("product.png", png_bytes, "image/png")},
)
assert response.status_code == 200
assert response.headers["content-type"].startswith("application/zip")
assert set(ZipFile(io.BytesIO(response.content)).namelist()) == {
    "cutout.png", "mask.png", "white.png", "metadata.json"
}
```

Add cases for missing/wrong token (`401`), unsupported MIME (`415`), oversized bytes (`413`), invalid/animated image (`422`), engine failure (`503` with `INFERENCE_FAILED`), liveness before model load, and readiness false/true based on `engine.is_ready()`.

- [ ] **Step 2: Run the API tests and confirm the missing app factory failure**

Run:

```powershell
py -3.12 -m pytest services/background-removal/tests/test_api.py -v
```

Expected: collection fails because `create_app` is missing.

- [ ] **Step 3: Implement validated settings, cached rembg session, and ZIP output**

Use these environment contracts:

```text
BACKGROUND_REMOVAL_SERVICE_TOKEN   empty only in non-production local use
BACKGROUND_REMOVAL_MODEL           u2net
BACKGROUND_REMOVAL_MAX_BYTES       10485760
BACKGROUND_REMOVAL_MAX_PIXELS      40000000
U2NET_HOME                         /models
```

`RembgEngine.alpha(source_bytes)` creates one cached `new_session(model_name)` under a lock, calls `remove(source_bytes, session=session, only_mask=True)`, and returns an `L`-mode Pillow image. `bundle.py` writes stored filenames only, sorts them deterministically, and serializes compact UTF-8 JSON metadata.

Map every public failure to:

```json
{"error":{"code":"INFERENCE_FAILED","message":"Background removal failed"}}
```

Log the original exception server-side without returning paths or stack traces.

- [ ] **Step 4: Run all Python contract tests**

Run:

```powershell
py -3.12 -m pytest services/background-removal/tests -v
```

Expected: pipeline and API suites pass without downloading a model.

- [ ] **Step 5: Commit the private service contract**

```powershell
git add services/background-removal/app services/background-removal/tests/test_api.py
git commit -m "feat: expose private background removal service"
```

---

### Task 3: Persisted Image-Processing Job Domain

**Files:**
- Modify: `server/repositories/jsonRepository.js`
- Modify: `server/repositories/postgresRepository.js`
- Modify: `server/repositories/storageRepository.js`
- Create: `server/services/imageProcessingService.js`
- Create: `server/scripts/verifyImageProcessingState.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: an existing ID from `db.referenceAssets` or `db.assets`, actor ID, and optional idempotency key.
- Produces: `createJob(sourceId, input)`, `getJob(jobId, actor)`, `claimJob(jobId, workerId, leaseMs)`, `markAwaitingConfirmation(jobId, outputs)`, `markFailed(jobId, failure)`, `confirmJob(jobId, actorId)`, and `recoverStaleJobs(now)`.

- [ ] **Step 1: Write the failing state-machine verification**

Create an isolated JSON storage fixture with one reference asset and assert:

```js
const first = await service.createJob("reference_source", {
  actorId: "user_designer",
  idempotencyKey: "standardize-click-1"
});
const duplicate = await service.createJob("reference_source", {
  actorId: "user_designer",
  idempotencyKey: "standardize-click-1"
});
assert.equal(first.id, duplicate.id);
assert.equal(first.status, "queued");
assert.equal(db.assets.find((asset) => asset.id === first.sourceAssetId).type, "source_original");
```

Verify allowed transitions, rejected confirmation before `awaiting_confirmation`, idempotent confirmation, V2 creation without V1 deletion, inaccessible-source rejection, audit actions, and stale `processing` recovery.

- [ ] **Step 2: Run the state verification and confirm failure**

Run:

```powershell
node server/scripts/verifyImageProcessingState.js
```

Expected: fails because `imageProcessingJobs` and `imageProcessingService` do not exist.

- [ ] **Step 3: Add storage collection normalization and immutable source snapshots**

Add `imageProcessingJobs: []` to `emptyDatabase` and `normalizeDatabase`. When a reference-library asset starts its first job, create an `assets` record using the same immutable file URL:

```js
{
  id: createId("asset"),
  taskId: source.taskId || null,
  type: "source_original",
  fileName: source.fileName,
  mimeType: source.mimeType,
  size: source.size,
  url: source.url,
  thumbnailUrl: source.thumbnailUrl || source.url,
  storageType: source.storageType,
  metadata: {
    sourceCollection,
    sourceRecordId: source.id,
    immutableSnapshot: true
  },
  createdBy: actorId,
  createdAt: now
}
```

Reuse this snapshot for repeated versions of the same source record. This also causes existing reference-library deletion logic to retain the shared original file because `db.assets` still references its URL.

- [ ] **Step 4: Implement job state, idempotency, versioning, confirmation, and audits**

Use statuses exactly `queued`, `processing`, `awaiting_confirmation`, `confirmed`, and `failed`. Store `requestedSourceAssetId`, immutable `sourceAssetId`, `version`, `modelName`, `modelVersion`, `outputAssetIds`, `riskFlags`, stable failure fields, actor fields, and timestamps from the design.

Reject an existing non-image source or GIF with `400 VALIDATION_ERROR`; reject missing source with `404 NOT_FOUND`; reject invalid transition with `409 IMAGE_PROCESSING_STATE_CONFLICT`.

- [ ] **Step 5: Add an atomic claim operation to both repository adapters**

Expose:

```js
claimImageProcessingJob(jobId, { workerId, now, leaseExpiresAt })
  // -> claimed job or null
```

The JSON adapter updates under the existing serialized mutation path. The PostgreSQL adapter performs one conditional `UPDATE records ... WHERE collection = 'imageProcessingJobs' AND id = $1` that accepts `queued` or an expired `processing` lease and returns the updated JSONB. Do not implement claiming as read-then-write in PostgreSQL.

- [ ] **Step 6: Run the state verification**

Run:

```powershell
node server/scripts/verifyImageProcessingState.js
```

Expected output contains `{ "ok": true }` and covers job creation, idempotency, transition rejection, confirmation, version retention, audits, and stale recovery.

- [ ] **Step 7: Register and run the npm command**

Add:

```json
"verify:image-processing-state": "node server/scripts/verifyImageProcessingState.js"
```

Run `npm run verify:image-processing-state` and expect exit code `0`.

- [ ] **Step 8: Commit the job domain**

```powershell
git add server/repositories server/services/imageProcessingService.js server/scripts/verifyImageProcessingState.js package.json
git commit -m "feat: add image processing job lifecycle"
```

---

### Task 4: Node Provider Client and Safe Result Persistence

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `server/providers/backgroundRemovalProvider.js`
- Create: `server/services/backgroundRemovalBundle.js`
- Extend: `server/services/imageProcessingService.js`
- Create: `server/scripts/verifyBackgroundRemovalProvider.js`

**Interfaces:**
- Consumes: immutable local source asset and the Python ZIP contract.
- Produces: `removeBackground({ sourcePath, fileName, mimeType, signal }) -> { files, metadata }` and `persistResult(jobId, result) -> updatedJob`.

- [ ] **Step 1: Add `adm-zip` and write failing fake-server tests**

Run:

```powershell
npm install adm-zip@0.5.16
```

Create a local HTTP fake returning a valid bundle and assert the provider sends `X-Service-Token`, a multipart `file`, and the configured timeout signal. Add failure cases for connection refusal, `401`, `413`, `503`, timeout, duplicate ZIP entries, path entries such as `../cutout.png`, missing files, unexpected files, decompressed total above 30 MiB, bad PNG signature, dimension mismatch, invalid metadata, and SHA-256 mismatch.

- [ ] **Step 2: Run the provider verification and confirm missing implementation failure**

Run:

```powershell
node server/scripts/verifyBackgroundRemovalProvider.js
```

Expected: fails because `backgroundRemovalProvider` is missing.

- [ ] **Step 3: Implement the private HTTP client**

Read these settings at call time so verification can isolate environments:

```text
BACKGROUND_REMOVAL_URL=http://127.0.0.1:8001
BACKGROUND_REMOVAL_SERVICE_TOKEN=
BACKGROUND_REMOVAL_TIMEOUT_MS=120000
BACKGROUND_REMOVAL_RESULT_MAX_BYTES=31457280
```

Use `undici` `fetch`, `FormData`, and `File`; use an `AbortController`; accept only `application/zip`; and map failures to stable codes:

```text
BACKGROUND_REMOVAL_UNAVAILABLE
BACKGROUND_REMOVAL_TIMEOUT
BACKGROUND_REMOVAL_REJECTED
BACKGROUND_REMOVAL_INVALID_RESPONSE
```

Do not include tokens, source bytes, Python stack traces, or local paths in returned error details.

- [ ] **Step 4: Implement strict ZIP and PNG validation**

Accept exactly four root-level filenames. Reject directories, duplicate normalized names, encrypted entries, and path separators. Read PNG width/height from the signature and IHDR bytes, compare all output dimensions with metadata, recompute SHA-256, and validate numeric bounds before returning buffers.

- [ ] **Step 5: Persist all derivatives as one valid result**

Write each buffer to a unique temporary file under `uploadsDir`, rename it to a final `standardized_<jobId>_<role>.png` filename, then update the database with three asset records:

```js
{
  id: createId("asset"),
  taskId: source.taskId || null,
  type: role,
  mimeType: "image/png",
  storageType: "local",
  url: `/uploads/${fileName}`,
  metadata: {
    sourceAssetId: job.sourceAssetId,
    imageProcessingJobId: job.id,
    standardizationVersion: job.version,
    sha256: metadata.sha256[artifactName]
  }
}
```

If file or database persistence fails, remove only the new temporary/final files from that attempt and mark the job failed. Never delete the source or an older version.

- [ ] **Step 6: Run provider and state verification**

Run:

```powershell
node server/scripts/verifyBackgroundRemovalProvider.js
npm run verify:image-processing-state
```

Expected: both exit `0`; the provider script reports all valid and malicious-bundle cases.

- [ ] **Step 7: Register the provider verification and commit**

Add `verify:background-removal-provider` to `package.json`, then:

```powershell
git add package.json package-lock.json server/providers/backgroundRemovalProvider.js server/services/backgroundRemovalBundle.js server/services/imageProcessingService.js server/scripts/verifyBackgroundRemovalProvider.js
git commit -m "feat: integrate background removal provider"
```

---

### Task 5: Bounded Runner, Recovery, and Authenticated HTTP API

**Files:**
- Create: `server/services/imageProcessingRunner.js`
- Create: `server/routes/imageProcessingJobs.js`
- Modify: `server/index.js`
- Modify: `server/config/validateRuntimeConfig.js`
- Modify: `.env.example`
- Create: `server/scripts/verifyImageProcessingHttp.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 3 job service and Task 4 provider/persistence boundary.
- Produces: `enqueue(jobId)`, `recoverInterruptedJobs()`, `GET /api/image-processing/availability`, `POST /api/assets/:assetId/standardize`, `GET /api/image-processing-jobs/:jobId`, and `POST /api/image-processing-jobs/:jobId/confirm`.

- [ ] **Step 1: Write failing authenticated HTTP lifecycle verification**

Start Express with isolated JSON storage and a fake background service. Upload a real 2×2 PNG to `/api/reference-assets/upload`, then assert:

```js
const started = await request(`/api/assets/${asset.id}/standardize`, {
  method: "POST",
  headers: { Cookie: designerCookie, "Idempotency-Key": "ui-click-1" }
});
assert.equal(started.response.status, 202);
assert.equal(started.payload.data.job.status, "queued");
```

Poll until `awaiting_confirmation`, verify exactly three derivative roles and public upload URLs, confirm the job, and confirm again idempotently. Cover anonymous start (`401`), reviewer start (`403`), missing source (`404`), unsupported GIF (`400`), fake-service failure (`failed`), and availability false while the private service is down.

- [ ] **Step 2: Run the HTTP verification and confirm missing routes**

Run:

```powershell
node server/scripts/verifyImageProcessingHttp.js
```

Expected: fails with route `404`.

- [ ] **Step 3: Implement a dependency-injectable bounded runner**

Export `createImageProcessingRunner({ service, provider, concurrency, workerId })` for tests and a configured singleton for production. `enqueue` adds unique job IDs to an in-memory queue and schedules at most `BACKGROUND_REMOVAL_CONCURRENCY` active calls. Each execution must atomically claim the job, read the immutable local source, call Python, persist the complete result, and map every thrown failure through `markFailed`.

On startup, `recoverInterruptedJobs()` changes expired leased jobs to queued and enqueues all queued jobs. A lease lasts `BACKGROUND_REMOVAL_TIMEOUT_MS + 30000` ms.

- [ ] **Step 4: Add routes and permissions**

Allow `admin`, `operator`, and `designer` to start and confirm. Polling requires an authenticated user who can access the source task, or any authenticated user for a reusable reference-library source under the current shared-library permission model. Return `202` on start, `200` on poll/confirm, and the project's standard success/error envelope.

Start the job only after persistence succeeds:

```js
const job = await imageProcessingService.createJob(req.params.assetId, {
  actorId: req.currentUser.id,
  idempotencyKey: req.get("Idempotency-Key")
});
imageProcessingRunner.enqueue(job.id);
sendSuccess(res, { job, pollUrl: `/api/image-processing-jobs/${job.id}` }, 202);
```

- [ ] **Step 5: Validate configuration without making the feature mandatory in development**

Validate URL syntax, positive timeout/concurrency/result-size values, and require a nonempty `BACKGROUND_REMOVAL_SERVICE_TOKEN` when `NODE_ENV=production` and `BACKGROUND_REMOVAL_ENABLED=true`. When disabled, FRAME starts normally and availability returns `{ enabled: false, ready: false }`.

Document exact keys in `.env.example`:

```env
BACKGROUND_REMOVAL_ENABLED=false
BACKGROUND_REMOVAL_URL=http://127.0.0.1:8001
BACKGROUND_REMOVAL_SERVICE_TOKEN=
BACKGROUND_REMOVAL_TIMEOUT_MS=120000
BACKGROUND_REMOVAL_CONCURRENCY=1
BACKGROUND_REMOVAL_RESULT_MAX_BYTES=31457280
```

- [ ] **Step 6: Mount routes, recovery, and the frontend helper**

Add `app.use("/api", imageProcessingJobRoutes)`, serve `/productImageStandardization.js`, and chain `imageProcessingRunner.recoverInterruptedJobs()` after the existing generation recovery. Do not make Python readiness a prerequisite for starting unrelated FRAME features.

- [ ] **Step 7: Run focused backend verification**

Run:

```powershell
node server/scripts/verifyImageProcessingHttp.js
npm run verify:image-processing-state
npm run verify:background-removal-provider
npm run verify:config
npm run verify:http
```

Expected: all commands exit `0`; the HTTP script observes `queued → processing → awaiting_confirmation → confirmed` and failure behavior.

- [ ] **Step 8: Register verification commands and commit**

Add `verify:image-processing-http` and include the three new image-processing checks in `npm run verify`, then:

```powershell
git add .env.example package.json server/config/validateRuntimeConfig.js server/index.js server/routes/imageProcessingJobs.js server/services/imageProcessingRunner.js server/scripts/verifyImageProcessingHttp.js
git commit -m "feat: expose product standardization jobs"
```

---

### Task 6: Browser Trigger, Progress, Preview, and Confirmation

**Files:**
- Create: `productImageStandardization.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Create: `server/scripts/verifyProductImageStandardizationUi.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 5 public API and reference-library asset IDs.
- Produces: `createStandardizationController({ request, schedule, cancelSchedule, pollIntervalMs })` plus the user-visible **产品图标准化** flow.

- [ ] **Step 1: Write failing controller and static UI verification**

Require the helper in Node and inject a fake request sequence:

```js
const controller = createStandardizationController({
  request: fakeRequest([
    { job: { id: "job_1", status: "queued" } },
    { job: { id: "job_1", status: "processing" } },
    { job: { id: "job_1", status: "awaiting_confirmation", outputAssets } }
  ]),
  schedule: (fn) => { scheduled = fn; return 1; },
  cancelSchedule: () => undefined,
  pollIntervalMs: 1
});
```

Assert state notifications, one active poll timer, disposal, retry after failure, and confirmation. Static checks assert the script tag, modal IDs, three preview surfaces, risk area, retry/confirm buttons, and reference-library action label.

- [ ] **Step 2: Run UI verification and confirm missing helper/modal failure**

Run:

```powershell
node server/scripts/verifyProductImageStandardizationUi.js
```

Expected: fails because the helper and modal are absent.

- [ ] **Step 3: Implement the testable controller**

Use UMD/CommonJS style matching existing frontend helpers. Controller public methods are:

```js
start(assetId)
confirm()
retry()
dispose()
subscribe(listener) // returns unsubscribe
getState()
```

State is exactly `{ sourceAssetId, job, phase, message }`, where phase is `idle`, `starting`, `polling`, `review`, `confirming`, `confirmed`, or `failed`. Stop polling on `awaiting_confirmation`, `confirmed`, `failed`, modal close, or controller disposal.

- [ ] **Step 4: Add the reference-library action and modal**

Each library card gets a separate button with `data-standardize-asset="<id>"`; clicking it must not toggle library selection. The modal contains:

```text
status text
checkerboard preview of product_cutout_rgba
white preview of product_standard_white
black-backed preview of product_cutout_rgba
risk flag list
retry button
confirm button
close button
```

Use the existing `apiRequest` function so session and standard error handling remain consistent. Resolve derivative URLs through `backendAssetUrl`.

- [ ] **Step 5: Add visible states and accessible interactions**

Disable duplicate starts while the same asset has an active job. Use `aria-live="polite"` for status, meaningful image alt text, keyboard-operable buttons, modal Escape close, and focus return to the triggering button. Show high-risk flags in Chinese but preserve their stable codes in `data-risk-code` attributes.

- [ ] **Step 6: Run UI and HTTP verification**

Run:

```powershell
node server/scripts/verifyProductImageStandardizationUi.js
npm run verify:image-processing-http
npm run verify:ui-v2
```

Expected: all exit `0`; UI verification covers polling cleanup and every modal state.

- [ ] **Step 7: Register verification and commit**

Add `verify:product-standardization-ui` to `package.json` and the aggregate `verify` chain, then:

```powershell
git add productImageStandardization.js index.html app.js styles.css server/scripts/verifyProductImageStandardizationUi.js package.json
git commit -m "feat: add product standardization review flow"
```

---

### Task 7: Windows Operation and Linux Containerization

**Files:**
- Create: `services/background-removal/Dockerfile`
- Create: `services/background-removal/.dockerignore`
- Create: `services/background-removal/README.md`
- Modify: `docker-compose.yml`
- Modify: `README.md`

**Interfaces:**
- Consumes: Task 2 FastAPI app at `services.background-removal.app.main:app` and Task 5 environment contract.
- Produces: reproducible Windows Python 3.12 startup and a Linux container reachable at `127.0.0.1:8001` in local development/private service DNS in production.

- [ ] **Step 1: Add a documentation/container static verification to the Python API tests**

Assert the Dockerfile uses Python 3.12, runs as a non-root user, defines `U2NET_HOME=/models`, exposes 8001, and launches Uvicorn on `0.0.0.0`. Assert Compose binds only `127.0.0.1:8001:8001` and mounts a named model cache.

- [ ] **Step 2: Run the test and confirm missing deployment files**

Run:

```powershell
py -3.12 -m pytest services/background-removal/tests/test_api.py -v
```

Expected: deployment contract assertions fail.

- [ ] **Step 3: Create the non-root Linux image and Compose service**

Use:

```dockerfile
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 U2NET_HOME=/models
WORKDIR /service
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt \
    && useradd --create-home --uid 10001 appuser \
    && mkdir -p /models \
    && chown -R appuser:appuser /service /models
COPY app ./app
USER appuser
EXPOSE 8001
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8001"]
```

Compose adds `background-removal`, a named `rembg-models` volume, `restart: unless-stopped`, service token/model variables, a readiness health check, and loopback-only port binding. Do not expose it through the application's public reverse proxy.

- [ ] **Step 4: Document exact Windows workflow and smoke test**

Document:

```powershell
cd services\background-removal
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:BACKGROUND_REMOVAL_SERVICE_TOKEN="local-dev-token"
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

Add `Invoke-WebRequest` health commands and a one-image `curl.exe -F` smoke test that writes a ZIP outside the source-image directory. Explain first-run model download, cache location, Node `.env` alignment, and how to disable the feature without stopping FRAME.

- [ ] **Step 5: Document Alibaba Cloud boundary**

Document that only Node/Nginx is public, Python uses an internal DNS name and service token, model cache is persistent, CPU pilot starts at approximately 4 vCPU/8 GB with concurrency 1–2, and OSS migration must occur before multi-instance production. State that GPU selection is measurement-driven.

- [ ] **Step 6: Verify Python and Compose configuration**

Run:

```powershell
py -3.12 -m pytest services/background-removal/tests -v
docker compose config
```

Expected: pytest passes; Compose configuration resolves both PostgreSQL and background-removal services without schema errors.

- [ ] **Step 7: Build and check health when Docker is available**

Run:

```powershell
docker compose build background-removal
docker compose up -d background-removal
curl.exe --fail http://127.0.0.1:8001/health/live
docker compose stop background-removal
```

Expected: build succeeds, liveness returns HTTP 200, and the service stops cleanly. If Docker is unavailable on the current Windows host, record that limitation and complete the same check on the target Linux host before deployment.

- [ ] **Step 8: Commit deployment assets**

```powershell
git add services/background-removal/Dockerfile services/background-removal/.dockerignore services/background-removal/README.md docker-compose.yml README.md services/background-removal/tests/test_api.py
git commit -m "docs: add background removal deployment workflow"
```

---

### Task 8: Full Regression and Representative Acceptance Evidence

**Files:**
- Modify: `README.md` only if verification exposes a missing operational instruction.
- Create: `docs/verification/product-image-standardization-acceptance.md`

**Interfaces:**
- Consumes: completed Tasks 1–7 and representative non-sensitive product fixtures supplied or approved for local testing.
- Produces: recorded command evidence, latency/memory observations, known risk cases, and a release decision for internal pilot use.

- [ ] **Step 1: Run the complete deterministic verification suite**

Run:

```powershell
py -3.12 -m pytest services/background-removal/tests -v
npm run verify
```

Expected: all Python tests and every Node verification command exit `0` with no paid provider calls.

- [ ] **Step 2: Run one real local-model smoke test**

Start Python and Node with background removal enabled, upload a non-sensitive product image, click **产品图标准化**, wait for review, inspect checkerboard/white/black previews, and confirm. Record model name/version, first-run download behavior, warm latency, peak process memory, input dimensions, result flags, and the three persisted derivative IDs.

- [ ] **Step 3: Verify source immutability and version history**

Hash the original before and after two standardization runs. Assert the hashes match, V1 output records remain after V2, confirming V2 does not delete V1, and every derivative points to its immutable source and job version.

- [ ] **Step 4: Exercise representative risk classes**

With approved non-sensitive fixtures, run at least one ordinary opaque product plus available examples of transparent/reflective, white-on-white, and fine-edge products. Record preview findings and risk flags. Do not mark a risky result acceptable solely because inference completed.

- [ ] **Step 5: Exercise service failure and recovery**

Stop Python during a queued request, verify the job reaches `failed` with a safe message and the source remains intact, restart Python, retry to create a new attempt, and verify success. Restart Node with a queued/stale job and verify recovery processes it once.

- [ ] **Step 6: Write the acceptance record without unsupported claims**

Record exact commands, dates, exit codes, fixture categories, measured values, failures, and remaining deployment prerequisites. The internal pilot decision may be `accepted`, `accepted_with_limits`, or `rejected`; `accepted_with_limits` must list the exact human-confirmation and concurrency limits.

- [ ] **Step 7: Review the final diff and commit acceptance evidence**

Run:

```powershell
git diff --check
git status --short
```

Confirm no model files, source fixtures, service tokens, `.venv`, temporary ZIPs, or unrelated user changes are staged. Then:

```powershell
git add docs/verification/product-image-standardization-acceptance.md README.md
git commit -m "test: record product standardization acceptance"
```

---

## Final Verification Checklist

- [ ] `py -3.12 -m pytest services/background-removal/tests -v` passes without a live model for deterministic/contract tests.
- [ ] `npm run verify` passes without paid provider calls.
- [ ] The real-model smoke test creates all three PNG derivatives and records measured evidence.
- [ ] Source SHA-256 is unchanged after processing and retry.
- [ ] V1 remains retrievable after V2 is created and confirmed.
- [ ] Anonymous/reviewer write attempts fail with the intended authorization status.
- [ ] A stopped Python service produces a failed job without data loss.
- [ ] Windows loopback and Linux-container health checks use the same API contract.
- [ ] No private Python endpoint, token, model cache, source fixture, or temporary artifact is committed or exposed publicly.
