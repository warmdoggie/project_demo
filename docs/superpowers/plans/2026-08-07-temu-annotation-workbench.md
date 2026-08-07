# TEMU Visual Annotation Workbench Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the first authenticated TEMU visual-ontology workbench for sample import, simulated model prefill approval, two independent annotations, evidence-backed submission, disagreement adjudication, and resolved annotation output.

**Architecture:** Add one bounded visual-annotation feature beside the existing generation workflows. Express routes delegate to focused services persisted through the current collection repository; signed manifest, annotation, agreement, and resolved artifacts reuse `server/visualOntology`. A dedicated vanilla-JavaScript frontend module owns the new project, import, annotation, and adjudication screens while `app.js` only registers navigation and authentication context.

**Tech Stack:** Node.js 22.19+, Express 5, PostgreSQL JSONB collection repository with JSON fallback for offline verification, vanilla JavaScript, HTML/CSS, `exceljs` for `.xlsx` parsing, existing HMAC visual-artifact authority, existing object storage/reference assets.

## Global Constraints

- Keep the ontology at 15 domains and 120 fields; each sample must use the existing validated 35–70-field applicability profile.
- Use the confirmed A balanced two-column layout and keep exactly one domain expanded at a time.
- Preserve model originals and display `model original → human value` after edits.
- Autosave only creates a draft; only explicit completion changes submission progress.
- Critical fields and fields changed from prefill require normalized evidence regions; ordinary observed fields may omit evidence.
- Use 80% simulated prefill and 20% fully manual control samples with random assignment and partial blinding.
- Do not expose formal assignment labels or the restricted sample-to-group mapping to annotators; acknowledge that prefill presence can reveal the likely group.
- Require administrator confirmation of image count, model, estimated calls, and estimated cost before prefill starts.
- The first implementation supports simulation only: provider calls must remain zero and live approval must fail closed.
- A and B cannot read each other's drafts or submissions; adjudication opens only after both signed batches exist.
- Reuse existing authentication, reference-image storage, ontology, manifest, artifact, agreement, and resolved-annotation contracts.
- Do not add generation, crawling, model training, blind image evaluation, Skill/Harness management, or TEMU publishing.
- Preserve unrelated working-tree changes and commit only files named by each task.

---

### Task 1: Persistent project and project-role domain

**Files:**
- Modify: `server/repositories/jsonRepository.js`
- Create: `server/services/visualAnnotationProjectService.js`
- Create: `server/scripts/verifyVisualAnnotationProjectService.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `readDatabase()`, `updateDatabase(updater)`, `appendAuditLog(db, event)`, `createId(prefix)`.
- Produces: `createProject(input, actor)`, `listProjects(actor)`, `getProject(projectId, actor)`, `assertProjectRole(project, actor, allowedProjectRoles)`, and the collections `visualAnnotationProjects`, `visualAnnotationSamples`, `visualAnnotationDrafts`, `visualAnnotationSubmissions`, `visualPrefillBatches`, `visualAnnotationAdjudications`.

- [ ] **Step 1: Write the failing project-service verifier**

Create `server/scripts/verifyVisualAnnotationProjectService.js` with an in-memory repository and these explicit cases:

```js
const assert = require("node:assert/strict");
const { createVisualAnnotationProjectService } = require("../services/visualAnnotationProjectService");

const users = [
  { id: "admin_1", role: "admin", status: "active" },
  { id: "user_a", role: "operator", status: "active" },
  { id: "user_b", role: "designer", status: "active" },
  { id: "reviewer_1", role: "reviewer", status: "active" },
  { id: "outsider_1", role: "operator", status: "active" }
];
const service = createVisualAnnotationProjectService({
  readDatabase: async () => db,
  updateDatabase: async (update) => { db = await update(db); return db; },
  createId: (prefix) => `${prefix}_1`,
  clock: () => new Date("2026-08-07T00:00:00.000Z")
});
let db = { users, visualAnnotationProjects: [], auditLogs: [] };

async function verify() {
  const project = await service.createProject({
    name: "TEMU pilot",
    annotatorAId: "user_a",
    annotatorBId: "user_b",
    adjudicatorId: "reviewer_1"
  }, users[0]);
  assert.equal(project.status, "draft");
  assert.deepEqual(project.roles, {
    annotatorAId: "user_a",
    annotatorBId: "user_b",
    adjudicatorId: "reviewer_1"
  });
  assert.equal((await service.getProject(project.id, users[1])).projectRole, "annotator_a");
  await assert.rejects(
    () => service.getProject(project.id, users[4]),
    (error) => error.code === "VISUAL_ANNOTATION_PROJECT_FORBIDDEN"
  );
  assert.equal((await service.listProjects(users[0])).length, 1);
}
verify().catch((error) => { console.error(error); process.exit(1); });
```

- [ ] **Step 2: Run the verifier and confirm RED**

Run: `node server/scripts/verifyVisualAnnotationProjectService.js`

Expected: FAIL with `Cannot find module '../services/visualAnnotationProjectService'`.

- [ ] **Step 3: Add normalized empty collections**

Add all six collections to both `emptyDatabase` and `normalizeDatabase` in `server/repositories/jsonRepository.js`. This automatically makes them available to the PostgreSQL repository because it derives collection names from `emptyDatabase`.

```js
visualAnnotationProjects: [],
visualAnnotationSamples: [],
visualAnnotationDrafts: [],
visualAnnotationSubmissions: [],
visualPrefillBatches: [],
visualAnnotationAdjudications: [],
```

- [ ] **Step 4: Implement the minimal project service**

Create `server/services/visualAnnotationProjectService.js`. Enforce distinct active users, administrator-only creation, project-specific roles, participant summaries, audit events, and exact status values `draft`, `ready`, `annotating`, `adjudicating`, `resolved`.

```js
function assertProjectRole(project, actor, allowed) {
  if (actor?.role === "admin") return "admin";
  const role = Object.entries(project.roles).find(([, userId]) => userId === actor?.id)?.[0];
  const normalized = role === "annotatorAId" ? "annotator_a"
    : role === "annotatorBId" ? "annotator_b"
      : role === "adjudicatorId" ? "adjudicator" : "";
  if (!allowed.includes(normalized)) {
    throw createHttpError(403, "VISUAL_ANNOTATION_PROJECT_FORBIDDEN", "Project access is not allowed");
  }
  return normalized;
}
```

- [ ] **Step 5: Add and run the focused script**

Add `"verify:visual-annotation-project": "node server/scripts/verifyVisualAnnotationProjectService.js"` to `package.json`.

Run: `npm run verify:visual-annotation-project`

Expected: PASS and print `{ "ok": true }`.

- [ ] **Step 6: Commit Task 1**

```bash
git add package.json server/repositories/jsonRepository.js server/services/visualAnnotationProjectService.js server/scripts/verifyVisualAnnotationProjectService.js
git commit -m "feat: add visual annotation projects"
```

### Task 2: Metadata import and signed prepared manifest

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Create: `server/services/visualAnnotationImportService.js`
- Modify: `server/services/visualAnnotationProjectService.js`
- Create: `server/scripts/verifyVisualAnnotationImport.js`

**Interfaces:**
- Consumes: `ExcelJS.Workbook`, existing reference assets, `validateRealPilotManifest`, `createPreparedManifestArtifact`, and `createArtifactAuthorityFromEnv`.
- Produces: `parseMetadataWorkbook(buffer, fileName)`, `previewImport({ projectId, metadataFile, actor })`, `activateSamples({ projectId, rows, actor })` returning `{ project, samples, preparedManifestDigest }`, and `resolveSampleObject({ projectId, sampleId, actor })` returning `{ objectKey }` only after project-role authorization.

- [ ] **Step 1: Install the single spreadsheet dependency**

Run: `npm install exceljs`

Expected: `package.json` and `package-lock.json` record `exceljs`; no other direct dependency is added.

- [ ] **Step 2: Write the failing import verifier**

The verifier must create one CSV buffer and one in-memory `.xlsx` workbook with the exact columns below, assert identical normalized rows, then assert rejection for missing rights, unknown image file, duplicate `sampleId`, 29 images, 21 listings, and 7 categories.

```js
const REQUIRED_COLUMNS = [
  "sampleId", "imageFileName", "listingId", "productFamilyId", "category", "slot",
  "suiteId", "sourceType", "source", "capturedAt", "rightsStatus", "rightsReviewedBy",
  "rightsReviewedAt", "evidenceLevel", "perceptualHash"
];
```

Run: `node server/scripts/verifyVisualAnnotationImport.js`

Expected: FAIL because `visualAnnotationImportService.js` does not exist.

- [ ] **Step 3: Implement strict CSV/XLSX parsing**

Use `ExcelJS.Workbook.csv.read(Readable.from(buffer))` for `.csv` and `workbook.xlsx.load(buffer)` for `.xlsx`. Normalize headers once, reject extra duplicate headers, preserve source strings, and return rows without storing the workbook.

```js
async function parseMetadataWorkbook(buffer, fileName) {
  const workbook = new ExcelJS.Workbook();
  if (String(fileName).toLowerCase().endsWith(".csv")) {
    await workbook.csv.read(Readable.from(buffer));
  } else if (String(fileName).toLowerCase().endsWith(".xlsx")) {
    await workbook.xlsx.load(buffer);
  } else {
    throw createHttpError(400, "VISUAL_ANNOTATION_METADATA_TYPE_INVALID", "Metadata must be CSV or XLSX");
  }
  return normalizeWorksheet(workbook.worksheets[0]);
}
```

- [ ] **Step 4: Bind rows to existing private reference assets**

`activateSamples` must accept `{ row, referenceAssetId, contextFlags }` records, verify administrator access to every reference asset, verify `imageFileName`, SHA-256, width, and height from the stored asset, and build the existing real-pilot manifest. Do not duplicate image bytes.

```js
const manifestSample = {
  sampleId: row.sampleId,
  listingId: row.listingId,
  normalizedCategory: row.category,
  sourceType: row.sourceType,
  assetRef: `reference-asset:${asset.id}`,
  slot: row.slot,
  evidenceLevel: row.evidenceLevel,
  sha256: asset.sha256,
  perceptualHash: row.perceptualHash,
  productFamilyId: row.productFamilyId,
  suiteId: row.suiteId || undefined,
  sourceUrlOrInternalSource: row.source,
  capturedAt: row.capturedAt,
  width: asset.width,
  height: asset.height,
  reviewStatus: "approved",
  rightsStatus: row.rightsStatus,
  rightsReviewedBy: row.rightsReviewedBy,
  rightsReviewedAt: row.rightsReviewedAt
};
```

Create the signed prepared manifest with the current administrator as reviewer, persist the complete artifact on the project, and persist one sample record per manifest sample.

- [ ] **Step 5: Verify both parsers and all Gate 1 bounds**

Add `"verify:visual-annotation-import": "node server/scripts/verifyVisualAnnotationImport.js"` to `package.json`.

Run: `node server/scripts/verifyVisualAnnotationImport.js`

Expected: PASS with `{ ok: true, csvRows: 30, xlsxRows: 30, samples: 30 }`.

- [ ] **Step 6: Commit Task 2**

```bash
git add package.json package-lock.json server/services/visualAnnotationImportService.js server/services/visualAnnotationProjectService.js server/scripts/verifyVisualAnnotationImport.js
git commit -m "feat: import visual annotation samples"
```

### Task 3: Simulated prefill approval and 80/20 partial-blind assignment

**Files:**
- Create: `server/services/visualAnnotationPrefillService.js`
- Create: `server/scripts/verifyVisualAnnotationPrefill.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: activated project samples and `selectApplicableFields(context)`.
- Produces: `estimatePrefill(projectId, actor)`, `approveSimulatedPrefill({ projectId, estimateId, actor })`, and `annotationInputFor({ projectId, sampleId, actor })`.

- [ ] **Step 1: Write the failing prefill verifier**

Use 30 samples and inject a deterministic shuffle. Assert exactly 24 assisted and 6 manual samples, zero provider calls, no per-sample mapping in the administrator response, and no formal assignment field in annotator responses. In a second case, inject one simulated assisted-sample failure and assert that only that sample falls back to editable manual input with a technical-error record while the other 29 remain available.

```js
assert.deepEqual(estimate, {
  id: "prefill_estimate_1",
  projectId: "visual_annotation_project_1",
  mode: "simulation",
  model: "visual-analyzer-simulated",
  imageCount: 30,
  assistedCount: 24,
  manualCount: 6,
  estimatedCalls: 24,
  estimatedCostCny: 0
});
```

Run: `node server/scripts/verifyVisualAnnotationPrefill.js`

Expected: FAIL because the prefill service is missing.

- [ ] **Step 2: Implement exact-count random assignment**

Use Fisher–Yates with an injected `randomInt(max)` for tests and `crypto.randomInt(max)` in production. Choose `Math.round(sampleCount * 0.2)` manual samples, persist the mapping, and never derive mapping from queue order.

```js
const manualCount = Math.round(samples.length * 0.2);
const shuffled = fisherYates(samples.map((sample) => sample.id), randomInt);
const manualIds = new Set(shuffled.slice(0, manualCount));
```

- [ ] **Step 3: Generate simulation-only prefill values**

For assisted samples, generate values from ontology metadata without calling a provider. Store `{ fieldId, state, value, confidence, evidenceRegions: [] }` as the immutable model original with model/version metadata. Manual samples store no prefill object. Catch failures per sample, store `prefillStatus: "failed"` and a sanitized technical error, then expose ordinary empty field controls rather than a guessed value.

Reject any request with `mode !== "simulation"` using `VISUAL_ANNOTATION_LIVE_PREFILL_DISABLED`.

- [ ] **Step 4: Return only role-safe annotation input**

Annotators receive image URL, context, applicable fields, and either a prefill value map or `null`. Do not return `assignmentMode`, batch mapping, assisted count, or manual count.

- [ ] **Step 5: Run the focused verifier**

Add `"verify:visual-annotation-prefill": "node server/scripts/verifyVisualAnnotationPrefill.js"` to `package.json`.

Run: `node server/scripts/verifyVisualAnnotationPrefill.js`

Expected: PASS with `providerCalls: 0`, `assisted: 24`, and `manual: 6`.

- [ ] **Step 6: Commit Task 3**

```bash
git add package.json server/services/visualAnnotationPrefillService.js server/scripts/verifyVisualAnnotationPrefill.js
git commit -m "feat: add simulated annotation prefill"
```

### Task 4: Autosaved drafts, evidence policy, and explicit submission

**Files:**
- Modify: `server/visualOntology/annotationSchema.js`
- Create: `server/services/visualAnnotationDraftService.js`
- Create: `server/scripts/verifyVisualAnnotationDrafts.js`
- Modify: `server/scripts/verifyVisualAnnotationSchema.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `annotationInputFor`, ontology metadata, project-role guard, and `validateAnnotationRecord`.
- Produces: `getDraft`, `saveDraft({ expectedRevision, ... })`, `submitDraft({ expectedRevision, ... })`, `returnSubmission({ reason, ... })`, `isCriticalField(field)`, and stored draft/submission records.

- [ ] **Step 1: Write RED tests for the confirmed evidence rule**

Extend the schema verifier so an ordinary observed field accepts `evidenceRegions: []`, while a service-level test requires evidence for every critical field and every field whose human value differs from the immutable prefill.

```js
assert.equal(isCriticalField({ constraintStrength: "hard", errorSeverity: "major" }), true);
assert.equal(isCriticalField({ constraintStrength: "soft", errorSeverity: "critical" }), true);
await assert.rejects(
  () => service.submitDraft({ projectId, sampleId, expectedRevision: 2 }, annotatorA),
  (error) => error.code === "VISUAL_ANNOTATION_EVIDENCE_REQUIRED"
);
```

Run: `node server/scripts/verifyVisualAnnotationSchema.js && node server/scripts/verifyVisualAnnotationDrafts.js`

Expected: the new ordinary-evidence schema assertion fails first; after that is fixed, the draft verifier fails because the service is missing.

- [ ] **Step 2: Relax only the base ordinary-evidence contract**

Change `validateEvidenceRegions` so observed fields may carry zero normalized regions. Keep rectangle bounds validation unchanged. Do not remove evidence from existing fixtures.

```js
function validateEvidenceRegions(regions, fieldId) {
  if (!Array.isArray(regions)) {
    throw createHttpError(400, "VISUAL_ANNOTATION_EVIDENCE_REGIONS_INVALID", "Evidence regions must be an array", { fieldId });
  }
  // Preserve the existing normalized rectangle validation for every supplied region.
}
```

- [ ] **Step 3: Implement optimistic autosave**

`saveDraft` must verify project role, sample assignment, exact applicable field set, state/value type, confidence, and rectangle bounds. It updates only when `expectedRevision` equals the stored revision and increments revision by one. A mismatch returns `409 VISUAL_ANNOTATION_DRAFT_STALE` with the current revision.

- [ ] **Step 4: Implement explicit completion validation**

`submitDraft` requires a non-empty open description; every applicable field must have `observed`, `unknown`, `not_observable`, or `not_applicable`; critical and changed-prefill observed fields must have at least one evidence rectangle. Submission creates an immutable copy and leaves the draft as submitted/read-only.

- [ ] **Step 5: Verify autosave recovery and single-write behavior**

The verifier must cover refresh recovery, stale revision, manual sample without prefill, assisted sample original preservation, missing-state rejection, invalid rectangle rejection, submit idempotency, administrator return-for-rework, and the rule that autosave never increments submitted progress.

Every autosave appends an audit event containing `changedFieldIds`, actor, project, sample, annotation side, revision, and timestamp. `returnSubmission` preserves the immutable submission, records an administrator reason, and creates a new editable draft version from that submission.

Run: `npm run verify:visual-annotation-schema && node server/scripts/verifyVisualAnnotationDrafts.js`

Expected: PASS with `{ ok: true, autosaves: 3, submissions: 2 }`.

- [ ] **Step 6: Register and commit Task 4**

Add `"verify:visual-annotation-drafts": "node server/scripts/verifyVisualAnnotationDrafts.js"`.

```bash
git add package.json server/visualOntology/annotationSchema.js server/services/visualAnnotationDraftService.js server/scripts/verifyVisualAnnotationSchema.js server/scripts/verifyVisualAnnotationDrafts.js
git commit -m "feat: persist visual annotation drafts"
```

### Task 5: Signed batches, disagreement queue, adjudication, and resolved output

**Files:**
- Create: `server/services/visualAnnotationAdjudicationService.js`
- Create: `server/scripts/verifyVisualAnnotationAdjudication.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: immutable per-sample submissions, project prepared-manifest artifact, `createAnnotationBatchArtifact`, `compareAnnotationBatches`, `createAnnotationAgreementArtifact`, and `createResolvedAnnotationBatchArtifact`.
- Produces: `finalizeAnnotatorBatch`, `getAdjudicationQueue`, `saveResolution`, and `finalizeResolvedBatch`.

- [ ] **Step 1: Write the failing adjudication verifier**

Create 30 paired submissions with two disagreements. Assert that a batch cannot be signed until one annotator has submitted all 30, that A and B use different annotator IDs, that only the adjudicator sees both values, and that resolved output is impossible while one disagreement remains.

- [ ] **Step 2: Assemble existing signed annotation batches**

Map each immutable submission to the exact v2 record shape. Use the draft creation time as `startedAt`, the immutable submission time as `completedAt`, the project prepared manifest, and the existing artifact authority. Store signed artifacts on the project only after full batch validation.

```js
const batch = {
  schemaVersion: ANNOTATION_BATCH_SCHEMA_VERSION,
  ontologyVersion: project.ontologyVersion,
  mode: "real_pilot",
  annotatorId,
  records: submissions.map(toAnnotationBatchRecord)
};
```

- [ ] **Step 3: Create the restricted disagreement queue**

After both signed batches exist, call `compareAnnotationBatches`. Persist disagreement keys and both evidence-bearing values in `visualAnnotationAdjudications`; return them only to the project adjudicator and administrators.

- [ ] **Step 4: Save exact resolutions and finalize**

Accept only `left`, `right`, or a fully validated `canonical` value. Once every disagreement is resolved, create the agreement artifact and resolved annotation artifact, set project status to `resolved`, and retain all parent digests.

- [ ] **Step 5: Run the focused verifier**

Run: `node server/scripts/verifyVisualAnnotationAdjudication.js`

Expected: PASS with `{ ok: true, samples: 30, disagreements: 2, resolved: true }`.

- [ ] **Step 6: Register and commit Task 5**

Add `"verify:visual-annotation-adjudication": "node server/scripts/verifyVisualAnnotationAdjudication.js"`.

```bash
git add package.json server/services/visualAnnotationAdjudicationService.js server/scripts/verifyVisualAnnotationAdjudication.js
git commit -m "feat: adjudicate visual annotations"
```

### Task 6: Authenticated HTTP API

**Files:**
- Modify: `server/services/authService.js`
- Modify: `server/routes/auth.js`
- Create: `server/routes/visualAnnotations.js`
- Modify: `server/index.js`
- Create: `server/scripts/verifyVisualAnnotationHttp.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Tasks 1–5 services and existing `requireAuth`, `requireRole`, `sendSuccess`, upload middleware, and reference-asset upload endpoint.
- Produces: the `/api/visual-annotations` API and administrator user listing.

- [ ] **Step 1: Write the failing HTTP verifier**

Start `app` against the existing test database helpers and verify cookies and role boundaries for these routes:

```text
GET    /api/auth/users
POST   /api/visual-annotations/projects
GET    /api/visual-annotations/projects
GET    /api/visual-annotations/projects/:projectId
POST   /api/visual-annotations/projects/:projectId/import-preview
POST   /api/visual-annotations/projects/:projectId/samples/activate
POST   /api/visual-annotations/projects/:projectId/prefill/estimate
POST   /api/visual-annotations/projects/:projectId/prefill/approve
GET    /api/visual-annotations/projects/:projectId/queue
GET    /api/visual-annotations/projects/:projectId/samples/:sampleId
GET    /api/visual-annotations/projects/:projectId/samples/:sampleId/image
PATCH  /api/visual-annotations/projects/:projectId/samples/:sampleId/draft
POST   /api/visual-annotations/projects/:projectId/samples/:sampleId/submit
POST   /api/visual-annotations/projects/:projectId/samples/:sampleId/return
GET    /api/visual-annotations/projects/:projectId/adjudications
PATCH  /api/visual-annotations/projects/:projectId/adjudications/:adjudicationId
POST   /api/visual-annotations/projects/:projectId/resolve
```

Assertions must include 401 without login, 403 for wrong project role, no A/B cross-read, no assignment mapping in annotator JSON, stale draft 409, administrator-only return-for-rework with preserved submission history, project-participant image access, outsider image denial, and live prefill rejection.

- [ ] **Step 2: Add administrator-only active-user listing**

Add `listUsers()` to `authService` returning only `publicUser` records. Add `GET /api/auth/users` guarded by `requireRoleAlways("admin")`.

- [ ] **Step 3: Implement thin visual-annotation routes**

Routes must parse inputs, pass `req.currentUser` to services, and use the shared error middleware. `import-preview` uses `multer.memoryStorage()` with one `.csv` or `.xlsx` file and a 5 MB limit. Image bytes continue through `/api/reference-assets/upload` in chunks of at most eight.

The sample-image route must call `visualAnnotationImportService.resolveSampleObject`, then create a five-minute signed object URL. It must not call the ordinary owner-only reference resolver with an annotator identity, and it must not expose bucket or object keys in JSON.

- [ ] **Step 4: Mount and serve the new frontend modules**

Mount `app.use("/api/visual-annotations", visualAnnotationRoutes)` before the 404 handler. Add `visualAnnotationState.js` and `visualAnnotationWorkspace.js` to the explicit frontend file allowlist.

- [ ] **Step 5: Run the HTTP verifier**

Run: `node server/scripts/verifyVisualAnnotationHttp.js`

Expected: PASS with role matrix, 409 stale-write check, and `providerCalls: 0`.

- [ ] **Step 6: Register and commit Task 6**

Add `"verify:visual-annotation-http": "node server/scripts/verifyVisualAnnotationHttp.js"`.

```bash
git add package.json server/services/authService.js server/routes/auth.js server/routes/visualAnnotations.js server/index.js server/scripts/verifyVisualAnnotationHttp.js
git commit -m "feat: expose visual annotation api"
```

### Task 7: Frontend state model and A-layout shell

**Files:**
- Create: `visualAnnotationState.js`
- Create: `visualAnnotationWorkspace.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Create: `server/scripts/verifyVisualAnnotationUi.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: the Task 6 HTTP API and existing `apiRequest`, current-user updates, sidebar view switching, button/input styles.
- Produces: global `FrameVisualAnnotationState` pure helpers and `FrameVisualAnnotationWorkspace.create(options)`.

- [ ] **Step 1: Write the failing static/UI verifier**

Assert the navigation button, `visualAnnotationView`, five subviews, A two-column workbench, 15-domain navigation host, image/evidence stage, autosave status, progress regions, and both new scripts exist. Require ARIA live regions and real buttons/inputs.

Run: `node server/scripts/verifyVisualAnnotationUi.js`

Expected: FAIL because the new assets do not exist.

- [ ] **Step 2: Implement pure UI state helpers**

Create helpers with CommonJS and browser exports for unit verification:

```js
function domainProgress(fields, values) {
  return fields.reduce((result, field) => {
    const value = values[field.fieldId];
    result.total += 1;
    if (value && ["observed", "unknown", "not_observable", "not_applicable"].includes(value.state)) result.confirmed += 1;
    if (value?.error) result.errors += 1;
    return result;
  }, { total: 0, confirmed: 0, errors: 0 });
}

function fieldWasModified(prefill, current) {
  return prefill !== null && JSON.stringify(prefill) !== JSON.stringify(current);
}
```

- [ ] **Step 3: Add the navigation entry and five page sections**

Add one sidebar entry named `视觉标注` and a single top-level `visualAnnotationView`. Inside it add project, import, prefill approval, workbench, and adjudication sections. Keep sections hidden until selected by the feature controller.

- [ ] **Step 4: Add the confirmed A balanced layout**

Use semantic markup: left image figure with SVG evidence overlay; right accordion with all 15 domain headers and one expanded field list; footer progress and `完成并下一张`. Do not include control-group labels.

- [ ] **Step 5: Add scoped responsive styles**

Prefix new selectors with `.visual-annotation-`. At desktop use two columns near 1:1; below 760 px stack image above fields. Preserve visible focus styles and avoid fixed viewport heights or internal page scrolling.

- [ ] **Step 6: Register view initialization without growing `app.js` behavior**

Add the view element to the existing `views` map and call the dedicated controller when the view activates. Pass `apiRequest` and `() => currentUser`; do not duplicate authentication or fetch helpers.

- [ ] **Step 7: Run the UI verifier and commit**

Add `"verify:visual-annotation-ui": "node server/scripts/verifyVisualAnnotationUi.js"`.

Run: `node server/scripts/verifyVisualAnnotationUi.js`

Expected: PASS with `{ ok: true, domains: 15, layout: "balanced-two-column" }`.

```bash
git add package.json visualAnnotationState.js visualAnnotationWorkspace.js index.html app.js styles.css server/scripts/verifyVisualAnnotationUi.js
git commit -m "feat: add visual annotation workspace shell"
```

### Task 8: Administrator import and prefill workflow UI

**Files:**
- Modify: `visualAnnotationWorkspace.js`
- Modify: `visualAnnotationState.js`
- Modify: `server/scripts/verifyVisualAnnotationUi.js`
- Create: `server/scripts/verifyVisualAnnotationAdminUi.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: project/user/import/prefill endpoints and reference-asset upload endpoint.
- Produces: project creation, role selection, CSV/XLSX preview, chunked image upload, activation review, and simulation approval screens.

- [ ] **Step 1: Write controller tests before behavior**

Use injected request/upload functions and fake DOM hosts. Assert that the controller uploads at most eight images per request, aligns server asset IDs by filename, never activates samples when preview has errors, and never approves without the latest estimate ID.

- [ ] **Step 2: Implement project and role selection**

Load active users for administrators, require three distinct project participants, and render server validation messages next to the relevant selector.

- [ ] **Step 3: Implement metadata preview and image matching**

Upload one metadata file to `import-preview`, match selected image files by exact normalized filename, show missing/extra/duplicate files, then upload valid images to the existing reference endpoint in chunks of eight. Call `samples/activate` only after all chunks succeed.

- [ ] **Step 4: Implement estimate-before-approval**

Render image count, model, estimated calls, `¥0.00`, assisted count, manual count, and simulation mode. The approval button posts the exact estimate ID and becomes disabled after one accepted operation.

- [ ] **Step 5: Verify partial-failure recovery**

Tests must prove retry only resends failed upload chunks, activation does not duplicate successful reference assets, a changed estimate invalidates the previous approval button, an administrator can return one immutable submission with a required reason, and no live mode can be selected in the UI.

Run: `node server/scripts/verifyVisualAnnotationAdminUi.js && node server/scripts/verifyVisualAnnotationUi.js`

Expected: both PASS and report `providerCalls: 0`.

- [ ] **Step 6: Register and commit Task 8**

Add `"verify:visual-annotation-admin-ui": "node server/scripts/verifyVisualAnnotationAdminUi.js"`.

```bash
git add package.json visualAnnotationWorkspace.js visualAnnotationState.js server/scripts/verifyVisualAnnotationUi.js server/scripts/verifyVisualAnnotationAdminUi.js
git commit -m "feat: add annotation import and prefill ui"
```

### Task 9: Annotation, evidence, progress, and adjudication UI

**Files:**
- Modify: `visualAnnotationWorkspace.js`
- Modify: `visualAnnotationState.js`
- Modify: `styles.css`
- Create: `server/scripts/verifyVisualAnnotationInteraction.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: queue, sample, draft, submit, adjudication, and resolve endpoints.
- Produces: complete annotator and adjudicator interactions for the confirmed design.

- [ ] **Step 1: Write failing interaction tests**

Cover one-domain expansion, value editing, original-to-human diff, missing-state controls, normalized evidence rectangles, debounced autosave, stale revision recovery, explicit completion, image-load failure blocking, progress calculations, and adjudicator left/right/canonical selection.

- [ ] **Step 2: Render ontology-driven field controls**

Use `dataType` and `allowedValues` from the server. Render native selects for enums, numeric inputs for numbers, text inputs for strings, and checkbox groups for arrays. Always expose the three missing states.

- [ ] **Step 3: Implement evidence rectangles**

Pointer drag on the SVG overlay creates `{ x, y, width, height }` normalized to the displayed image. Clamp coordinates to `[0,1]`, support selection/removal, and preserve rectangles across resize by redrawing from normalized values.

- [ ] **Step 4: Implement safe autosave**

Debounce edits by 600 ms, send `expectedRevision`, show `saving`, `saved`, or `failed`, and keep a local unsent snapshot after failure. On 409, stop automatic overwrite and offer `重新加载服务器版本`; never automatically resend a stale mutation.

- [ ] **Step 5: Implement completion and progress**

Completion invokes the server submit endpoint. Map validation errors to domain and field, expand the first failing domain, and scroll the field into view. Batch, image, and domain progress come from submitted/confirmed counts; save state remains separate.

- [ ] **Step 6: Implement adjudication UI**

Show only disagreement fields, A/B values, notes, confidence, and evidence overlays. Require one of left/right/canonical. Disable final resolve until every disagreement has a saved resolution.

- [ ] **Step 7: Run the interaction verifier**

Add `"verify:visual-annotation-interaction": "node server/scripts/verifyVisualAnnotationInteraction.js"`.

Run: `node server/scripts/verifyVisualAnnotationInteraction.js`

Expected: PASS with autosave retry count `0` after stale conflict, evidence coordinates within `[0,1]`, and all three progress levels correct.

- [ ] **Step 8: Commit Task 9**

```bash
git add package.json visualAnnotationWorkspace.js visualAnnotationState.js styles.css server/scripts/verifyVisualAnnotationInteraction.js
git commit -m "feat: complete annotation and adjudication ui"
```

### Task 10: End-to-end readiness gate and operator documentation

**Files:**
- Create: `server/services/visualAnnotationMetricsService.js`
- Create: `server/scripts/verifyVisualAnnotationMetrics.js`
- Modify: `server/routes/visualAnnotations.js`
- Modify: `visualAnnotationWorkspace.js`
- Create: `server/scripts/verifyVisualAnnotationWorkbench.js`
- Create: `docs/quality/visual-annotation-workbench-runbook.md`
- Modify: `package.json`

**Interfaces:**
- Consumes: every focused verifier, stored drafts/submissions/adjudications, and the complete HTTP/UI flow.
- Produces: `getProjectMetrics(projectId, actor)`, `GET /api/visual-annotations/projects/:projectId/metrics`, one aggregate readiness command, and a no-paid-call operating procedure.

- [ ] **Step 1: Write the failing metrics verifier**

Assert exact batch/image/domain progress, median image time, per-field prefill modification rate, evidence completion rate, domain-return count, submit-block reasons, A/B disagreement rate, and adjudication reasons. Annotators may read only their own progress; administrators and adjudicators may read aggregate metrics; no response contains formal per-sample assignment mode.

Run: `node server/scripts/verifyVisualAnnotationMetrics.js`

Expected: FAIL because `visualAnnotationMetricsService.js` does not exist.

- [ ] **Step 2: Implement derived metrics and project summary UI**

Derive metrics from immutable submissions, draft audit events, and adjudications rather than maintaining mutable counters. Add the metrics route with project-role filtering and render aggregate progress on the project page. Do not produce a composite annotator-performance score or ranking.

Run: `node server/scripts/verifyVisualAnnotationMetrics.js`

Expected: PASS with exact fixture counts and no assignment mapping leakage.

- [ ] **Step 3: Write the aggregate verifier**

The script must run each focused verifier once, fail on non-zero exit or stderr, and then execute an HTTP scenario with 30 samples, four categories, two annotators, one adjudicator, 24 assisted samples, six manual samples, two disagreements, and one resolved artifact.

```js
const commands = [
  "verify:visual-annotation-project",
  "verify:visual-annotation-import",
  "verify:visual-annotation-prefill",
  "verify:visual-annotation-drafts",
  "verify:visual-annotation-adjudication",
  "verify:visual-annotation-http",
  "verify:visual-annotation-ui",
  "verify:visual-annotation-admin-ui",
  "verify:visual-annotation-interaction",
  "verify:visual-annotation-metrics"
];
```

- [ ] **Step 4: Write the runbook**

Document exact administrator steps, required environment variables for the existing artifact authority, CSV/XLSX columns, image chunk behavior, simulation-only approval, role visibility, autosave recovery, return-for-rework procedure, and resolved artifact location. State explicitly that live visual analysis and paid generation are disabled.

- [ ] **Step 5: Register the metrics and aggregate scripts**

Add:

```json
"verify:visual-annotation-metrics": "node server/scripts/verifyVisualAnnotationMetrics.js",
"verify:visual-annotation-workbench": "node server/scripts/verifyVisualAnnotationWorkbench.js"
```

Append `npm run verify:visual-annotation-workbench` once to the root `verify` command after `verify:visual-ontology-pilot`.

- [ ] **Step 6: Run focused aggregate verification**

Run: `npm run verify:visual-annotation-workbench`

Expected: exit 0 with summary `{ samples: 30, assisted: 24, manual: 6, providerCalls: 0, disagreements: 2, resolved: true }`.

- [ ] **Step 7: Run repository verification**

Run with the repository's normal local PostgreSQL test environment: `npm run verify`

Expected: exit 0, including the aggregate exactly once.

- [ ] **Step 8: Inspect scope and secrets**

Run:

```bash
git diff --check
git status --short
git diff --name-only c9bdd01..HEAD
rg -n "VISUAL_PILOT_APPROVAL_SECRET|assignmentMode|providerCalls" index.html app.js visualAnnotationState.js visualAnnotationWorkspace.js server/routes server/services docs/quality/visual-annotation-workbench-runbook.md
```

Expected: no secret values; no annotator response serializer exposes `assignmentMode`; all implementation files trace to this plan; unrelated pre-existing files remain untouched.

- [ ] **Step 9: Commit Task 10**

```bash
git add package.json server/services/visualAnnotationMetricsService.js server/routes/visualAnnotations.js visualAnnotationWorkspace.js server/scripts/verifyVisualAnnotationMetrics.js server/scripts/verifyVisualAnnotationWorkbench.js docs/quality/visual-annotation-workbench-runbook.md
git commit -m "test: verify visual annotation workbench"
```

## Execution Completion Gate

Implementation is complete only when:

- All ten task commits exist and each task's focused verifier passes.
- `npm run verify:visual-annotation-workbench` reports 30 samples, a 24/6 split, zero provider calls, two signed annotation batches, a complete agreement, and one resolved artifact.
- Full `npm run verify` exits 0.
- A broad review finds no Critical or Important issue in role isolation, assignment mapping, HMAC artifact parents, autosave concurrency, evidence validation, upload ownership, or provider-call prevention.
- No real model prefill, paid generation, crawler, or external publish action has occurred.
