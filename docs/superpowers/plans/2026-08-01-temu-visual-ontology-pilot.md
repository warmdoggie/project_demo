# TEMU Visual Ontology Pilot Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and run a small-sample, offline-first experiment that tests whether TEMU product imagery can be described with a 15-domain/120-field ontology and whether selected observations can improve generation prompts without reducing fidelity or compliance.

**Architecture:** Add a focused `server/visualOntology/` domain package for ontology definitions, sample governance, annotation agreement, FABE planning, pattern cards, constraint compilation, evaluation, and A/B experiment reporting. Keep real image collection and paid generation outside automated verification; the existing `promptCompiler` receives an optional validated constraint pack so baseline and optimized prompts can be compared with identical inputs.

**Tech Stack:** Node.js CommonJS, JSON fixtures, existing `adm-zip` dependency where archive inspection is needed, existing FRAME prompt compiler and verification-script conventions, Markdown protocols, PowerShell-compatible npm commands.

## Global Constraints

- Platform is exactly `TEMU`.
- Long-term scope is multi-category; the pilot uses cosmetics as the anchor plus 3–5 visually distinct comparison categories.
- Pilot corpus is 30–60 images from 12–20 listings across 4–6 categories.
- Pilot generation matrix is 6–12 tasks across at least 3 categories.
- Each A/B arm produces at least 3 candidates per task when real generation is authorized.
- The ontology contains exactly 15 domains and 120 uniquely numbered fields.
- A single image activates approximately 35–70 applicable fields; inactive fields use explicit missing-value semantics.
- This is a pilot envelope, to be calibrated against the real sample distribution.
- A generation task receives 15–30 compiled constraints, never all 120 fields.
- Evidence types are exactly `fact`, `observation`, `inference`, and `evaluation`.
- Missing-value states are exactly `not_applicable`, `not_observable`, and `unknown`.
- Constraint strengths are exactly `hard`, `target`, `soft`, and `negative`.
- Evidence levels are exactly `verified_performance`, `platform_signal`, `curated_reference`, `ordinary_competitor`, `own_product`, and `generated_candidate`.
- Product facts outrank platform rules, slot targets, reference patterns, and style preferences in that order.
- Competitor identity, brand, copy, ingredient, claim, certification, SKU, and accessory data must never enter own-product constraints.
- Hard fidelity or compliance failures cannot be offset by an aggregate score.
- No large-scale crawler, model training, annotation UI, automatic online publishing, or online conversion claim is included.
- Automated verification must not call paid providers or require network access.
- Source design: `docs/superpowers/specs/2026-08-01-temu-visual-ontology-pilot-design.md`.

---

## File Structure

### New domain files

- `server/visualOntology/ontologyCatalog.js` — loads and validates the versioned 120-field catalog.
- `server/visualOntology/annotationSchema.js` — selects applicable fields and validates image/suite annotation records.
- `server/visualOntology/fabeRegistry.js` — validates product strategy and evidence-backed FABE claims.
- `server/visualOntology/sampleManifest.js` — validates provenance, listing/suite grouping, hashes, and dataset splits.
- `server/visualOntology/annotationAgreement.js` — computes categorical and numeric agreement and field-level disagreement.
- `server/visualOntology/patternCatalog.js` — validates evidence-backed category × slot pattern cards.
- `server/visualOntology/constraintCompiler.js` — compiles facts, approved FABE, observations, patterns, and slot skills into a bounded constraint pack.
- `server/visualOntology/promptConstraintAdapter.js` — renders a validated constraint pack into existing prompt sections.
- `server/visualOntology/pilotEvaluator.js` — applies hard gates and emits the non-aggregate evaluation vector.
- `server/visualOntology/pilotExperiment.js` — creates blinded A/B matrices and computes directional outcomes.

### New fixtures and protocols

- `server/fixtures/visual-ontology-v0.1.json` — authoritative 15-domain/120-field catalog.
- `server/fixtures/visual-patterns-cosmetics-v0.1.json` — initial cosmetics pattern cards derived from approved internal experience.
- `server/fixtures/visual-ontology-pilot-fixtures.json` — synthetic, non-sensitive offline fixtures for verification.
- `docs/quality/visual-ontology-annotation-protocol.md` — human annotation rules and adjudication process.
- `docs/quality/visual-ontology-pilot-runbook.md` — real sample intake, real generation checkpoint, blind review, and decision procedure.

### New verification and runner scripts

- `server/scripts/verifyVisualOntologyCatalog.js`
- `server/scripts/verifyVisualAnnotationSchema.js`
- `server/scripts/verifyVisualFabeRegistry.js`
- `server/scripts/verifyVisualSampleManifest.js`
- `server/scripts/verifyVisualAnnotationAgreement.js`
- `server/scripts/verifyVisualPatternCatalog.js`
- `server/scripts/verifyVisualConstraintCompiler.js`
- `server/scripts/verifyPromptVisualConstraints.js`
- `server/scripts/verifyVisualPilotEvaluator.js`
- `server/scripts/verifyVisualPilotExperiment.js`
- `server/scripts/runVisualOntologyPilot.js`
- `server/scripts/fixtures/promptVisualConstraintInput.js` — complete paired baseline/optimized compiler fixture.

### Existing files modified

- `server/services/promptCompiler.js` — add optional visual-constraint sections after existing fact and identity sections.
- `server/services/promptExecutionPackage.js` — bump the compiler version when the optional input contract changes.
- `package.json` — expose focused verification and offline pilot commands; add them to `npm run verify` only after each focused verifier passes.

No UI, route, repository, database migration, or provider file changes in this pilot.

---

### Task 1: Versioned 15-domain/120-field ontology catalog

**Files:**
- Create: `server/fixtures/visual-ontology-v0.1.json`
- Create: `server/visualOntology/ontologyCatalog.js`
- Create: `server/scripts/verifyVisualOntologyCatalog.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `VISUAL_ONTOLOGY_VERSION: "visual-ontology-v0.1"`
- Produces: `getOntologyCatalog(): { version: string, domains: Domain[], fields: FieldDefinition[] }`
- Produces: `getFieldDefinition(fieldId: string): FieldDefinition`
- Produces: `validateOntologyCatalog(catalog): true`
- `FieldDefinition` keys: `fieldId`, `ordinal`, `domainId`, `nameZh`, `definition`, `evidenceType`, `dataType`, `allowedValues`, `applicableCategories`, `applicableSlots`, `activationTags`, `notApplicableTags`, `generationMapping`, `constraintStrength`, `evaluationMethod`, `errorSeverity`, `version`.

- [ ] **Step 1: Create a failing catalog verifier**

```js
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const catalog = getOntologyCatalog();
expect(catalog.version === "visual-ontology-v0.1", "Ontology version must be stable");
expect(catalog.domains.length === 15, "Ontology must contain 15 domains");
expect(catalog.fields.length === 120, "Ontology must contain 120 fields");
expect(new Set(catalog.fields.map((field) => field.fieldId)).size === 120, "Field ids must be unique");
expect(catalog.fields.every((field, index) => field.ordinal === index + 1), "Field ordinals must be continuous");
expect(catalog.fields.every((field) => field.definition && field.dataType && field.evaluationMethod), "Every field must be operationally defined");
console.log(JSON.stringify({ ok: true, domains: 15, fields: 120 }, null, 2));
```

- [ ] **Step 2: Register the focused command and verify RED**

Add to `package.json`:

```json
"verify:visual-ontology-catalog": "node server/scripts/verifyVisualOntologyCatalog.js"
```

Run: `npm run verify:visual-ontology-catalog`

Expected: FAIL with `Cannot find module '../visualOntology/ontologyCatalog'`.

- [ ] **Step 3: Create the authoritative JSON catalog**

Use the exact 15 domain titles and exact field ordinals/names from section 7 of the approved design. Use ids `D01.F001` through `D15.F120`; do not derive ids from translated names. The root contract is:

```json
{
  "version": "visual-ontology-v0.1",
  "domains": [
    { "domainId": "D01", "nameZh": "商品身份与保真", "fieldOrdinals": [1,2,3,4,5,6,7,8,9] },
    { "domainId": "D02", "nameZh": "图片角色与传播目标", "fieldOrdinals": [10,11,12,13,14,15] },
    { "domainId": "D03", "nameZh": "构图与视觉层级", "fieldOrdinals": [16,17,18,19,20,21,22,23,24,25,26] },
    { "domainId": "D04", "nameZh": "商品呈现方式", "fieldOrdinals": [27,28,29,30,31,32,33,34] },
    { "domainId": "D05", "nameZh": "镜头与透视", "fieldOrdinals": [35,36,37,38,39,40,41] },
    { "domainId": "D06", "nameZh": "光线与阴影", "fieldOrdinals": [42,43,44,45,46,47,48,49,50] },
    { "domainId": "D07", "nameZh": "色彩与影调", "fieldOrdinals": [51,52,53,54,55,56,57] },
    { "domainId": "D08", "nameZh": "背景与空间环境", "fieldOrdinals": [58,59,60,61,62,63,64,65] },
    { "domainId": "D09", "nameZh": "材质与细节表现", "fieldOrdinals": [66,67,68,69,70,71,72] },
    { "domainId": "D10", "nameZh": "道具、人物与交互", "fieldOrdinals": [73,74,75,76,77,78,79] },
    { "domainId": "D11", "nameZh": "文案与信息设计", "fieldOrdinals": [80,81,82,83,84,85,86,87,88] },
    { "domainId": "D12", "nameZh": "风格、情绪与品牌感", "fieldOrdinals": [89,90,91,92,93,94] },
    { "domainId": "D13", "nameZh": "商业说服结构", "fieldOrdinals": [95,96,97,98,99,100,101,102] },
    { "domainId": "D14", "nameZh": "技术质量与平台适配", "fieldOrdinals": [103,104,105,106,107,108,109,110] },
    { "domainId": "D15", "nameZh": "套图结构与跨图一致性", "fieldOrdinals": [111,112,113,114,115,116,117,118,119,120] }
  ],
  "fields": []
}
```

Populate all 120 entries from the approved design, with no blank definition or placeholder value. Use `applicableCategories: ["*"]` for public cross-category fields, `applicableSlots: ["*"]` for public cross-slot fields, and activation tags such as `has_copy`, `has_person`, `has_props`, `is_suite`, `is_comparison`, and `is_sku_series` for conditional fields.

- [ ] **Step 4: Implement strict catalog loading and validation**

```js
const catalog = require("../fixtures/visual-ontology-v0.1.json");
const { createHttpError } = require("../utils/errors");

const EVIDENCE_TYPES = new Set(["fact", "observation", "inference", "evaluation"]);
const CONSTRAINT_STRENGTHS = new Set(["hard", "target", "soft", "negative"]);

function fail(message, details) {
  throw createHttpError(500, "VISUAL_ONTOLOGY_INVALID", message, details);
}

function validateOntologyCatalog(value) {
  if (value.version !== "visual-ontology-v0.1") fail("Unexpected ontology version");
  if (value.domains.length !== 15 || value.fields.length !== 120) fail("Ontology cardinality is invalid");
  const ids = value.fields.map((field) => field.fieldId);
  if (new Set(ids).size !== ids.length) fail("Ontology field ids must be unique");
  value.fields.forEach((field, index) => {
    if (field.ordinal !== index + 1) fail("Ontology ordinals must be continuous", { fieldId: field.fieldId });
    if (!EVIDENCE_TYPES.has(field.evidenceType)) fail("Invalid evidence type", { fieldId: field.fieldId });
    if (!CONSTRAINT_STRENGTHS.has(field.constraintStrength)) fail("Invalid constraint strength", { fieldId: field.fieldId });
  });
  return true;
}

validateOntologyCatalog(catalog);
const byId = Object.freeze(Object.fromEntries(catalog.fields.map((field) => [field.fieldId, Object.freeze(field)])));

function getOntologyCatalog() { return catalog; }
function getFieldDefinition(fieldId) {
  const field = byId[fieldId];
  if (!field) fail("Unknown ontology field", { fieldId });
  return field;
}

module.exports = { VISUAL_ONTOLOGY_VERSION: catalog.version, getFieldDefinition, getOntologyCatalog, validateOntologyCatalog };
```

- [ ] **Step 5: Verify GREEN and commit**

Run: `npm run verify:visual-ontology-catalog`

Expected: PASS with `{ "ok": true, "domains": 15, "fields": 120 }`.

```powershell
git add package.json server/fixtures/visual-ontology-v0.1.json server/visualOntology/ontologyCatalog.js server/scripts/verifyVisualOntologyCatalog.js
git commit -m "feat: add versioned visual ontology catalog"
```

---

### Task 2: Dynamic applicability and annotation record validation

**Files:**
- Create: `server/visualOntology/annotationSchema.js`
- Create: `server/scripts/verifyVisualAnnotationSchema.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `getOntologyCatalog()` from Task 1.
- Produces: `selectApplicableFields(context): FieldDefinition[]`
- Produces: `validateAnnotationRecord(record, context): NormalizedAnnotationRecord`
- `context`: `{ category, slotId, hasCopy, hasPerson, hasProps, isSuite, isComparison, isSkuSeries }`.
- Annotation values: `{ fieldId, state, value, confidence, evidenceRegions, note }`.

- [ ] **Step 1: Write the failing annotation verifier**

```js
const { selectApplicableFields, validateAnnotationRecord } = require("../visualOntology/annotationSchema");

function expect(condition, message) { if (!condition) throw new Error(message); }

const heroContext = { category: "cosmetics", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
const fields = selectApplicableFields(heroContext);
expect(fields.length >= 35 && fields.length <= 70, "A simple hero must activate 35–70 fields");
expect(!fields.some((field) => field.activationTags.includes("has_person")), "Person-only fields must stay inactive");

const normalized = validateAnnotationRecord({
  sampleId: "sample_001",
  ontologyVersion: "visual-ontology-v0.1",
  values: fields.map((field) => ({ fieldId: field.fieldId, state: "not_observable", value: null, confidence: 0, evidenceRegions: [], note: "" }))
}, heroContext);
expect(normalized.values.length === fields.length, "Record must contain exactly the applicable fields");
console.log(JSON.stringify({ ok: true, activeFields: fields.length }, null, 2));
```

- [ ] **Step 2: Add `verify:visual-annotation-schema` and verify RED**

Run: `npm run verify:visual-annotation-schema`

Expected: FAIL because `annotationSchema.js` does not exist.

- [ ] **Step 3: Implement field selection**

```js
const { getOntologyCatalog } = require("./ontologyCatalog");
const { createHttpError } = require("../utils/errors");

const STATES = new Set(["observed", "not_applicable", "not_observable", "unknown"]);

function matchesList(values, candidate) {
  return values.includes("*") || values.includes(candidate);
}

function activeTags(context) {
  return new Set(Object.entries(context).filter(([, value]) => value === true).map(([key]) => key));
}

function selectApplicableFields(context) {
  const tags = activeTags(context);
  return getOntologyCatalog().fields.filter((field) => (
    matchesList(field.applicableCategories, context.category)
    && matchesList(field.applicableSlots, context.slotId)
    && field.activationTags.every((tag) => tags.has(tag))
    && !field.notApplicableTags.some((tag) => tags.has(tag))
  ));
}
```

- [ ] **Step 4: Implement annotation normalization and strict evidence rules**

```js
function validateAnnotationRecord(record, context) {
  const applicable = selectApplicableFields(context);
  const expected = new Set(applicable.map((field) => field.fieldId));
  const values = Array.isArray(record.values) ? record.values : [];
  const actual = new Set(values.map((entry) => entry.fieldId));
  if (expected.size !== actual.size || [...expected].some((fieldId) => !actual.has(fieldId))) {
    throw createHttpError(400, "VISUAL_ANNOTATION_FIELD_SET_INVALID", "Annotation fields do not match applicability", { expected: [...expected], actual: [...actual] });
  }
  const normalized = values.map((entry) => {
    if (!STATES.has(entry.state)) throw createHttpError(400, "VISUAL_ANNOTATION_STATE_INVALID", "Unknown annotation state", { fieldId: entry.fieldId });
    if (entry.state === "observed" && entry.value == null) throw createHttpError(400, "VISUAL_ANNOTATION_VALUE_REQUIRED", "Observed fields require a value", { fieldId: entry.fieldId });
    if (entry.state !== "observed" && entry.value != null) throw createHttpError(400, "VISUAL_ANNOTATION_VALUE_FORBIDDEN", "Missing-value states cannot carry a value", { fieldId: entry.fieldId });
    const confidence = Number(entry.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw createHttpError(400, "VISUAL_ANNOTATION_CONFIDENCE_INVALID", "Confidence must be 0–1", { fieldId: entry.fieldId });
    return { fieldId: entry.fieldId, state: entry.state, value: entry.value, confidence, evidenceRegions: entry.evidenceRegions || [], note: String(entry.note || "") };
  });
  return { sampleId: String(record.sampleId), ontologyVersion: String(record.ontologyVersion), values: normalized };
}

module.exports = { selectApplicableFields, validateAnnotationRecord };
```

- [ ] **Step 5: Verify invalid-state and missing-field rejection**

Extend the verifier with explicit `try/catch` checks for an unknown state and an omitted applicable field. Both must throw their named error codes.

Run: `npm run verify:visual-annotation-schema`

Expected: PASS and print an active field count between 35 and 70.

- [ ] **Step 6: Commit**

```powershell
git add package.json server/visualOntology/annotationSchema.js server/scripts/verifyVisualAnnotationSchema.js
git commit -m "feat: validate visual annotation applicability"
```

---

### Task 3: Evidence-backed product strategy and FABE registry

**Files:**
- Create: `server/visualOntology/fabeRegistry.js`
- Create: `server/scripts/verifyVisualFabeRegistry.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `validateProductStrategy(strategy): ProductStrategy`
- Produces: `createFabeRegistry(entries): FabeEntry[]`
- Produces: `approveFabeEntries(registry, review): FabeEntry[]`
- Produces: `selectApprovedFabe(registry): FabeEntry[]`

- [ ] **Step 1: Write a failing verifier for evidence and selling-point limits**

```js
const { createFabeRegistry, approveFabeEntries, selectApprovedFabe } = require("../visualOntology/fabeRegistry");

function expect(condition, message) { if (!condition) throw new Error(message); }

const pending = createFabeRegistry([
  { claimId: "fabe_001", feature: "45-degree silicone tip", advantage: "fits the lip edge", benefit: "easier controlled application", evidence: [{ type: "product_fact", ref: "fact_tip_shape" }], claimType: "unique", priority: "primary" },
  { claimId: "fabe_002", feature: "portable tube", advantage: "small package", benefit: "easy to carry", evidence: [{ type: "product_image", ref: "sample_001" }], claimType: "common", priority: "secondary" }
]);
expect(selectApprovedFabe(pending).length === 0, "Pending FABE entries must not compile");
const approved = approveFabeEntries(pending, { approvedClaimIds: ["fabe_001", "fabe_002"] });
expect(selectApprovedFabe(approved).length === 2, "Reviewed FABE entries must compile");
console.log(JSON.stringify({ ok: true, approved: 2 }, null, 2));
```

- [ ] **Step 2: Register the verifier and verify RED**

Run: `npm run verify:visual-fabe-registry`

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement exact FABE validation**

```js
const { createHttpError } = require("../utils/errors");

const CLAIM_TYPES = new Set(["unique", "common", "assurance"]);
const PRIORITIES = new Set(["primary", "secondary"]);

function clean(value) { return typeof value === "string" ? value.trim() : ""; }

function createFabeRegistry(entries = []) {
  if (entries.length > 4) throw createHttpError(400, "FABE_LIMIT_EXCEEDED", "A pilot suite supports at most four active selling points");
  if (entries.filter((entry) => entry.priority === "primary").length > 2) throw createHttpError(400, "FABE_PRIMARY_LIMIT_EXCEEDED", "A pilot suite supports at most two primary selling points");
  return entries.map((entry) => {
    if (!clean(entry.claimId) || !clean(entry.feature) || !clean(entry.advantage) || !clean(entry.benefit)) throw createHttpError(400, "FABE_REQUIRED_FIELD_MISSING", "FABE requires F, A, and B", { claimId: entry.claimId });
    if (!CLAIM_TYPES.has(entry.claimType) || !PRIORITIES.has(entry.priority)) throw createHttpError(400, "FABE_ENUM_INVALID", "FABE type or priority is invalid", { claimId: entry.claimId });
    if (!Array.isArray(entry.evidence) || !entry.evidence.length || entry.evidence.some((item) => !clean(item.type) || !clean(item.ref))) throw createHttpError(400, "FABE_EVIDENCE_REQUIRED", "FABE requires traceable evidence", { claimId: entry.claimId });
    return { ...entry, status: "pending", source: "user_submitted" };
  });
}

function approveFabeEntries(registry, review = {}) {
  const approved = new Set(review.approvedClaimIds || []);
  return registry.map((entry) => approved.has(entry.claimId) ? { ...entry, status: "approved", source: "user_verified" } : entry);
}

function selectApprovedFabe(registry = []) { return registry.filter((entry) => entry.status === "approved"); }

module.exports = { approveFabeEntries, createFabeRegistry, selectApprovedFabe };
```

- [ ] **Step 4: Add product-strategy validation**

Validate exact keys for `productFacts`, `audiences`, `useScenes`, `advantages`, `disadvantages`, and `fabe`. Reject any competitor-derived entry whose `sourceRole` is `style_reference` or `competitor_reference` when the target role is `product_identity`.

```js
function validateProductStrategy(strategy = {}) {
  const required = ["productFacts", "audiences", "useScenes", "advantages", "disadvantages", "fabe"];
  const keys = Object.keys(strategy);
  const missing = required.filter((key) => !(key in strategy));
  const unknown = keys.filter((key) => !required.includes(key));
  if (missing.length || unknown.length) throw createHttpError(400, "PRODUCT_STRATEGY_SCHEMA_INVALID", "Product strategy has invalid keys", { missing, unknown });
  const polluted = strategy.productFacts.filter((fact) => (
    fact.targetRole === "product_identity"
    && ["style_reference", "competitor_reference"].includes(fact.sourceRole)
  ));
  if (polluted.length) throw createHttpError(400, "PRODUCT_STRATEGY_REFERENCE_POLLUTION", "Reference facts cannot define product identity", { factIds: polluted.map((fact) => fact.factId) });
  return { ...strategy, fabe: createFabeRegistry(strategy.fabe) };
}
```

Export it with the other registry functions.

Run: `npm run verify:visual-fabe-registry`

Expected: PASS; additional negative fixtures must reject missing evidence, 5 selling points, 3 primary selling points, and competitor-origin product facts.

- [ ] **Step 5: Commit**

```powershell
git add package.json server/visualOntology/fabeRegistry.js server/scripts/verifyVisualFabeRegistry.js
git commit -m "feat: add evidence-backed FABE registry"
```

---

### Task 4: Governed sample manifest and leak-free splits

**Files:**
- Create: `server/visualOntology/sampleManifest.js`
- Create: `server/fixtures/visual-ontology-pilot-fixtures.json`
- Create: `server/scripts/verifyVisualSampleManifest.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `validateSampleManifest(manifest): NormalizedManifest`
- Produces: `partitionByListing(manifest, assignments): DatasetPartitions`
- Produces: `summarizeManifest(manifest): ManifestSummary`

- [ ] **Step 1: Write a failing manifest verifier**

```js
const fixtures = require("../fixtures/visual-ontology-pilot-fixtures.json");
const { partitionByListing, validateSampleManifest } = require("../visualOntology/sampleManifest");

function expect(condition, message) { if (!condition) throw new Error(message); }

const manifest = validateSampleManifest(fixtures.manifest);
const partitions = partitionByListing(manifest, fixtures.splitAssignments);
const listingSplits = new Map();
for (const [split, samples] of Object.entries(partitions)) {
  for (const sample of samples) {
    const previous = listingSplits.get(sample.listingId);
    expect(!previous || previous === split, "A listing cannot leak across splits");
    listingSplits.set(sample.listingId, split);
  }
}
console.log(JSON.stringify({ ok: true, samples: manifest.samples.length }, null, 2));
```

- [ ] **Step 2: Add a minimum synthetic fixture set**

Create six non-sensitive records: two cosmetics images in one suite, one home image, one electronics image, one apparel model image, and one generated candidate. Use fake local asset refs, valid 64-character SHA-256 strings, unique perceptual hashes, and the exact evidence levels from Global Constraints.

- [ ] **Step 3: Register the command and verify RED**

Run: `npm run verify:visual-sample-manifest`

Expected: FAIL because `sampleManifest.js` does not exist.

- [ ] **Step 4: Implement strict manifest validation**

```js
const { createHttpError } = require("../utils/errors");

const EVIDENCE_LEVELS = new Set(["verified_performance", "platform_signal", "curated_reference", "ordinary_competitor", "own_product", "generated_candidate"]);
const SPLITS = new Set(["discovery", "validation", "golden"]);

function validateSampleManifest(manifest) {
  const samples = Array.isArray(manifest.samples) ? manifest.samples : [];
  const ids = new Set();
  for (const sample of samples) {
    if (ids.has(sample.sampleId)) throw createHttpError(400, "SAMPLE_ID_DUPLICATE", "Sample ids must be unique", { sampleId: sample.sampleId });
    ids.add(sample.sampleId);
    if (!EVIDENCE_LEVELS.has(sample.evidenceLevel)) throw createHttpError(400, "SAMPLE_EVIDENCE_INVALID", "Evidence level is invalid", { sampleId: sample.sampleId });
    if (!sample.listingId || !sample.normalizedCategory || !sample.sourceType) throw createHttpError(400, "SAMPLE_METADATA_REQUIRED", "Listing, category, and source are required", { sampleId: sample.sampleId });
    if (!/^[a-f0-9]{64}$/.test(sample.sha256)) throw createHttpError(400, "SAMPLE_HASH_INVALID", "SHA-256 is invalid", { sampleId: sample.sampleId });
  }
  return { ...manifest, samples };
}

function partitionByListing(manifest, assignments) {
  const result = { discovery: [], validation: [], golden: [] };
  for (const sample of manifest.samples) {
    const split = assignments[sample.listingId];
    if (!SPLITS.has(split)) throw createHttpError(400, "SAMPLE_SPLIT_REQUIRED", "Every listing requires one split", { listingId: sample.listingId });
    result[split].push(sample);
  }
  return result;
}

module.exports = { partitionByListing, validateSampleManifest };
```

- [ ] **Step 5: Add summary and near-duplicate guards**

`summarizeManifest` must return category counts, slot counts, single/suite counts, evidence-level counts, and near-duplicate groups. Reject a manifest if identical SHA-256 values point to different canonical sample ids without `duplicateOf`.

Run: `npm run verify:visual-sample-manifest`

Expected: PASS; negative fixtures reject duplicate ids, invalid evidence, invalid hash, missing split, and listing leakage.

- [ ] **Step 6: Commit**

```powershell
git add package.json server/fixtures/visual-ontology-pilot-fixtures.json server/visualOntology/sampleManifest.js server/scripts/verifyVisualSampleManifest.js
git commit -m "feat: govern visual pilot samples"
```

---

### Task 5: Annotation protocol and inter-annotator agreement

**Files:**
- Create: `server/visualOntology/annotationAgreement.js`
- Create: `server/scripts/verifyVisualAnnotationAgreement.js`
- Create: `docs/quality/visual-ontology-annotation-protocol.md`
- Modify: `package.json`

**Interfaces:**
- Produces: `compareAnnotationPair(left, right, catalog): AgreementReport`
- Produces: `summarizeAgreement(reports): AgreementSummary`
- Agreement summary includes `categoricalAgreement`, `numericToleranceAgreement`, `stateAgreement`, `fieldDisagreements`, and `adjudicationQueue`.

- [ ] **Step 1: Write a failing deterministic agreement verifier**

```js
const { compareAnnotationPair, summarizeAgreement } = require("../visualOntology/annotationAgreement");

function expect(condition, message) { if (!condition) throw new Error(message); }

const left = { sampleId: "sample_001", values: [
  { fieldId: "D03.F019", state: "observed", value: 0.68 },
  { fieldId: "D08.F058", state: "observed", value: "studio_solid" }
] };
const right = { sampleId: "sample_001", values: [
  { fieldId: "D03.F019", state: "observed", value: 0.71 },
  { fieldId: "D08.F058", state: "observed", value: "studio_solid" }
] };
const summary = summarizeAgreement([compareAnnotationPair(left, right)]);
expect(summary.categoricalAgreement === 1, "Matching enums must agree");
expect(summary.numericToleranceAgreement === 1, "Product area ratios within 0.05 must agree");
console.log(JSON.stringify({ ok: true, summary }, null, 2));
```

- [ ] **Step 2: Register the command and verify RED**

Run: `npm run verify:visual-annotation-agreement`

Expected: FAIL because the agreement module does not exist.

- [ ] **Step 3: Implement agreement without hiding missing-state disagreement**

```js
function compareAnnotationPair(left, right) {
  if (left.sampleId !== right.sampleId) throw new Error("Annotation pair must reference one sample");
  const rightById = new Map(right.values.map((entry) => [entry.fieldId, entry]));
  const comparisons = left.values.map((entry) => {
    const other = rightById.get(entry.fieldId);
    const stateMatch = Boolean(other) && entry.state === other.state;
    const numeric = typeof entry.value === "number" && typeof other?.value === "number";
    const valueMatch = numeric ? Math.abs(entry.value - other.value) <= 0.05 : entry.value === other?.value;
    return { fieldId: entry.fieldId, stateMatch, valueMatch, numeric };
  });
  return { sampleId: left.sampleId, comparisons };
}
```

- [ ] **Step 4: Write the full human protocol**

The protocol must specify: open description first; structured annotation second; independent annotators cannot inspect each other; `not_applicable` versus `not_observable`; evidence-region coordinates normalized to 0–1; confidence anchors at 0, 0.5, 0.8, and 1; adjudication by field definition rather than majority taste; target 80% agreement for core categorical fields; 0.05 tolerance for ratios; all fidelity disagreements require adjudication.

- [ ] **Step 5: Verify GREEN and commit**

Run: `npm run verify:visual-annotation-agreement`

Expected: PASS with both agreement metrics equal to 1 for the deterministic fixture and explicit disagreement output for a changed enum fixture.

```powershell
git add package.json docs/quality/visual-ontology-annotation-protocol.md server/visualOntology/annotationAgreement.js server/scripts/verifyVisualAnnotationAgreement.js
git commit -m "feat: measure visual annotation agreement"
```

---

### Task 6: Evidence-backed category × slot pattern cards

**Files:**
- Create: `server/fixtures/visual-patterns-cosmetics-v0.1.json`
- Create: `server/visualOntology/patternCatalog.js`
- Create: `server/scripts/verifyVisualPatternCatalog.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `VISUAL_PATTERN_VERSION: "visual-patterns-cosmetics-v0.1"`
- Produces: `getPattern(patternId): PatternCard`
- Produces: `listPatterns({ category, slotId }): PatternCard[]`
- Produces: `validatePatternCard(pattern, ontology, manifest): true`

- [ ] **Step 1: Write a failing pattern verifier**

```js
const { listPatterns } = require("../visualOntology/patternCatalog");

function expect(condition, message) { if (!condition) throw new Error(message); }

const patterns = listPatterns({ category: "cosmetics", slotId: "hero" });
expect(patterns.length >= 1, "Cosmetics hero requires at least one seed pattern");
expect(patterns.every((pattern) => pattern.sampleRefs.length >= 1), "Patterns require sample evidence");
expect(patterns.every((pattern) => pattern.stablePatterns.every((rule) => rule.fieldId && rule.operator)), "Stable rules require ontology mappings");
console.log(JSON.stringify({ ok: true, patterns: patterns.length }, null, 2));
```

- [ ] **Step 2: Register the command and verify RED**

Run: `npm run verify:visual-pattern-catalog`

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Create 8 initial cosmetics pattern cards**

Use these exact ids and scopes: `cosmetics.hero.product_effect.v0`, `cosmetics.product_detail.lip_texture.v0`, `cosmetics.sku_series.swatch_grid.v0`, `cosmetics.comparison.foundation_before_after.v0`, `cosmetics.product_detail.highlighter_shimmer.v0`, `cosmetics.ingredients.ingredient_evidence.v0`, `cosmetics.usage_advice.steps.v0`, `cosmetics.sku_series.product_lineup.v0`.

Every card contains:

```json
{
  "patternId": "cosmetics.hero.product_effect.v0",
  "categoryScope": ["cosmetics"],
  "slotScope": ["hero"],
  "sampleRefs": ["reference_ppt_slide_12"],
  "stablePatterns": [
    { "fieldId": "D02.F010", "operator": "equals", "value": "hero" },
    { "fieldId": "D04.F027", "operator": "range", "value": [1, 2] }
  ],
  "variationAxes": ["D07.F051", "D08.F059"],
  "forbiddenElements": ["competitor_identity", "unverified_claim", "incorrect_sku"],
  "evidenceStrength": "curated_reference",
  "knownBiases": ["cosmetics-heavy", "no-controlled-conversion-data"],
  "version": "visual-patterns-cosmetics-v0.1"
}
```

The sample refs point to provenance records, not copied competitor assets.

- [ ] **Step 4: Implement validation and selection**

Reject unknown ontology fields, empty evidence, unsupported operators, missing biases, and `verified_performance` without an attached business-evidence ref. Selection must match category and slot exactly or via `*`.

```js
const source = require("../fixtures/visual-patterns-cosmetics-v0.1.json");
const { getOntologyCatalog } = require("./ontologyCatalog");
const { createHttpError } = require("../utils/errors");

const OPERATORS = new Set(["equals", "range", "includes", "excludes"]);

function validatePatternCard(pattern) {
  const fieldIds = new Set(getOntologyCatalog().fields.map((field) => field.fieldId));
  if (!pattern.patternId || !pattern.sampleRefs.length || !pattern.knownBiases.length) throw createHttpError(500, "VISUAL_PATTERN_SCHEMA_INVALID", "Pattern provenance and bias are required", { patternId: pattern.patternId });
  for (const rule of pattern.stablePatterns) {
    if (!fieldIds.has(rule.fieldId) || !OPERATORS.has(rule.operator)) throw createHttpError(500, "VISUAL_PATTERN_RULE_INVALID", "Pattern rule is invalid", { patternId: pattern.patternId, rule });
  }
  if (pattern.evidenceStrength === "verified_performance" && !pattern.businessEvidenceRef) throw createHttpError(500, "VISUAL_PATTERN_BUSINESS_EVIDENCE_REQUIRED", "Verified performance requires business evidence", { patternId: pattern.patternId });
  return true;
}

source.patterns.forEach(validatePatternCard);
function listPatterns({ category, slotId }) {
  return source.patterns.filter((pattern) => (pattern.categoryScope.includes("*") || pattern.categoryScope.includes(category)) && (pattern.slotScope.includes("*") || pattern.slotScope.includes(slotId)));
}
function getPattern(patternId) {
  const pattern = source.patterns.find((item) => item.patternId === patternId);
  if (!pattern) throw createHttpError(400, "VISUAL_PATTERN_NOT_FOUND", "Pattern does not exist", { patternId });
  return pattern;
}

module.exports = { VISUAL_PATTERN_VERSION: source.version, getPattern, listPatterns, validatePatternCard };
```

Run: `npm run verify:visual-pattern-catalog`

Expected: PASS with 8 total seed cards and at least one cosmetics hero card.

- [ ] **Step 5: Commit**

```powershell
git add package.json server/fixtures/visual-patterns-cosmetics-v0.1.json server/visualOntology/patternCatalog.js server/scripts/verifyVisualPatternCatalog.js
git commit -m "feat: add evidence-backed visual pattern cards"
```

---

### Task 7: Priority-aware visual constraint compiler

**Files:**
- Create: `server/visualOntology/constraintCompiler.js`
- Create: `server/scripts/verifyVisualConstraintCompiler.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: product fact registry, approved FABE, validated observations, one pattern card, and `getSlotSkill(slotId)`.
- Produces: `compileVisualConstraintPack(input): VisualConstraintPack`
- Produces: `validateVisualConstraintPack(pack): true`
- Pack keys: `identityLocks`, `requiredVisuals`, `compositionTargets`, `styleDirections`, `copyRules`, `negativeConstraints`, `evaluationRules`, `manualReviewTriggers`, `provenance`.

- [ ] **Step 1: Write the failing compiler verifier**

```js
const { compileVisualConstraintPack } = require("../visualOntology/constraintCompiler");
const { getSlotSkill } = require("../services/temuSlotSkills");

function expect(condition, message) { if (!condition) throw new Error(message); }

const pack = compileVisualConstraintPack({
  productFacts: [{ factId: "brand_name", type: "brand", value: "NOVA", lockLevel: "exact", source: "manual_verified" }],
  approvedFabe: [{ claimId: "fabe_001", benefit: "easier controlled application", status: "approved", evidence: [{ type: "product_fact", ref: "fact_tip_shape" }] }],
  observations: [{ fieldId: "D03.F019", state: "observed", value: 0.68, confidence: 0.9 }],
  pattern: { patternId: "cosmetics.hero.product_effect.v0", stablePatterns: [], forbiddenElements: ["competitor_identity"], evidenceStrength: "curated_reference" },
  slotSkill: getSlotSkill("hero")
});
const total = Object.values(pack).filter(Array.isArray).reduce((sum, items) => sum + items.length, 0);
expect(total >= 15 && total <= 30, "Constraint pack must contain 15–30 active rules");
expect(pack.identityLocks.some((item) => item.sourceRef === "brand_name"), "Verified brand must be locked");
expect(pack.negativeConstraints.some((item) => item.code === "competitor_identity"), "Pattern negatives must compile");
console.log(JSON.stringify({ ok: true, total }, null, 2));
```

- [ ] **Step 2: Register the command and verify RED**

Run: `npm run verify:visual-constraint-compiler`

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement normalized rule creation and priority order**

```js
const { createHttpError } = require("../utils/errors");
const { COMMON_PRODUCT_IDENTITY_LOCKS } = require("../services/productRetouchPolicy");

const PRIORITY = Object.freeze({ product_fact: 600, platform: 500, slot: 400, commercial: 300, pattern: 200, style: 100 });

function rule({ code, text, strength, priority, sourceRef, fieldId = null }) {
  return { code, text, strength, priority, sourceRef, fieldId };
}

function dedupeAndSort(items) {
  return [...new Map(items.sort((a, b) => b.priority - a.priority).map((item) => [item.code, item])).values()];
}

function rejectReferenceIdentity(input) {
  const polluted = input.productFacts.filter((fact) => ["style_reference", "competitor_reference"].includes(fact.sourceRole));
  if (polluted.length) throw createHttpError(400, "VISUAL_CONSTRAINT_REFERENCE_POLLUTION", "Reference identity cannot become a product fact", { factIds: polluted.map((fact) => fact.factId) });
}
```

- [ ] **Step 4: Compile all eight sections and enforce the bound**

Always include shared identity locks and slot negatives first. Compile only approved FABE. Convert high-confidence observations (`confidence >= 0.8`) to `target`; keep lower-confidence inference out of hard/target sections and add a manual-review trigger when it affects identity or copy. After dedupe, select in priority order while preserving at least one rule from identity, slot, composition, negative, and evaluation sections. Reject a pack below 15 or above 30 rather than silently padding it with invented rules.

```js
function compileVisualConstraintPack(input) {
  rejectReferenceIdentity(input);
  const sharedIdentityLocks = COMMON_PRODUCT_IDENTITY_LOCKS.map((code) => rule({ code: `identity-policy:${code}`, text: `保持商品身份：${code}`, strength: "hard", priority: PRIORITY.product_fact, sourceRef: "productRetouchPolicy" }));
  const identityLocks = [...sharedIdentityLocks, ...input.productFacts.filter((fact) => fact.lockLevel === "exact").map((fact) => rule({ code: `identity:${fact.factId}`, text: `保持商品事实：${fact.value}`, strength: "hard", priority: PRIORITY.product_fact, sourceRef: fact.factId }))];
  const requiredVisuals = input.approvedFabe.filter((entry) => entry.status === "approved").map((entry) => rule({ code: `fabe:${entry.claimId}`, text: `表达已批准利益：${entry.benefit}`, strength: "target", priority: PRIORITY.commercial, sourceRef: entry.claimId }));
  const compositionTargets = input.observations.filter((entry) => entry.state === "observed" && entry.confidence >= 0.8).map((entry) => rule({ code: `observation:${entry.fieldId}`, text: `匹配观察字段 ${entry.fieldId}：${JSON.stringify(entry.value)}`, strength: "target", priority: PRIORITY.pattern, sourceRef: entry.fieldId, fieldId: entry.fieldId }));
  const styleDirections = [];
  const copyRules = input.approvedFabe.map((entry) => rule({ code: `copy:${entry.claimId}`, text: "只使用已批准 FABE 和文案", strength: "hard", priority: PRIORITY.commercial, sourceRef: entry.claimId }));
  const negativeConstraints = [...input.slotSkill.negativeElements, ...input.pattern.forbiddenElements].map((code) => rule({ code, text: `禁止 ${code}`, strength: "negative", priority: PRIORITY.platform, sourceRef: input.pattern.patternId }));
  const evaluationRules = [rule({ code: "review:slot_task", text: `验收图位任务 ${input.slotSkill.slotId}`, strength: "target", priority: PRIORITY.slot, sourceRef: input.slotSkill.slotId })];
  const manualReviewTriggers = input.observations.filter((entry) => entry.confidence < 0.8).map((entry) => rule({ code: `manual:${entry.fieldId}`, text: `人工复核低置信度字段 ${entry.fieldId}`, strength: "soft", priority: PRIORITY.style, sourceRef: entry.fieldId, fieldId: entry.fieldId }));
  const pack = { identityLocks: dedupeAndSort(identityLocks), requiredVisuals: dedupeAndSort(requiredVisuals), compositionTargets: dedupeAndSort(compositionTargets), styleDirections, copyRules: dedupeAndSort(copyRules), negativeConstraints: dedupeAndSort(negativeConstraints), evaluationRules, manualReviewTriggers, provenance: { patternId: input.pattern.patternId } };
  validateVisualConstraintPack(pack);
  return pack;
}
```

`validateVisualConstraintPack` counts all array sections, requires 15–30 rules, rejects duplicate codes with different text, and rejects contradictory `equals` or non-overlapping `range` rules for the same field at the same priority.

- [ ] **Step 5: Add conflict fixtures**

Verify that a silver own-product color beats a gold pattern target, an unapproved FABE never compiles, a competitor ingredient throws `VISUAL_CONSTRAINT_REFERENCE_POLLUTION`, and two same-priority contradictory targets throw `VISUAL_CONSTRAINT_CONFLICT`.

Run: `npm run verify:visual-constraint-compiler`

Expected: PASS with a 15–30 rule pack and all negative fixtures rejected by exact codes.

- [ ] **Step 6: Commit**

```powershell
git add package.json server/visualOntology/constraintCompiler.js server/scripts/verifyVisualConstraintCompiler.js
git commit -m "feat: compile bounded visual constraints"
```

---

### Task 8: Optional integration with the existing prompt compiler

**Files:**
- Create: `server/visualOntology/promptConstraintAdapter.js`
- Create: `server/scripts/verifyPromptVisualConstraints.js`
- Modify: `server/services/promptCompiler.js`
- Modify: `server/services/promptExecutionPackage.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `constraints.visualConstraintPack` in the existing `compilePromptItem(input)` call.
- Produces: `renderVisualConstraintSections(pack): { visualRequirements: string, visualEvidence: string, visualReview: string }`.
- Existing callers that omit the pack must remain byte-for-byte compatible except for the explicit compiler version bump.

- [ ] **Step 1: Write a failing backward-compatibility and optimized-prompt verifier**

```js
const { compilePromptItem } = require("../services/promptCompiler");

function expect(condition, message) { if (!condition) throw new Error(message); }

const baseline = compilePromptItem(require("./fixtures/promptVisualConstraintInput").baseline);
const optimized = compilePromptItem(require("./fixtures/promptVisualConstraintInput").optimized);
expect(!baseline.renderedPromptText.includes("结构化视觉要求"), "Baseline must remain unchanged when no pack is supplied");
expect(optimized.renderedPromptText.includes("结构化视觉要求"), "Optimized prompt must include validated visual targets");
expect(optimized.renderedPromptText.includes("商品身份与事实优先"), "Priority policy must be explicit");
expect(optimized.inputFingerprint !== baseline.inputFingerprint, "Constraint pack must affect the fingerprint");
console.log(JSON.stringify({ ok: true }, null, 2));
```

Store the complete synthetic input object in `server/scripts/fixtures/promptVisualConstraintInput.js`; use the same facts, assets, skill, Creative IR, and approved copy in both variants. The only difference is `constraints.visualConstraintPack`.

- [ ] **Step 2: Register the command and verify RED**

Run: `npm run verify:prompt-visual-constraints`

Expected: FAIL because the optimized prompt lacks the new section.

- [ ] **Step 3: Implement the adapter**

```js
const { validateVisualConstraintPack } = require("./constraintCompiler");

function renderLines(items) {
  return items.map((item) => `- ${item.text} [${item.sourceRef}]`).join("\n");
}

function renderVisualConstraintSections(pack) {
  if (!pack) return null;
  validateVisualConstraintPack(pack);
  return {
    visualRequirements: ["商品身份与事实优先。", renderLines([...pack.identityLocks, ...pack.requiredVisuals, ...pack.compositionTargets, ...pack.styleDirections])].filter(Boolean).join("\n"),
    visualEvidence: renderLines([...pack.copyRules, ...pack.negativeConstraints]),
    visualReview: renderLines([...pack.evaluationRules, ...pack.manualReviewTriggers])
  };
}

module.exports = { renderVisualConstraintSections };
```

- [ ] **Step 4: Insert sections without weakening existing locks**

In `compilePromptItem`, call the adapter after existing facts and identity locks are built. Insert `visualRequirements` after `productIdentity`, `visualEvidence` before `negatives`, and `visualReview` before suite consistency. Do not delete or rewrite any existing section.

- [ ] **Step 5: Bump compiler version**

Change in `server/services/promptExecutionPackage.js`:

```js
const PROMPT_COMPILER_VERSION = "prompt-compiler-v3";
```

- [ ] **Step 6: Run focused and existing compiler verification**

Run:

```powershell
npm run verify:prompt-visual-constraints
npm run verify:prompt-compiler
npm run verify:prompt-golden-set
```

Expected: all three PASS. The existing golden set keeps 100% fact coverage, 0 unauthorized claims, and deterministic recompilation.

- [ ] **Step 7: Commit**

```powershell
git add package.json server/visualOntology/promptConstraintAdapter.js server/scripts/verifyPromptVisualConstraints.js server/scripts/fixtures/promptVisualConstraintInput.js server/services/promptCompiler.js server/services/promptExecutionPackage.js
git commit -m "feat: compile optional visual constraint packs"
```

---

### Task 9: Hard-gated pilot evaluator

**Files:**
- Create: `server/visualOntology/pilotEvaluator.js`
- Create: `server/scripts/verifyVisualPilotEvaluator.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `evaluateCandidate(input): EvaluationVector`
- Produces: `summarizeCandidateEvaluations(vectors): CandidateSummary`
- `EvaluationVector`: `{ fidelityGate, taskCompletion, visualQuality, commercialReadiness, referencePatternMatch, suiteConsistency, criticalErrors, evidence }`.

- [ ] **Step 1: Write a failing hard-gate verifier**

```js
const { evaluateCandidate } = require("../visualOntology/pilotEvaluator");

function expect(condition, message) { if (!condition) throw new Error(message); }

const failed = evaluateCandidate({
  fidelityFindings: [{ code: "incorrect_packaging_text", severity: "critical", evidence: "region_1" }],
  scores: { taskCompletion: 5, visualQuality: 5, commercialReadiness: 5, referencePatternMatch: 5, suiteConsistency: null }
});
expect(failed.fidelityGate === "failed", "Critical fidelity errors must fail the gate");
expect(failed.criticalErrors.length === 1, "Critical evidence must be retained");
expect(failed.suiteConsistency === "not_applicable", "Single images use explicit N/A");
console.log(JSON.stringify({ ok: true }, null, 2));
```

- [ ] **Step 2: Register the command and verify RED**

Run: `npm run verify:visual-pilot-evaluator`

Expected: FAIL because the evaluator does not exist.

- [ ] **Step 3: Implement hard gates before score normalization**

```js
function score(value, field) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 5) throw new Error(`${field} must be 0–5`);
  return number;
}

function evaluateCandidate(input) {
  const criticalErrors = (input.fidelityFindings || []).filter((finding) => finding.severity === "critical");
  const manual = (input.fidelityFindings || []).some((finding) => finding.severity === "manual_review");
  return {
    fidelityGate: criticalErrors.length ? "failed" : manual ? "manual_review" : "passed",
    taskCompletion: score(input.scores.taskCompletion, "taskCompletion"),
    visualQuality: score(input.scores.visualQuality, "visualQuality"),
    commercialReadiness: score(input.scores.commercialReadiness, "commercialReadiness"),
    referencePatternMatch: score(input.scores.referencePatternMatch, "referencePatternMatch"),
    suiteConsistency: input.scores.suiteConsistency == null ? "not_applicable" : score(input.scores.suiteConsistency, "suiteConsistency"),
    criticalErrors,
    evidence: input.evidence || []
  };
}

module.exports = { evaluateCandidate };
```

- [ ] **Step 4: Verify no aggregate score exists**

The verifier must assert that `overallScore`, `weightedScore`, and `totalScore` are absent. Add fixtures for `passed`, `manual_review`, and `failed`.

Run: `npm run verify:visual-pilot-evaluator`

Expected: PASS with a critical finding overriding perfect component scores.

- [ ] **Step 5: Commit**

```powershell
git add package.json server/visualOntology/pilotEvaluator.js server/scripts/verifyVisualPilotEvaluator.js
git commit -m "feat: add hard-gated visual pilot evaluation"
```

---

### Task 10: Blinded A/B experiment matrix and outcome calculation

**Files:**
- Create: `server/visualOntology/pilotExperiment.js`
- Create: `server/scripts/verifyVisualPilotExperiment.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `buildExperimentMatrix(tasks, options): ExperimentMatrix`
- Produces: `blindExperimentMatrix(matrix, secret): BlindedMatrix`
- Produces: `calculateExperimentOutcome(matrix, ratings): ExperimentOutcome`
- Outcome includes `optimizedPreferenceRate`, `criticalErrorDelta`, `categoryTrends`, `taskCompletionDelta`, and `decision`.

- [ ] **Step 1: Write a failing experiment verifier**

```js
const { buildExperimentMatrix, calculateExperimentOutcome } = require("../visualOntology/pilotExperiment");

function expect(condition, message) { if (!condition) throw new Error(message); }

const tasks = Array.from({ length: 6 }, (_, index) => ({ taskId: `task_${index + 1}`, category: ["cosmetics", "home", "electronics"][index % 3], slotId: "hero" }));
const matrix = buildExperimentMatrix(tasks, { candidatesPerArm: 3 });
expect(matrix.cells.length === 36, "Six tasks × two arms × three candidates must produce 36 cells");
expect(matrix.cells.every((cell) => !cell.publicLabel.includes("baseline") && !cell.publicLabel.includes("optimized")), "Public labels must be blind");
const ratings = matrix.cells.map((cell, index) => ({ publicLabel: cell.publicLabel, preferred: index % 3 !== 0, criticalErrors: 0, taskCompletion: cell.arm === "optimized" ? 4 : 3 }));
const outcome = calculateExperimentOutcome(matrix, ratings);
expect(["expand", "revise", "stop"].includes(outcome.decision), "Outcome must end at a decision gate");
console.log(JSON.stringify({ ok: true, cells: 36, decision: outcome.decision }, null, 2));
```

- [ ] **Step 2: Register the command and verify RED**

Run: `npm run verify:visual-pilot-experiment`

Expected: FAIL because the experiment module does not exist.

- [ ] **Step 3: Implement a deterministic blind matrix**

Use SHA-256 of `secret + taskId + arm + candidateIndex` as the public label. Keep the arm mapping in a separate `privateMapping` object. Reject fewer than 6 or more than 12 tasks, fewer than 3 categories, or fewer than 3 candidates per arm.

```js
const crypto = require("node:crypto");

function buildExperimentMatrix(tasks, { candidatesPerArm = 3, secret = "offline-pilot" } = {}) {
  if (tasks.length < 6 || tasks.length > 12) throw new Error("Pilot requires 6–12 tasks");
  if (new Set(tasks.map((task) => task.category)).size < 3) throw new Error("Pilot requires at least three categories");
  if (candidatesPerArm < 3) throw new Error("Each arm requires at least three candidates");
  const cells = tasks.flatMap((task) => ["baseline", "optimized"].flatMap((arm) => Array.from({ length: candidatesPerArm }, (_, index) => ({
    taskId: task.taskId,
    category: task.category,
    slotId: task.slotId,
    arm,
    candidateIndex: index + 1,
    publicLabel: crypto.createHash("sha256").update(`${secret}:${task.taskId}:${arm}:${index + 1}`).digest("hex").slice(0, 16)
  }))));
  return { cells, privateMapping: Object.fromEntries(cells.map((cell) => [cell.publicLabel, cell.arm])) };
}
```

- [ ] **Step 4: Implement decision rules**

Return `expand` only when optimized preference rate is at least `0.65`, optimized critical errors are not higher than baseline, task completion is positive, and at least three categories have a positive direction. Return `stop` for fidelity/compliance regression. Return `revise` for all other outcomes.

```js
function decide({ optimizedPreferenceRate, criticalErrorDelta, taskCompletionDelta, positiveCategoryCount }) {
  if (criticalErrorDelta > 0) return "stop";
  if (optimizedPreferenceRate >= 0.65 && taskCompletionDelta > 0 && positiveCategoryCount >= 3) return "expand";
  return "revise";
}
```

- [ ] **Step 5: Verify GREEN and commit**

Run: `npm run verify:visual-pilot-experiment`

Expected: PASS with 36 cells. Add exact fixtures for all three decisions.

```powershell
git add package.json server/visualOntology/pilotExperiment.js server/scripts/verifyVisualPilotExperiment.js
git commit -m "feat: add blinded visual A/B experiment"
```

---

### Task 11: Offline pilot runner and human checkpoints

**Files:**
- Create: `server/scripts/runVisualOntologyPilot.js`
- Create: `docs/quality/visual-ontology-pilot-runbook.md`
- Modify: `package.json`

**Interfaces:**
- Command: `node server/scripts/runVisualOntologyPilot.js prepare --manifest <path> --out <dir>`
- Command: `node server/scripts/runVisualOntologyPilot.js agreement --left <path> --right <path> --approval <path> --out <path>`
- Command: `node server/scripts/runVisualOntologyPilot.js compile --task <path> --out <dir>`
- Command: `node server/scripts/runVisualOntologyPilot.js report --public-matrix <path> --private-matrix <path> --ratings <path> --evaluations <path> --out <path>`
- The runner performs no network request and no image generation.

- [ ] **Step 1: Add a failing CLI contract check to `verifyVisualPilotExperiment.js`**

```js
const { spawnSync } = require("node:child_process");
const result = spawnSync(process.execPath, ["server/scripts/runVisualOntologyPilot.js", "--help"], { encoding: "utf8" });
expect(result.status === 0, "Pilot runner help must exit successfully");
expect(result.stdout.includes("prepare") && result.stdout.includes("agreement") && result.stdout.includes("compile") && result.stdout.includes("report"), "Help must list all offline phases");
```

- [ ] **Step 2: Implement explicit command routing**

```js
const COMMANDS = new Set(["prepare", "agreement", "compile", "report"]);

function help() {
  process.stdout.write([
    "prepare --manifest <path> --out <dir>",
    "agreement --left <path> --right <path> --approval <path> --out <path>",
    "compile --task <path> --out <dir>",
    "report --public-matrix <path> --private-matrix <path> --ratings <path> --evaluations <path> --out <path>"
  ].join("\n") + "\n");
}

if (process.argv.includes("--help")) {
  help();
  process.exit(0);
}
const command = process.argv[2];
if (!COMMANDS.has(command)) {
  help();
  process.exit(2);
}
```

Each command loads one HMAC authority at the CLI boundary, imports the signed domain functions from prior tasks, reads only explicit input paths, never overwrites an input or existing output, and includes actual ontology, pattern, compiler, and dataset versions. `agreement` signs both source batches, the exact Gate 2 decisions, and a canonical resolved annotation artifact. `compile` requires that resolved artifact plus both source batches and agreement, preserving their full authenticated parent chain. `report` publishes aggregate public-safe results and writes signed evaluator/rater artifacts to separate restricted custody.

- [ ] **Step 3: Write the runbook with four human gates**

Gate 1: user approves the 30-60 sample manifest and provenance. Gate 2: two annotators finish independent records and select left, right, or one explicit canonical value for every disagreement before signing the resolved artifact. Gate 3: user approves the 6-12 real generation tasks; every paid provider call requires a separate later approval. Gate 4: blind raters finish scoring before the private arm mapping is revealed.

The runbook must state that the supplied PPT is methodological reference and `curated_reference`; embedded competitor images are not automatically copied into the dataset. Approved extracted assets require a manifest provenance row and rights decision.

- [ ] **Step 4: Add npm command and verify help plus synthetic end-to-end run**

Add:

```json
"visual-pilot": "node server/scripts/runVisualOntologyPilot.js"
```

Run:

```powershell
npm run visual-pilot -- --help
npm run verify:visual-pilot-experiment
```

Expected: help lists four phases; the synthetic experiment verifier passes without network access.

- [ ] **Step 5: Commit**

```powershell
git add package.json docs/quality/visual-ontology-pilot-runbook.md server/scripts/runVisualOntologyPilot.js server/scripts/verifyVisualPilotExperiment.js
git commit -m "docs: add visual ontology pilot runbook"
```

---

### Task 12: Aggregate verification and pilot readiness gate

**Files:**
- Modify: `package.json`
- Create: `server/scripts/verifyVisualOntologyPilot.js`

**Interfaces:**
- Produces one offline readiness report containing catalog, schema, FABE, manifest, agreement, pattern, compiler, prompt integration, evaluator, and experiment results.

- [ ] **Step 1: Create the aggregate verifier**

```js
const { spawnSync } = require("node:child_process");

const commands = [
  "verify:visual-ontology-catalog",
  "verify:visual-annotation-schema",
  "verify:visual-fabe-registry",
  "verify:visual-sample-manifest",
  "verify:visual-annotation-agreement",
  "verify:visual-pattern-catalog",
  "verify:visual-constraint-compiler",
  "verify:prompt-visual-constraints",
  "verify:visual-pilot-evaluator",
  "verify:visual-pilot-experiment"
];

for (const command of commands) {
  const result = spawnSync("npm.cmd", ["run", command], { encoding: "utf8", stdio: "pipe" });
  if (result.status !== 0) {
    process.stderr.write(result.stdout + result.stderr);
    process.exit(result.status || 1);
  }
}
process.stdout.write(JSON.stringify({ ok: true, commands }, null, 2) + "\n");
```

- [ ] **Step 2: Add aggregate commands to `package.json`**

```json
"verify:visual-ontology-pilot": "node server/scripts/verifyVisualOntologyPilot.js"
```

Append `npm run verify:visual-ontology-pilot` to the existing `verify` chain only after the aggregate verifier passes by itself.

- [ ] **Step 3: Run focused aggregate verification**

Run: `npm run verify:visual-ontology-pilot`

Expected: PASS with 10 focused commands listed and no provider call.

- [ ] **Step 4: Run existing regression verification**

Run:

```powershell
npm run verify:prompt-compiler
npm run verify:prompt-golden-set
npm run verify:prompt-slot-skills
npm run verify:prompt-suite-diversity
npm run verify
```

Expected: all commands exit 0. If the full suite exposes an unrelated pre-existing failure, record the exact command and failure without modifying unrelated code.

- [ ] **Step 5: Inspect the diff for scope**

Run:

```powershell
git status --short
git diff --check
git diff --stat
```

Expected: only files named in this plan are changed; no UI, route, repository, migration, provider, or unrelated formatting changes appear.

- [ ] **Step 6: Commit the readiness gate**

```powershell
git add package.json server/scripts/verifyVisualOntologyPilot.js
git commit -m "test: gate visual ontology pilot readiness"
```

---

### Task 13: Execute the real small-sample experiment

**v0.2 signed executable contract:** Task 13 uses one process-scoped HMAC authority loaded from `VISUAL_PILOT_APPROVAL_KEY_ID` and `VISUAL_PILOT_APPROVAL_SECRET`. Never print or persist either secret. `prepare` accepts exactly a rights-reviewed 30-60-image `{ manifest, splitAssignments, review }` bundle and writes `signed-prepared-manifest-v2`; the six-record fixture remains unit-only. `agreement` consumes two raw `visual-annotation-batch-v2` drafts plus exact Gate 2 decisions, signs both immutable sources and `signed-annotation-agreement-v2`, then derives `signed-resolved-annotation-batch-v2` over the complete source/proof chain. `compile` consumes a `signed-task-batch-v2` whose authenticated parents include that resolved artifact, both source batches, and the agreement, and writes 6-12 real baseline/optimized `compilePromptItem` pairs plus separately custodied signed public/private matrices. `report` signs raw evaluation/rating drafts, reconstructs the matrices from private custody, writes those signed envelopes to restricted report custody, and publishes only a public-safe aggregate outcome. Unsigned v1 JSON, ordinary single-annotator compile inputs, caller-supplied packs, and self-reported metrics are invalid.

**Files:**
- Create outside source control or in an approved internal-data root: `visual-pilot/pilot-2026-08-01/manifest-bundle.json`
- Create: `visual-pilot/pilot-2026-08-01/prepared/prepared-manifest.json`
- Create: `visual-pilot/pilot-2026-08-01/annotations/annotator-a.json`
- Create: `visual-pilot/pilot-2026-08-01/annotations/annotator-b.json`
- Create: `visual-pilot/pilot-2026-08-01/annotations/gate-2-approval.json`
- Create: `visual-pilot/pilot-2026-08-01/agreement.json`
- Create: `visual-pilot/pilot-2026-08-01/agreement-artifacts.json` (restricted annotator custody)
- Create: `visual-pilot/pilot-2026-08-01/experiment/signed-task-bundle.json`
- Create: `visual-pilot/pilot-2026-08-01/experiment/compiled/compiled-constraints.json`
- Create: `visual-pilot/pilot-2026-08-01/experiment/matrix-private.json`
- Create: `visual-pilot/pilot-2026-08-01/experiment/matrix-blind.json`
- Create: `visual-pilot/pilot-2026-08-01/experiment/evaluation-drafts.json`
- Create: `visual-pilot/pilot-2026-08-01/experiment/ratings-draft.json`
- Create: `visual-pilot/pilot-2026-08-01/report.json`
- Create: `visual-pilot/pilot-2026-08-01/report-artifacts.json` (restricted custody)
- Create: `docs/quality/visual-ontology-pilot-2026-08-01-report.md`

**Interfaces:**
- Consumes the offline runner from Task 11.
- Produces the final `expand`, `revise`, or `stop` decision.
- Real provider generation is a user-approved manual checkpoint, not an automated test.

- [ ] **Step 1: Assemble and approve the real manifest**

Select 30-60 images from 12-20 listings and 4-6 categories. Include cosmetics plus 3-5 comparison categories, single images and suites, copy/no-copy, person/no-person, and simple/complex backgrounds. Record every required manifest field and evidence level, then add the exact Gate 1 review to the manifest bundle. Do not copy PPT-embedded competitor images unless the user explicitly approves their internal research use and provenance row.

Run:

```powershell
npm run visual-pilot -- prepare --manifest visual-pilot/pilot-2026-08-01/manifest-bundle.json --out visual-pilot/pilot-2026-08-01/prepared
```

Expected: the authenticated manifest summary reports 30-60 images, 12-20 listings, and 4-6 categories with no split leakage or unresolved exact duplicates. Store the signed prepared artifact and its digest in the Gate 1 custody record.

- [ ] **Step 2: Complete open descriptions and independent structured annotation**

Annotator A and B first describe each image without the ontology, then independently complete applicable structured fields. Neither sees the other record. Record start/end timestamps so median review time can be calculated.

- [ ] **Step 3: Calculate agreement and adjudicate**

Run:

```powershell
npm run visual-pilot -- agreement --left visual-pilot/pilot-2026-08-01/annotations/annotator-a.json --right visual-pilot/pilot-2026-08-01/annotations/annotator-b.json --approval visual-pilot/pilot-2026-08-01/annotations/gate-2-approval.json --out visual-pilot/pilot-2026-08-01/agreement.json
```

Expected readiness gate: signed v2 batches cover the same prepared-manifest sample/context set. Gate 2 supplies exactly one `left`, `right`, or complete validated `canonical` selection for every disagreement. Public `agreement.json` contains only safe summary counts/rates and signed-artifact metadata. Restricted adjacent `agreement-artifacts.json` contains both signed sources, the complete agreement/resolutions, the signed resolved batch with all four authenticated parents, and raw provenance; Task 4 consumes this restricted custody, never the public summary alone. Important-information coverage is approximately 90%, core categorical agreement is approximately 80%, ambiguous/duplicate fields are 10-15% or less, and trained median review time is 5-10 minutes. If any resolution or gate fails, stop before generation, revise the source/catalog as appropriate, and rerun the affected annotations.

- [ ] **Step 4: Approve pattern cards and 6–12 generation tasks**

Create and human-sign one `signed-task-batch-v2` with 6-12 tasks across at least three categories. The task bundle supplies the signed batch plus the exact signed prepared-manifest, FABE, resolved annotation, both source annotation, Gate 2 agreement, and pattern-selection parents and offline matrix options. Every task binds its canonical prompt fact registry, sample, category, slot, complete parent digests, baseline input, and optimized request. Neither input arm may supply a constraint pack; the runner creates and signs it internally. Use a rights-resolved approved pattern selection or a signed `no_pattern_control`; home and electronics remain no-pattern controls until approved evidence exists.

- [ ] **Step 5: Compile baseline and optimized prompts**

Run once for the versioned 6–12 task batch:

```powershell
npm run visual-pilot -- compile --task visual-pilot/pilot-2026-08-01/experiment/signed-task-bundle.json --out visual-pilot/pilot-2026-08-01/experiment/compiled
```

Expected: every task emits baseline and optimized prompt execution packages compiled by the production compiler; each optimized pack contains 15-30 constraints, all product facts use the real `{ facts, byId }` registry, all signed parents and input digests revalidate, all pattern refs resolve to rights-approved prepared provenance, and no unresolved conflict remains. `compiled-constraints.json` contains no private arm mapping or bound Task 5 matrix commitment. `public-matrix.json` is the signed cells/pairs-only blind-review projection. Keep `private-matrix.json`, both bound Task 5 matrix artifacts, Task 4 reconstruction context, and the blinding secret in restricted custody.

- [ ] **Step 6: Obtain explicit approval before real paid generation**

Present the exact provider, model, number of requests, candidate count, estimated cost if available, and asset scope. Do not start real generation until the user approves this checkpoint.

- [ ] **Step 7: Generate at least three candidates per arm**

Use identical product assets, provider, model, image size, and task settings for A and B. Fix random conditions where supported. Preserve provider task ids, compiler version, prompt fingerprints, output paths, and timestamps.

- [ ] **Step 8: Build blinded review and collect ratings**

Keep the signed private matrix and reconstruction context inaccessible to evaluators and raters. Each public label receives one raw evaluator draft containing separate component scores, fidelity findings, evidence, failure locations, evaluator id, and completion time. Raters submit one raw `left`, `right`, or `tie` preference per signed public pair plus rater id and completion time. They never submit arm identity, critical-error counts, task completion, or aggregate metrics. The `report` boundary validates and signs both draft sets before revealing the mapping.

- [ ] **Step 9: Calculate the decision**

Run:

```powershell
npm run visual-pilot -- report --public-matrix visual-pilot/pilot-2026-08-01/experiment/matrix-blind.json --private-matrix visual-pilot/pilot-2026-08-01/experiment/matrix-private.json --ratings visual-pilot/pilot-2026-08-01/experiment/ratings-draft.json --evaluations visual-pilot/pilot-2026-08-01/experiment/evaluation-drafts.json --out visual-pilot/pilot-2026-08-01/report.json
```

Expected decision logic:

- `expand`: optimized preference at least 65%, no critical-error regression, positive task-completion delta, positive trend in at least three categories.
- `stop`: fidelity or compliance regresses.
- `revise`: all other results, with field/compiler/model failure locations listed.

Expected custody: `report.json` contains no label-to-arm row, individual or ordered evaluation digest, ratings/custody/bound-matrix commitment, restricted input path/file hash, signed evaluation/rating envelope, or equivalent digest oracle. It retains only evaluation count, the order-independent evaluation-batch digest, aggregate deltas/trends, public-safe evidence/failure refs, and signed public-safe lineage. `report-artifacts.json` holds every individual digest, signed evaluation/rating envelope, and full raw-input provenance under the same restricted custody as both Task 5 matrices.

- [ ] **Step 10: Write and review the evidence report**

`docs/quality/visual-ontology-pilot-2026-08-01-report.md` must state corpus composition, evidence levels, annotation coverage/agreement/time, retained/merged/removed fields, pattern cards, provider/model, generation counts, hard failures, component score deltas, blinded preference, per-category trend, limitations, and the exact decision. Do not claim click-through or conversion improvement.

- [ ] **Step 11: Commit only non-sensitive report artifacts approved for source control**

```powershell
git add docs/quality/visual-ontology-pilot-2026-08-01-report.md
git commit -m "docs: report visual ontology pilot results"
```

Keep raw images, private arm mappings, `report-artifacts.json`, provider outputs, and sensitive annotations outside source control unless the user explicitly approves them.

---

## Final Review Checklist

- [ ] All 15 domains and exactly 120 fields exist with continuous ordinals and operational metadata.
- [ ] Open description and structured annotation are both represented in the real pilot.
- [ ] `not_applicable`, `not_observable`, and `unknown` are not conflated.
- [ ] FABE claims require evidence and explicit approval.
- [ ] Reference identity can never become an own-product fact.
- [ ] Pattern cards cite samples and declare bias/evidence strength.
- [ ] Constraint packs contain 15–30 rules and respect priority/conflict policy.
- [ ] Existing prompts work without a constraint pack.
- [ ] Fidelity/compliance gates precede all component scores.
- [ ] No aggregate score can hide a critical failure.
- [ ] A/B labels are blind and the private mapping is separated.
- [ ] Real generation requires explicit cost/provider approval.
- [ ] The final report uses `expand`, `revise`, or `stop` and avoids conversion claims.
- [ ] No UI, API, crawler, training, database, or provider expansion entered the pilot diff.
