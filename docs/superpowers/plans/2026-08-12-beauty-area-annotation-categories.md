# Beauty-Area Annotation Categories Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make visual-annotation datasets use `face`, `brow`, `eye`, `lip`, and `skincare` while preserving `cosmetics` in unrelated generation strategies and the approved visual-pattern catalog.

**Architecture:** Treat beauty area as the visual-annotation sample category and make the ontology catalog its authoritative value set. Validate metadata at preview time, enforce a 4–5-area real-pilot envelope at activation, migrate only annotation/ontology fixtures, and leave prompt/pattern registries unchanged. Regenerate the standalone XLSX template from the same five literal values and verify it with the server's real ExcelJS parser.

**Tech Stack:** Node.js CommonJS, ExcelJS, JSON fixtures, repository verification scripts, `@oai/artifact-tool` for XLSX authoring.

**Delivery Method:** Inline TDD execution in the current isolated worktree; no subagents are required for this scoped change.

## Global Constraints

- Visual annotation accepts exactly `face`, `brow`, `eye`, `lip`, and `skincare`.
- Metadata remains exactly 15 columns; `suiteId` remains the only optional column.
- Real-pilot datasets contain 30–60 images, 12–20 listings, and 4–5 beauty areas.
- Prompt strategies, generation strategies, and `visual-patterns-cosmetics-v0.1` retain `cosmetics` as their industry identifier.
- Do not rewrite historical design documents or add a product-type column.
- Do not call live or paid models.
- Work only in the isolated worktree; do not touch the conflicted main checkout.

---

### Task 1: Make the ontology advertise beauty-area categories

**Files:**
- Modify: `server/scripts/verifyVisualOntologyCatalog.js`
- Modify: `server/fixtures/visual-ontology-v0.1.json`
- Modify: `server/visualOntology/ontologyCatalog.js`

**Interfaces:**
- Consumes: `validateOntologyCatalog(catalog)` and `selectApplicableFields(context)`.
- Produces: `SUPPORTED_CATEGORIES = ["face", "brow", "eye", "lip", "skincare"]` as the annotation ontology contract.

- [ ] **Step 1: Write the failing catalog behavior assertions**

Replace the two old category contexts with literal beauty-area contexts and require the fixture to expose the five new values:

```js
expect(count({ category: "face", slotId: "hero", hasCopy: true, hasPerson: true }) <= 70,
  "Face copy+person context must stay within the envelope");
expect(count({ category: "eye", slotId: "product_detail", hasProps: true, isComparison: true }) <= 70,
  "Eye detail context must stay within the envelope");
expect(fixture.supportedCategories.join(",") === "face,brow,eye,lip,skincare",
  "Raw fixture must declare beauty-area categories");
```

Use `face` instead of `home` in the deliberately below-envelope test. Keep `toys` as the unsupported negative value.

- [ ] **Step 2: Run the test and verify RED**

Run: `npm.cmd run verify:visual-ontology-catalog`

Expected: FAIL because the fixture and production constant still contain `cosmetics,home,electronics,apparel,sports`.

- [ ] **Step 3: Implement the ontology category values**

Change only these authoritative lists:

```js
const SUPPORTED_CATEGORIES = ["face", "brow", "eye", "lip", "skincare"];
```

```json
"supportedCategories": ["face", "brow", "eye", "lip", "skincare"]
```

Do not modify `server/fixtures/visual-patterns-cosmetics-v0.1.json`, `promptStrategyRegistry.js`, or their tests.

- [ ] **Step 4: Run the catalog and schema checks and verify GREEN**

Run:

```powershell
npm.cmd run verify:visual-ontology-catalog
npm.cmd run verify:visual-annotation-schema
```

Expected: both PASS. If the schema test fails solely because its annotation contexts use old categories, migrate those contexts to literal beauty-area values without changing assertions or field behavior.

- [ ] **Step 5: Commit the ontology contract**

```powershell
git add server/fixtures/visual-ontology-v0.1.json server/visualOntology/ontologyCatalog.js server/scripts/verifyVisualOntologyCatalog.js server/scripts/verifyVisualAnnotationSchema.js
git commit -m "feat: define beauty-area annotation categories"
```

---

### Task 2: Reject invalid metadata categories during preview

**Files:**
- Modify: `server/scripts/verifyVisualAnnotationImport.js`
- Modify: `server/services/visualAnnotationImportService.js`

**Interfaces:**
- Consumes: `parseMetadataWorkbook(buffer, fileName)`.
- Produces: preview-time `VISUAL_ANNOTATION_METADATA_CATEGORY_INVALID` with `{ row, column: "category", value, allowedValues }`.

- [ ] **Step 1: Write failing preview validation tests**

Change the import fixture's category generator to:

```js
const BEAUTY_AREAS = ["face", "brow", "eye", "lip", "skincare"];
category: BEAUTY_AREAS[index % categoryCount],
```

Add two real parser assertions:

```js
const legacy = rows();
legacy[0].category = "cosmetics";
await assert.rejects(
  () => parseMetadataWorkbook(csvBuffer(legacy), "metadata.csv"),
  (error) => error.code === "VISUAL_ANNOTATION_METADATA_CATEGORY_INVALID"
    && error.details.row === 2
    && error.details.column === "category"
    && error.details.value === "cosmetics"
);

const unknown = rows();
unknown[1].category = "hair";
await assert.rejects(
  () => parseMetadataWorkbook(csvBuffer(unknown), "metadata.csv"),
  (error) => error.code === "VISUAL_ANNOTATION_METADATA_CATEGORY_INVALID"
    && error.details.row === 3
    && error.details.value === "hair"
);
```

- [ ] **Step 2: Run the test and verify RED**

Run: `npm.cmd run verify:visual-annotation-import`

Expected: FAIL because the current parser accepts any non-empty category.

- [ ] **Step 3: Add minimal category validation**

Import the ontology catalog once and validate the normalized row after required-value validation:

```js
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");
const BEAUTY_AREA_CATEGORIES = new Set(getOntologyCatalog().supportedCategories);

if (!BEAUTY_AREA_CATEGORIES.has(row.category)) {
  metadataError(
    "VISUAL_ANNOTATION_METADATA_CATEGORY_INVALID",
    "Metadata category must be a supported beauty area",
    { row: index + 2, column: "category", value: row.category, allowedValues: [...BEAUTY_AREA_CATEGORIES] }
  );
}
```

- [ ] **Step 4: Run import verification and verify GREEN**

Run: `npm.cmd run verify:visual-annotation-import`

Expected: PASS, including CSV/XLSX parity, legacy-value rejection, and activation behavior.

- [ ] **Step 5: Commit preview validation**

```powershell
git add server/services/visualAnnotationImportService.js server/scripts/verifyVisualAnnotationImport.js
git commit -m "feat: validate beauty areas during annotation import"
```

---

### Task 3: Enforce the 4–5 beauty-area pilot envelope

**Files:**
- Modify: `server/scripts/verifyVisualSampleManifest.js`
- Modify: `server/scripts/verifyVisualAnnotationImport.js`
- Modify: `server/visualOntology/sampleManifest.js`

**Interfaces:**
- Consumes: `validateRealPilotManifest(manifest)` and import activation.
- Produces: accepted category-count range `[4, 5]` and a failure message describing beauty areas.

- [ ] **Step 1: Write failing boundary assertions**

Use beauty-area literals in generated real-pilot fixtures. Change boundary cases to `[12,4]`, `[12,5]`, `[20,4]`, and `[20,5]`. Add explicit rejected corpora for 3 and 6 categories:

```js
expectError(() => validateRealPilotManifest(corpusWithCounts(12, 3)), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");
expectError(() => validateRealPilotManifest(corpusWithCounts(12, 6)), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID");
```

In the import test, retain the existing 7-category rejection and add a 3-category rejection if not already covered.

- [ ] **Step 2: Run boundary tests and verify RED**

Run:

```powershell
npm.cmd run verify:visual-sample-manifest
npm.cmd run verify:visual-annotation-import
```

Expected: the 6-category corpus currently passes the old `4–6` condition, causing the new assertion to fail.

- [ ] **Step 3: Implement the 4–5 range**

Change the envelope condition and message only:

```js
if (normalized.samples.length < 30 || normalized.samples.length > 60
  || listingCount < 12 || listingCount > 20 || categoryCount < 4 || categoryCount > 5) {
  invalid(
    "SAMPLE_REAL_PILOT_ENVELOPE_INVALID",
    "Real pilot requires 30-60 images, 12-20 listings, and 4-5 beauty areas",
    { imageCount: normalized.samples.length, listingCount, categoryCount }
  );
}
```

- [ ] **Step 4: Verify GREEN**

Run:

```powershell
npm.cmd run verify:visual-sample-manifest
npm.cmd run verify:visual-annotation-import
```

Expected: both PASS.

- [ ] **Step 5: Commit the envelope**

```powershell
git add server/visualOntology/sampleManifest.js server/scripts/verifyVisualSampleManifest.js server/scripts/verifyVisualAnnotationImport.js
git commit -m "feat: enforce beauty-area pilot coverage"
```

---

### Task 4: Migrate visual-annotation flow fixtures without touching generation categories

**Files:**
- Modify only as required: `server/scripts/verifyVisualAnnotationAgreement.js`
- Modify only as required: `server/scripts/verifyVisualAnnotationAdjudication.js`
- Modify only as required: `server/scripts/verifyVisualAnnotationDrafts.js`
- Modify only as required: `server/scripts/verifyVisualAnnotationHttp.js`
- Modify only as required: `server/scripts/verifyVisualAnnotationMetrics.js`
- Modify only as required: `server/scripts/verifyVisualAnnotationPrefill.js`
- Modify only as required: `server/scripts/verifyVisualAnnotationSchema.js`
- Modify only as required: `server/scripts/verifyVisualAnnotationWorkbench.js`
- Modify only as required: `server/scripts/verifyVisualSignedArtifacts.js`

**Interfaces:**
- Consumes: annotation sample contexts and prepared manifests.
- Produces: end-to-end annotation fixtures using only the five beauty areas.

- [ ] **Step 1: Run the annotation suite to collect exact failing consumers**

Run:

```powershell
npm.cmd run verify:visual-annotation-workbench
```

Expected: FAIL where an annotation fixture still supplies an old cross-industry category to the new ontology/import contract. Record only those files; do not bulk-replace repository-wide `cosmetics`.

- [ ] **Step 2: Migrate only failing annotation fixtures**

Use this literal sequence wherever a 4–5-category annotation dataset is constructed:

```js
const categories = ["face", "brow", "eye", "lip", "skincare"];
```

For single-category contexts use a semantically suitable beauty area (`face` for foundation/base examples, `eye` for mascara/eye examples, `lip` for lip examples). Preserve all unrelated IDs, assertions, roles, counts, statuses, and audit behavior.

Do not change:

```text
server/fixtures/visual-patterns-cosmetics-v0.1.json
server/visualOntology/patternCatalog.js
server/services/promptStrategyRegistry.js
server/scripts/verifyVisualPatternCatalog.js
server/scripts/verifyPrompt*.js
```

- [ ] **Step 3: Run the annotation suite and verify GREEN**

Run: `npm.cmd run verify:visual-annotation-workbench`

Expected: PASS through project creation, import, 80/20 simulated prefill, drafts, agreement, adjudication, metrics, UI, and HTTP flows.

- [ ] **Step 4: Prove generation/pattern compatibility remains intact**

Run:

```powershell
npm.cmd run verify:visual-pattern-catalog
npm.cmd run verify:prompt-compiler
npm.cmd run verify:prompt-optimization
```

Expected: all PASS while their industry category remains `cosmetics`.

- [ ] **Step 5: Commit the fixture migration**

```powershell
git add server/scripts/verifyVisualAnnotation*.js server/scripts/verifyVisualSignedArtifacts.js
git commit -m "test: migrate annotation flows to beauty areas"
```

Before committing, inspect `git diff --cached` and unstage any prompt or pattern files.

---

### Task 5: Regenerate and verify the user XLSX template

**Files:**
- Modify output artifact: `outputs/019fd616-a334-7161-aead-ca63a6e5fff8/visual-annotation-metadata-template.xlsx`
- Use existing conversation builder outside the repository: `C:/tmp/visual-annotation-template-019fd616/build_template.mjs`

**Interfaces:**
- Consumes: the exact 15 `REQUIRED_COLUMNS` from `visualAnnotationImportService` and beauty-area values.
- Produces: a user-fillable workbook whose first worksheet is `metadata`.

- [ ] **Step 1: Update the template builder's literal category values**

Set the `metadata` category validation list to:

```js
["face", "brow", "eye", "lip", "skincare"]
```

Update “允许值”, “字段说明”, “填写示例”, and “准备检查” to describe beauty areas and the 4–5 coverage range. Use examples whose category values match their product descriptions. Do not change the 15 metadata headers.

- [ ] **Step 2: Generate the workbook with the bundled runtime**

Run:

```powershell
& 'C:\Users\EDY\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' 'C:\tmp\visual-annotation-template-019fd616\build_template.mjs'
```

Expected: exit 0 and export the workbook to the existing output path.

- [ ] **Step 3: Verify real importer compatibility**

Load the final workbook with project `exceljs`; assert:

```js
workbook.worksheets[0].name === "metadata"
workbook.worksheets[0].getRow(1).values.slice(1) deep-equals REQUIRED_COLUMNS
```

Run `parseMetadataWorkbook` against the blank workbook and require the expected `VISUAL_ANNOTATION_METADATA_ROWS_INVALID`, proving that packaging and headers are valid and only data rows are absent.

- [ ] **Step 4: Visually verify all five worksheets**

Render and inspect `metadata`, `字段说明`, `允许值`, `填写示例`, and `准备检查`. Confirm no clipped headers, old category values, broken formulas, or unreadable instructions.

- [ ] **Step 5: Commit the template artifact if it is repository-tracked**

Run `git status --short -- outputs/...`. If tracked, commit only the workbook. If ignored/untracked by policy, leave it as the conversation deliverable and report its absolute path.

---

### Task 6: Final regression and browser handoff

**Files:**
- No new production files expected.
- Verify all files changed by Tasks 1–5.

**Interfaces:**
- Consumes: completed implementation and regenerated workbook.
- Produces: fresh evidence that annotation accepts beauty areas and unrelated generation behavior remains intact.

- [ ] **Step 1: Run syntax and focused verification**

Run:

```powershell
node --check server/services/visualAnnotationImportService.js
node --check server/visualOntology/ontologyCatalog.js
node --check server/visualOntology/sampleManifest.js
npm.cmd run verify:visual-ontology-catalog
npm.cmd run verify:visual-annotation-workbench
npm.cmd run verify:visual-pattern-catalog
npm.cmd run verify:prompt-compiler
```

Expected: every command exits 0.

- [ ] **Step 2: Audit the diff boundary**

Run:

```powershell
git diff HEAD~4 --name-only
git diff HEAD~4 -- server/services/promptStrategyRegistry.js server/fixtures/visual-patterns-cosmetics-v0.1.json server/visualOntology/patternCatalog.js
```

Expected: no diff in the three protected generation/pattern files.

- [ ] **Step 3: Restart only the isolated preview server**

Stop only the process owning port 3002 after verifying its executable/command line points at the isolated preview worktree. Restart it with process-scoped preview signing variables. Do not stop ports 3000 or 3001.

- [ ] **Step 4: Verify the in-app preview**

Navigate the existing handoff tab to `http://localhost:3002/`, confirm there are no page errors, the visual-annotation entry works, and existing draft projects remain accessible. The category values are file-driven, so do not create or activate a paid/live project solely for UI verification.

- [ ] **Step 5: Final commit and report**

Commit any remaining implementation changes with:

```powershell
git add server/services/visualAnnotationImportService.js server/visualOntology/ontologyCatalog.js server/visualOntology/sampleManifest.js server/fixtures/visual-ontology-v0.1.json server/scripts/verifyVisualAnnotation*.js server/scripts/verifyVisualOntologyCatalog.js server/scripts/verifyVisualSampleManifest.js
git commit -m "feat: support beauty-area visual annotation datasets"
```

Report the isolated commit IDs, verification commands, preview URL, and the updated XLSX template path. Do not merge into the conflicted main checkout.
