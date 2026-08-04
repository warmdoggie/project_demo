# TEMU Visual Ontology Pilot v0.2 Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace self-authorizing JSON with an authenticated offline artifact chain and close the remaining applicability, batch, category, matrix, and runner bindings before Task 13.

**Architecture:** A single HMAC authority signs domain-separated artifact envelopes. Domain modules validate and unwrap signed FABE, manifest, annotation, pattern, task, constraint-pack, evaluation, matrix, and rating payloads. The offline runner verifies every parent digest and produces 6–12 baseline/optimized execution-package pairs without calling a provider.

**Tech Stack:** Node.js CommonJS, built-in `node:crypto`, JSON fixtures, existing prompt compiler and visual ontology modules, PowerShell-compatible npm commands, Markdown runbook.

## Global Constraints

- Platform is exactly `TEMU`.
- Ontology remains exactly 15 domains and 120 fields.
- Every supported annotation context activates 35–70 fields without slicing, padding, or runtime capping.
- Real pilot corpus is 30–60 images from 12–20 listings across 4–6 categories.
- Real experiment is 6–12 tasks across at least 3 categories with at least 3 candidates per arm.
- Each generation pack contains 15–30 real constraints.
- Product facts outrank platform, slot, approved reference patterns, and style preferences.
- Competitor identity, brand, copy, ingredient, claim, certification, SKU, and accessory data never enter own-product constraints.
- Hard fidelity or compliance failure cannot be offset by any aggregate score.
- HMAC secrets are read from `VISUAL_PILOT_APPROVAL_SECRET`; key ids are read from `VISUAL_PILOT_APPROVAL_KEY_ID`; neither value appears in artifacts or logs.
- Approval operations fail closed without a configured key.
- Unsigned v0.1 artifacts migrate only to unsigned drafts, never to approved v0.2 artifacts.
- All verification remains offline and must not call providers or require network access.
- No UI, API/route, database/migration, crawler, training, publication, or provider implementation is included.
- `package-lock.json` has a pre-existing worktree-only difference and must never be staged by this plan.

---

## File Structure

### New files

- `server/visualOntology/artifactAuthority.js` — canonical HMAC signing, verification, domain separation, and environment loading.
- `server/visualOntology/taskBatch.js` — signed 6–12-task batch validation and task/sample/category bindings, created after annotation artifacts exist.
- `server/scripts/migrateVisualPilotArtifactDraft.js` — converts legacy JSON to unsigned v2 drafts only.
- `server/scripts/verifyVisualArtifactAuthority.js` — authority and migration adversarial verifier.
- `server/scripts/verifyVisualSignedArtifacts.js` — cross-process signed FABE/manifest/pattern/task verifier.
- `server/scripts/verifyVisualOntologyV2Integration.js` — final production-API adversarial pipeline verifier.

### Existing files with focused changes

- `server/visualOntology/fabeRegistry.js` — signed FABE approval v2.
- `server/visualOntology/sampleManifest.js` — signed prepared manifest v2 and split-component validation.
- `server/visualOntology/patternCatalog.js` — exact approved-card selection and signed no-pattern control.
- `server/fixtures/visual-ontology-v0.1.json` — exhaustive applicability metadata; version bump is required if field semantics change.
- `server/visualOntology/ontologyCatalog.js` — exhaustive context validation.
- `server/visualOntology/annotationSchema.js` — annotation batch v2 and signed Gate 2 artifact.
- `server/visualOntology/annotationAgreement.js` — paired-context batch agreement.
- `server/visualOntology/annotationConstraintAdapter.js` — canonical ontology-driven section mapping.
- `server/visualOntology/constraintCompiler.js` — signed-parent input and signed constraint pack v2.
- `server/visualOntology/promptConstraintAdapter.js` — verify and unwrap signed pack.
- `server/visualOntology/pilotEvaluator.js` — signed evaluation vector v2.
- `server/visualOntology/pilotExperiment.js` — signed bound matrices/ratings and complete deltas.
- `server/scripts/runVisualOntologyPilot.js` — HMAC-backed prepare/agreement/compile/report phases.
- `docs/quality/visual-ontology-pilot-runbook.md` — key setup, artifact chain, and human gates.
- Existing focused verifier scripts and `package.json` — v2 commands and aggregate enrollment.

---

### Task 1: HMAC Artifact Authority and Draft Migration

**Files:**
- Create: `server/visualOntology/artifactAuthority.js`
- Create: `server/scripts/migrateVisualPilotArtifactDraft.js`
- Create: `server/scripts/verifyVisualArtifactAuthority.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `createHmacArtifactAuthority({ keyId, secret }): ArtifactAuthority`
- Produces: `createArtifactAuthorityFromEnv(env): ArtifactAuthority`
- Produces: `authority.sign({ artifactType, payloadSchemaVersion, payload, parentDigests, reviewerId, signedAt }): SignedArtifact`
- Produces: `authority.verify(artifact, { artifactType, payloadSchemaVersion, parentDigests? }): FrozenPayload`
- Produces: `migrateLegacyArtifactToDraft({ artifactType, schemaVersion, payload }): UnsignedDraft`
- Constant: `VISUAL_PILOT_ARTIFACT_VERSION = "visual-pilot-artifact-v2"`

- [ ] **Step 1: Add the authority verifier and register its command**

Create `server/scripts/verifyVisualArtifactAuthority.js` with a fixed test key and these assertions:

```js
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");

function expect(condition, message) { if (!condition) throw new Error(message); }
function expectCode(fn, code) {
  try { fn(); } catch (error) { expect(error.code === code, `Expected ${code}, got ${error.code}`); return; }
  throw new Error(`Expected ${code}`);
}

const authority = createHmacArtifactAuthority({ keyId: "test-key", secret: "0123456789abcdef0123456789abcdef" });
const artifact = authority.sign({ artifactType: "signed-test", payloadSchemaVersion: "test-v1", payload: { value: "approved" }, parentDigests: [], reviewerId: "reviewer_1", signedAt: "2026-08-04T00:00:00.000Z" });
expect(authority.verify(artifact, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }).value === "approved", "Signed payload must verify");
expectCode(() => authority.verify({ ...artifact, payload: { value: "cures disease" } }, { artifactType: "signed-test", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectCode(() => authority.verify(artifact, { artifactType: "signed-other", payloadSchemaVersion: "test-v1" }), "VISUAL_ARTIFACT_TYPE_INVALID");
console.log(JSON.stringify({ ok: true, artifactType: artifact.artifactType }, null, 2));
```

Add `verify:visual-artifact-authority` to `package.json`.

- [ ] **Step 2: Run RED**

Run: `npm.cmd run verify:visual-artifact-authority`

Expected: FAIL with `Cannot find module '../visualOntology/artifactAuthority'`.

- [ ] **Step 3: Implement canonical domain-separated HMAC envelopes**

Implement with built-in crypto only:

```js
const crypto = require("node:crypto");
const { createHttpError } = require("../utils/errors");
const { cloneJson, deepFreeze, stableValue } = require("./artifactSchema");

const VISUAL_PILOT_ARTIFACT_VERSION = "visual-pilot-artifact-v2";

function canonicalBytes(value) {
  return Buffer.from(JSON.stringify(stableValue(value)), "utf8");
}

function hmac(secret, signedFields) {
  return crypto.createHmac("sha256", secret).update(canonicalBytes(signedFields)).digest("hex");
}
```

The signed fields must include `domain: "TEMU_VISUAL_PILOT_ARTIFACT"`, artifact type, `artifactVersion`, `payloadSchemaVersion`, key id, payload digest, ordered parent digests, reviewer id, and signed timestamp. Verify signatures with `crypto.timingSafeEqual`. Validate exact envelope keys, lowercase-hex digests, ISO timestamps, non-empty reviewer/key ids, and duplicate parent digests. Return a deep-frozen clone of the payload.

Stable errors:

- `VISUAL_ARTIFACT_KEY_REQUIRED`
- `VISUAL_ARTIFACT_KEY_ID_INVALID`
- `VISUAL_ARTIFACT_SCHEMA_INVALID`
- `VISUAL_ARTIFACT_TYPE_INVALID`
- `VISUAL_ARTIFACT_PARENT_INVALID`
- `VISUAL_ARTIFACT_PAYLOAD_INVALID`
- `VISUAL_ARTIFACT_SIGNATURE_INVALID`

- [ ] **Step 4: Implement environment loading and draft migration**

`createArtifactAuthorityFromEnv(env)` must read the two exact environment names, reject missing values, and never include the secret in error details.

`migrateVisualPilotArtifactDraft.js` accepts `--type`, `--schema`, `--input`, and `--out`, writes:

```json
{
  "artifactType": "unsigned-draft-v2",
  "targetArtifactType": "signed-fabe-approval-v2",
  "targetSchemaVersion": "signed-fabe-approval-v2",
  "approvalState": "draft",
  "payload": {},
  "payloadDigest": "64-lowercase-hex"
}
```

It must not read HMAC environment variables or emit a signature.

- [ ] **Step 5: Extend adversarial coverage and run GREEN**

Add wrong-key, wrong-key-id, rehashed payload, reordered parents, duplicate parents, malformed timestamp, secret-leak scan, JSON roundtrip, constant output, missing-env, and unsigned-draft rejection checks.

Run:

```powershell
npm.cmd run verify:visual-artifact-authority
npm.cmd run encoding:check
git diff --check
```

Expected: all exit 0; artifact verification remains valid after JSON roundtrip and fails after any signed-field mutation.

- [ ] **Step 6: Commit**

```powershell
git add package.json server/visualOntology/artifactAuthority.js server/scripts/migrateVisualPilotArtifactDraft.js server/scripts/verifyVisualArtifactAuthority.js
git commit -m "feat: add visual pilot artifact authority"
```

---

### Task 2: Signed FABE, Manifest, and Pattern Artifacts

**Files:**
- Modify: `server/visualOntology/fabeRegistry.js`
- Modify: `server/visualOntology/sampleManifest.js`
- Modify: `server/visualOntology/patternCatalog.js`
- Create: `server/scripts/verifyVisualSignedArtifacts.js`
- Modify: `server/scripts/verifyVisualFabeRegistry.js`
- Modify: `server/scripts/verifyVisualSampleManifest.js`
- Modify: `server/scripts/verifyVisualPatternCatalog.js`
- Modify: `package.json`

**Interfaces:**
- Produces: `createFabeApprovalArtifact(registry, review, authority): SignedArtifact`
- Produces: `selectApprovedFabe(artifact, authority): FrozenFabeEntry[]`
- Produces: `createPreparedManifestArtifact(manifest, assignments, review, authority): SignedArtifact`
- Produces: `validatePreparedManifestArtifact(artifact, authority): FrozenPreparedManifest`
- Produces: `createPatternSelectionArtifact(input, review, authority): SignedArtifact`
- Produces: `validatePatternSelectionArtifact(artifact, context, authority): FrozenPatternSelection`

- [ ] **Step 1: Write one cross-process signed-artifact verifier**

Use a shared test authority. Create canonical product facts, two FABE claims, a valid 30-image manifest, an approved cosmetics pattern selection, and a home no-pattern control. JSON-roundtrip each artifact before validation.

Required RED assertions:

```js
const forged = JSON.parse(JSON.stringify(fabeArtifact));
forged.payload.claims[0].benefit = "cures disease";
expectCode(() => selectApprovedFabe(forged, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");

const inventedPattern = JSON.parse(JSON.stringify(patternArtifact));
inventedPattern.payload.patternId = "home.hero.invented.v0";
expectCode(() => validatePatternSelectionArtifact(inventedPattern, context, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
```

Register `verify:visual-signed-artifacts`.

- [ ] **Step 2: Run RED**

Run: `npm.cmd run verify:visual-signed-artifacts`

Expected: FAIL because the v2 signed-artifact creation functions do not exist.

- [ ] **Step 3: Replace FABE approval v1 with signed v2 artifacts**

Canonicalize claim ids and all text before duplicate checks. `createFabeApprovalArtifact` validates traceable evidence against the canonical fact registry, deep-freezes claims, and signs:

```js
{
  schemaVersion: "signed-fabe-approval-v2",
  productFactDigest,
  claims: canonicalClaims,
  reviewId,
  reviewedAt
}
```

Keep `approveFabeEntries` only as a compatibility wrapper requiring an authority; remove WeakSet/object-identity authorization. `selectApprovedFabe` accepts only a verified artifact.

```js
function createFabeApprovalArtifact(registry, review, authority) {
  const claims = validateFabeRegistry(registry, "pending").map(canonicalClaim);
  const payload = deepFreeze({ schemaVersion: "signed-fabe-approval-v2", productFactDigest: review.productFactDigest, claims, reviewId: review.reviewId, reviewedAt: review.reviewedAt });
  return authority.sign({ artifactType: "signed-fabe-approval-v2", payloadSchemaVersion: payload.schemaVersion, payload, parentDigests: [payload.productFactDigest], reviewerId: review.reviewerId, signedAt: review.reviewedAt });
}
```

- [ ] **Step 4: Sign the complete prepared manifest**

`createPreparedManifestArtifact` must call the real envelope validator, partition component validator, and summary generator before signing the complete payload. The payload includes canonical samples, assignments, summary, partition counts, duplicate components, rights, reviewer, dataset version, and platform.

`validatePreparedManifestArtifact` verifies the signature and recomputes all 30–60/12–20/4–6, metadata, summary, component, and split invariants from payload content. It must reject a signed-looking one-sample payload even when its internal plain SHA fields are self-consistent.

Define internal `assertPreparedSummary(payload, recomputedSummary, recomputedPartitions)` in `sampleManifest.js`; it deep-compares all counts, component groups, assignments, and partition counts and throws `VISUAL_PREPARED_MANIFEST_CONTENT_INVALID` on any difference.

```js
function validatePreparedManifestArtifact(artifact, authority) {
  const payload = authority.verify(artifact, { artifactType: "signed-prepared-manifest-v2", payloadSchemaVersion: "signed-prepared-manifest-v2" });
  const manifest = validateRealPilotManifest({ schemaVersion: payload.manifestSchemaVersion, datasetVersion: payload.datasetVersion, platform: payload.platform, samples: payload.samples });
  const partitions = partitionByListing(manifest, payload.assignments);
  assertPreparedSummary(payload, summarizeManifest(manifest), partitions);
  return deepFreeze(payload);
}
```

- [ ] **Step 5: Bind pattern selections to the authoritative catalog**

Pattern mode payload contains `patternId`, `patternDigest`, category, slot, manifest artifact digest, resolved provenance refs, and rights refs. Validation loads `getPattern(patternId)`, recomputes the canonical card digest, and rejects any mismatch.

No-pattern payload contains `controlVersion: "no-pattern-control-v2"`, category, slot, reason, known biases, and manifest artifact digest. Reject no-pattern when an approved card exists unless a later signed task batch explicitly declares a control arm.

```js
const catalogCard = input.patternId ? getPattern(input.patternId) : null;
const selectionPayload = catalogCard
  ? { mode: "pattern", patternId: catalogCard.patternId, patternDigest: contentDigest(catalogCard), category: input.category, slotId: input.slotId, preparedManifestDigest: input.preparedManifestDigest }
  : { mode: "no_pattern_control", controlVersion: "no-pattern-control-v2", category: input.category, slotId: input.slotId, reason: input.reason, knownBiases: input.knownBiases, preparedManifestDigest: input.preparedManifestDigest };
```

- [ ] **Step 6: Run all signed-artifact verifiers**

Add wrong-key, forged-reviewer, altered rights, undersized signed manifest, invented pattern, wrong category/slot, mismatched parent digest, whitespace duplicate claim, unsigned legacy, and task/sample mismatch tests.

Run:

```powershell
npm.cmd run verify:visual-fabe-registry
npm.cmd run verify:visual-sample-manifest
npm.cmd run verify:visual-pattern-catalog
npm.cmd run verify:visual-signed-artifacts
git diff --check
```

- [ ] **Step 7: Commit**

```powershell
git add package.json server/visualOntology/fabeRegistry.js server/visualOntology/sampleManifest.js server/visualOntology/patternCatalog.js server/scripts/verifyVisualFabeRegistry.js server/scripts/verifyVisualSampleManifest.js server/scripts/verifyVisualPatternCatalog.js server/scripts/verifyVisualSignedArtifacts.js
git commit -m "feat: sign visual pilot domain artifacts"
```

---

### Task 3: Exhaustive Applicability and Signed Annotation Batches

**Files:**
- Modify: `server/fixtures/visual-ontology-v0.1.json`
- Modify: `server/visualOntology/ontologyCatalog.js`
- Modify: `server/visualOntology/annotationSchema.js`
- Modify: `server/visualOntology/annotationAgreement.js`
- Modify: `server/scripts/verifyVisualOntologyCatalog.js`
- Modify: `server/scripts/verifyVisualAnnotationSchema.js`
- Modify: `server/scripts/verifyVisualAnnotationAgreement.js`

**Interfaces:**
- Produces: `enumerateApplicabilityContexts(catalog): Context[]`
- Produces: `validateApplicabilityEnvelope(catalog): true`
- Constant: `ANNOTATION_BATCH_SCHEMA_VERSION = "visual-annotation-batch-v2"`
- Produces: `createAnnotationBatchArtifact(batch, review, preparedManifestArtifact, authority): SignedArtifact`
- Produces: `validateAnnotationBatchArtifact(artifact, preparedManifestArtifact, authority): FrozenAnnotationBatch`
- Produces: `compareAnnotationBatches(leftArtifact, rightArtifact, dependencies): AgreementSummary`

- [ ] **Step 1: Make exhaustive context verification fail**

Extend the ontology verifier to enumerate each supported category, each supported slot, and all 64 boolean flag combinations. Assert every result is 35–70, every activation tag is reached, and no field is unreachable unless `researchOnly: true`.

Add the known regressions:

```js
expect(count({ category: "cosmetics", slotId: "hero", hasCopy: true, hasPerson: true }) <= 70, "Copy+person must stay within the envelope");
expect(count({ category: "home", slotId: "product_detail", hasProps: true, isComparison: true }) <= 70, "Cross-category combined context must stay within the envelope");
```

Run `npm.cmd run verify:visual-ontology-catalog` and capture RED with contexts above 70.

- [ ] **Step 2: Encode complete metadata profiles without runtime caps**

Add root `applicabilityModelVersion`, supported categories/slots, generic fallback, mutually exclusive profile suppressions, and explicit research-only markers. Update catalog validation so `selectApplicableFields` remains pure metadata filtering. The implementation must contain no `slice`, count-based early return, or padding.

```js
function validateApplicabilityEnvelope(catalog) {
  for (const context of enumerateApplicabilityContexts(catalog)) {
    const count = selectApplicableFields(context, catalog).length;
    if (count < 35 || count > 70) fail("Ontology applicability profile is outside 35–70", { context, count });
  }
  return true;
}
```

- [ ] **Step 3: Write v2 annotation artifact RED tests**

Create two 30-record batches with distinct annotator ids and identical contexts. Add failures for same annotator, one context changed from cosmetics to home, missing open description, invalid timestamps, wrong manifest digest, incomplete applicable fields, and invalid evidence regions.

- [ ] **Step 4: Implement signed annotation batches**

Validate every record against the verified prepared manifest and ontology before signing. The signed payload contains annotator id, ontology version, manifest artifact digest, mode, records, and canonical batch digest. Real mode requires 30–60 records.

`compareAnnotationBatches` verifies both signatures, distinct annotators, identical parent digests, identical sample sets, and identical contexts. It derives adjudication from catalog metadata and retains both sides’ states, values, confidence, evidence regions, and notes.

Define internal `assertSameSamplesAndContexts(leftRecords, rightRecords)` in `annotationAgreement.js`; it indexes by sample id, checks exact set equality, and deep-compares normalized context objects before any pair is scored.

```js
function compareAnnotationBatches(leftArtifact, rightArtifact, { authority, preparedManifestArtifact }) {
  const left = validateAnnotationBatchArtifact(leftArtifact, preparedManifestArtifact, authority);
  const right = validateAnnotationBatchArtifact(rightArtifact, preparedManifestArtifact, authority);
  if (left.annotatorId === right.annotatorId) fail("VISUAL_ANNOTATION_ANNOTATOR_DUPLICATE", "Independent annotators are required");
  assertSameSamplesAndContexts(left.records, right.records);
  return summarizeAgreement(left.records.map((record, index) => compareAnnotationPair(record, right.records[index])));
}
```

- [ ] **Step 5: Verify coverage and timing outputs**

Assert exact outputs for field coverage, state/categorical/numeric agreement, disagreement count, fidelity queue, and median minutes. Compare two contexts for the same sample and expect `VISUAL_ANNOTATION_CONTEXT_MISMATCH`.

Run:

```powershell
npm.cmd run verify:visual-ontology-catalog
npm.cmd run verify:visual-annotation-schema
npm.cmd run verify:visual-annotation-agreement
git diff --check
```

- [ ] **Step 6: Commit**

```powershell
git add server/fixtures/visual-ontology-v0.1.json server/visualOntology/ontologyCatalog.js server/visualOntology/annotationSchema.js server/visualOntology/annotationAgreement.js server/scripts/verifyVisualOntologyCatalog.js server/scripts/verifyVisualAnnotationSchema.js server/scripts/verifyVisualAnnotationAgreement.js
git commit -m "feat: validate exhaustive visual annotation profiles"
```

---

### Task 4: Canonical Signed Constraint and Prompt Compilation

**Files:**
- Create: `server/visualOntology/taskBatch.js`
- Modify: `server/visualOntology/annotationConstraintAdapter.js`
- Modify: `server/visualOntology/constraintCompiler.js`
- Modify: `server/visualOntology/promptConstraintAdapter.js`
- Modify: `server/services/promptFactRegistry.js`
- Modify: `server/scripts/verifyVisualConstraintCompiler.js`
- Modify: `server/scripts/verifyPromptVisualConstraints.js`
- Modify: `server/scripts/fixtures/promptVisualConstraintInput.js`

**Interfaces:**
- Produces: `createTaskBatchArtifact(batch, review, parents, authority): SignedArtifact`
- Produces: `validateTaskBatchArtifact(artifact, parents, authority): FrozenTaskBatch`
- Produces: `compileVisualConstraintPack(input, authority): SignedArtifact<VisualConstraintPackV2>`
- Produces: `validateVisualConstraintPack(artifact, dependencies, authority): FrozenVisualConstraintPackV2`
- Constants: `VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION = "visual-constraint-pack-v2"`, `VISUAL_CONSTRAINT_COMPILER_VERSION = "visual-constraint-compiler-v2"`
- `renderVisualConstraintSections(artifact, dependencies, authority)` verifies before rendering.

- [ ] **Step 1: Add signed task-batch and canonical production-input RED fixtures**

Create `taskBatch.js` with `TASK_BATCH_SCHEMA_VERSION = "visual-pilot-task-batch-v2"`. Require 6–12 unique tasks, at least three categories, non-empty slot/category/sample refs, signed prepared-manifest digest, FABE approval digests, signed annotation-batch digest, pattern-selection digest, baseline input, and optimized request. Every referenced sample must match task category and slot in the prepared manifest.

Define internal `validateTaskBatchPayload(batch, parents)` to return a frozen canonical payload after those checks, and `parentArtifactDigests(parents)` to return the sorted unique digests of the verified prepared manifest, FABE, annotation, and pattern-selection artifacts.

```js
function createTaskBatchArtifact(batch, review, parents, authority) {
  const payload = validateTaskBatchPayload(batch, parents);
  return authority.sign({ artifactType: "signed-task-batch-v2", payloadSchemaVersion: TASK_BATCH_SCHEMA_VERSION, payload, parentDigests: parentArtifactDigests(parents), reviewerId: review.reviewerId, signedAt: review.signedAt });
}
```

Build compiler inputs only through production functions: `buildFactRegistry`, signed FABE, signed prepared manifest, signed annotation batch, signed task batch, and signed pattern selection. Assert the real registry compiles. Add RED for altered `byId`, wrong annotation category, wrong sample slot, inference entering composition, evaluation entering composition, and forged pack with recomputed plain digest.

- [ ] **Step 2: Strengthen the canonical fact registry**

`validateFactRegistry` must require an exact facts↔byId bijection, canonical ids, supported fact types, source/evidence refs, and deep-frozen output. The compiler accepts this interface directly and removes any parallel fact shape.

- [ ] **Step 3: Make the annotation adapter fully ontology-driven**

Map section and strength only from validated `generationMapping`, `evidenceType`, and `constraintStrength`. Require signed batch, source sample, category, slot, and manifest digest. Fact annotations cannot replace authoritative facts. Inference and evaluation cannot become composition targets.

- [ ] **Step 4: Compile and sign pack v2**

Verify every parent artifact with the authority, then compile 15–30 rules. The payload contains exact sections, compiler/schema versions, task id/category/slot, parent artifact digests, source index, and canonical rule digest. Sign the complete payload using parent digests from verified artifacts.

`validateVisualConstraintPack` must verify the HMAC signature and revalidate sources against caller-supplied verified parent artifacts; self-declared pack provenance alone is insufficient.

Define internal `verifyCompilerParents(input, authority)` to verify and unwrap every signed parent and return `{ facts, fabe, preparedManifest, annotationBatch, taskBatch, patternSelection, parentDigests }`. Define `buildBoundedPack(verified)` as the existing conflict-aware 15–30 selector operating only on that verified structure.

```js
function compileVisualConstraintPack(input, authority) {
  const verified = verifyCompilerParents(input, authority);
  const payload = buildBoundedPack(verified);
  return authority.sign({ artifactType: "signed-visual-constraint-pack-v2", payloadSchemaVersion: VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION, payload, parentDigests: verified.parentDigests, reviewerId: verified.taskBatch.reviewerId, signedAt: verified.taskBatch.signedAt });
}
```

- [ ] **Step 5: Verify prompt rendering and v3 compatibility**

The adapter verifies and unwraps the signed pack. Baseline remains byte-compatible with the approved v2 snapshot except existing compiler version policy. Optimized prompt includes all verified source refs. Tampered pack, wrong key, wrong task, or wrong manifest must fail before rendering.

Run:

```powershell
npm.cmd run verify:visual-constraint-compiler
npm.cmd run verify:prompt-visual-constraints
npm.cmd run verify:prompt-compiler
npm.cmd run verify:prompt-golden-set
git diff --check
```

- [ ] **Step 6: Commit**

```powershell
git add server/services/promptFactRegistry.js server/visualOntology/taskBatch.js server/visualOntology/annotationConstraintAdapter.js server/visualOntology/constraintCompiler.js server/visualOntology/promptConstraintAdapter.js server/scripts/verifyVisualConstraintCompiler.js server/scripts/verifyPromptVisualConstraints.js server/scripts/fixtures/promptVisualConstraintInput.js
git commit -m "feat: compile signed canonical visual constraints"
```

---

### Task 5: Signed Evaluation, Matrix Binding, and Ratings

**Files:**
- Modify: `server/visualOntology/pilotEvaluator.js`
- Modify: `server/visualOntology/pilotExperiment.js`
- Modify: `server/scripts/verifyVisualPilotEvaluator.js`
- Modify: `server/scripts/verifyVisualPilotExperiment.js`

**Interfaces:**
- Produces: `evaluateCandidate(input, authority): SignedArtifact<EvaluationVectorV2>`
- Produces: `buildExperimentMatrix(taskBatchArtifact, options, authority): { publicArtifact, privateArtifact }`
- Produces: `createRatingsArtifact(input, authority): SignedArtifact<RatingsV2>`
- Produces: `calculateExperimentOutcome({ publicArtifact, privateArtifact, ratingsArtifact, evaluationArtifacts }, authority): ExperimentOutcomeV2`

- [ ] **Step 1: Write cross-artifact RED tests**

Add cases for swapped public artifact, one public pair side changed, duplicate private mapping target, wrong matrix binding digest, tampered evaluation score, rating with self-reported critical count, unbound public label, missing pair, and omitted component delta.

- [ ] **Step 2: Sign evaluation vectors**

Evaluation payload v2 contains candidate id, public label, matrix binding digest, separate component scores, suite N/A state, fidelity gate, critical findings, failure locations, evidence refs, and evaluator id. Preserve hard-gate semantics and sign the payload.

- [ ] **Step 3: Sign one bound public/private matrix pair**

Verify the signed task batch first. Generate one canonical private matrix, derive the public matrix, compute one binding digest over public cell/pair identities and private bijection, then sign public and private payloads separately with the shared binding digest and task-batch parent digest. Require exact cell/pair bijection and balanced task/arm counts.

```js
const matrixBindingDigest = contentDigest({ publicCells, publicPairs, privateMapping });
const publicArtifact = authority.sign({ artifactType: "signed-public-matrix-v2", payloadSchemaVersion: "visual-pilot-matrix-v2", payload: { matrixBindingDigest, cells: publicCells, pairs: publicPairs }, parentDigests: [taskBatchDigest], reviewerId, signedAt });
const privateArtifact = authority.sign({ artifactType: "signed-private-matrix-v2", payloadSchemaVersion: "visual-pilot-matrix-v2", payload: { matrixBindingDigest, privateMapping }, parentDigests: [taskBatchDigest], reviewerId, signedAt });
```

- [ ] **Step 4: Sign ratings and derive all metrics**

Ratings contain only pair id, `left`/`right`/`tie`, rater id, completed timestamp, public matrix digest, and evaluation-batch digest. Outcome verifies all signatures and derives preference, critical errors, task completion, visual quality, commercial readiness, reference-pattern match, suite consistency, category trends, evidence, and failure locations.

Define internal `verifyExperimentArtifacts(input, authority)` to verify all signatures, shared parent digests, public/private binding, evaluator-vector labels, and rating pair coverage. `calculateComponentDeltas`, `preferenceRate`, `criticalDelta`, `categoryTrends`, and `decideBoundOutcome` consume only that verified structure.

```js
function calculateExperimentOutcome(input, authority) {
  const bound = verifyExperimentArtifacts(input, authority);
  const componentDeltas = calculateComponentDeltas(bound.evaluations, bound.privateMatrix);
  return { optimizedPreferenceRate: preferenceRate(bound), criticalErrorDelta: criticalDelta(bound), taskCompletionDelta: componentDeltas.taskCompletion, componentDeltas, categoryTrends: categoryTrends(bound), decision: decideBoundOutcome(bound, componentDeltas) };
}
```

Decision rules remain stop on optimized hard regression, expand only at >=0.65 with positive task completion, at least three positive categories, and no core component regression, otherwise revise.

- [ ] **Step 5: Run RED/GREEN decision fixtures**

Run:

```powershell
npm.cmd run verify:visual-pilot-evaluator
npm.cmd run verify:visual-pilot-experiment
git diff --check
```

Expected: signed expand/revise/stop fixtures pass; every damaged binding or digest fails by exact code.

- [ ] **Step 6: Commit**

```powershell
git add server/visualOntology/pilotEvaluator.js server/visualOntology/pilotExperiment.js server/scripts/verifyVisualPilotEvaluator.js server/scripts/verifyVisualPilotExperiment.js
git commit -m "feat: bind signed visual experiment artifacts"
```

---

### Task 6: HMAC-backed Offline Runner and Human Gates

**Files:**
- Modify: `server/scripts/runVisualOntologyPilot.js`
- Modify: `docs/quality/visual-ontology-pilot-runbook.md`
- Modify: `server/scripts/verifyVisualPilotExperiment.js`
- Modify: `docs/superpowers/plans/2026-08-01-temu-visual-ontology-pilot.md`

**Interfaces:**
- `prepare --manifest <path> --out <dir>` reads manifest bundle with assignments and Gate 1 review, then writes a signed prepared manifest.
- `agreement --left <path> --right <path> --approval <path> --out <path>` reads raw v2 batches, writes both signed batch artifacts plus the signed Gate 2 agreement/adjudication artifact.
- `compile --task <path> --out <dir>` verifies signed parents and writes 6–12 baseline/optimized execution-package pairs.
- `report --public-matrix <path> --private-matrix <path> --ratings <path> --evaluations <path> --out <path>` signs validated evaluator/rater drafts, verifies all bindings, and writes signed evaluation/ratings artifacts plus the outcome.

- [ ] **Step 1: Add fail-closed CLI RED checks**

Spawn each approval-producing command with no HMAC environment and expect `VISUAL_ARTIFACT_KEY_REQUIRED`. Add wrong key id, bad signature, unsigned legacy, malformed review, and secret-output scan cases.

- [ ] **Step 2: Load one authority at the CLI boundary**

`main` creates the authority from the injected `options.authority` in tests or environment in CLI use. Domain functions receive the authority explicitly. No module reads the secret independently.

```js
const authority = options?.authority || createArtifactAuthorityFromEnv(options?.env || process.env);
return execute(command, flags, { ...options, authority });
```

- [ ] **Step 3: Implement signed prepare and agreement phases**

Prepare validates the complete real envelope and signs the prepared artifact. Agreement reads two raw `visual-annotation-batch-v2` payloads, validates them against the signed prepared manifest, signs each immutable annotation-batch artifact using Gate 2 authority metadata, computes comparison from those signed artifacts, and signs the adjudicated output.

- [ ] **Step 4: Implement signed 6–12-task compilation**

Verify the signed task batch and every parent. For each task, build baseline and optimized inputs, deep-compare after removing only the signed pack, call production `compilePromptItem`, and emit execution packages, fingerprints, actual versions, and artifact hashes. Build and emit the signed public/private matrix pair for the task batch’s candidate slots. Reject category/slot/sample mismatches.

- [ ] **Step 5: Implement bound report phase**

Require signed public/private matrices plus raw evaluator and rater drafts. Validate and sign every evaluation vector and the ratings batch at the report boundary, then verify the full chain. Never accept rater self-reported metrics. Output signed evaluation/ratings artifacts, outcome, component deltas, category trends, evidence/failure refs, input artifact digests, and decision. Do not place the private mapping in the public report, or output the HMAC key or raw secret-bearing environment.

- [ ] **Step 6: Update the runbook and legacy Task 13 contract**

Document key setup without printing values, unsigned-draft migration, exact CLI inputs, artifact custody, four human gates, 30–60 images, 35–70 fields per image, no-pattern controls, and separate paid-call approval. Update the old Task 13 plan examples so they no longer describe unsigned v1 JSON.

- [ ] **Step 7: Run the offline spawned pipeline**

The verifier creates 30 synthetic real-envelope samples, two annotation batches, six tasks across cosmetics/home/electronics, signed matrices/evaluations/ratings, and runs all four CLI phases with a process-scoped test key.

Run:

```powershell
npm.cmd run visual-pilot -- --help
npm.cmd run verify:visual-pilot-experiment
npm.cmd run encoding:check
git diff --check
```

- [ ] **Step 8: Commit**

```powershell
git add docs/quality/visual-ontology-pilot-runbook.md docs/superpowers/plans/2026-08-01-temu-visual-ontology-pilot.md server/scripts/runVisualOntologyPilot.js server/scripts/verifyVisualPilotExperiment.js
git commit -m "feat: run signed visual ontology pilot offline"
```

---

### Task 7: Adversarial Aggregate and Task 13 Readiness Gate

**Files:**
- Create: `server/scripts/verifyVisualOntologyV2Integration.js`
- Modify: `server/scripts/verifyVisualOntologyPilot.js`
- Modify: `package.json`
- Modify: `docs/superpowers/specs/2026-08-04-temu-visual-ontology-v0.2-hardening-design.md` only if implementation names changed during reviewed tasks.

**Interfaces:**
- Adds `verify:visual-ontology-v2-integration`.
- Adds the authority and signed-artifact commands to the aggregate before the v2 integration command.
- Produces one offline Task 13 readiness report with artifact-chain and adversarial results.

- [ ] **Step 1: Build the production-API adversarial verifier**

Import only production modules. Construct the full signed chain with the test authority and verify:

- self-authored/rehashed approval fails;
- wrong key/type/parent fails;
- all supported applicability contexts are 35–70;
- paired annotation context mismatch fails;
- undersized/fabricated signed manifest fails;
- split component leakage fails;
- invented pattern card fails;
- task/sample category mismatch fails;
- swapped public/private matrices fail;
- tampered evaluation/rating digest fails;
- baseline/optimized differences beyond the pack fail;
- valid 30-image, 12-listing, 4-category, 6-task chain succeeds without network or providers.

- [ ] **Step 2: Update the aggregate order**

Aggregate command order must include the existing focused commands plus:

```js
"verify:visual-artifact-authority",
"verify:visual-signed-artifacts",
"verify:visual-ontology-v2-integration"
```

Fail on spawn errors, signals, nonzero status, stderr, or non-JSON success output.

Define internal `failAggregate(command, result)` to emit one JSON error containing the command, spawn error message, signal, status, stdout, and stderr before exiting nonzero.

```js
for (const command of commands) {
  const executable = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(executable, ["run", command], { encoding: "utf8", shell: process.platform === "win32" });
  if (result.error || result.signal || result.status !== 0 || result.stderr) failAggregate(command, result);
  results.push({ command, output: JSON.parse(result.stdout) });
}
```

- [ ] **Step 3: Run focused and prompt regression verification**

Run:

```powershell
npm.cmd run verify:visual-ontology-pilot
npm.cmd run verify:prompt-compiler
npm.cmd run verify:prompt-golden-set
npm.cmd run verify:prompt-slot-skills
npm.cmd run verify:prompt-suite-diversity
npm.cmd run encoding:check
```

Expected: all exit 0; golden fact coverage remains 1, unauthorized claim rate 0, deterministic recompilation 1.

- [ ] **Step 4: Run full repository verification**

```powershell
$env:DATABASE_URL='postgresql://frame:frame_dev_password@127.0.0.1:5432/frame'
npm.cmd run verify
```

Expected: exit 0 with the v2 aggregate included exactly once.

- [ ] **Step 5: Inspect scope and secret leakage**

Run:

```powershell
git status --short
git diff --check
git diff --stat
rg -n "VISUAL_PILOT_APPROVAL_SECRET|0123456789abcdef" . --glob '!server/scripts/verify*.js' --glob '!docs/superpowers/**'
```

Expected: no key value in production artifacts, logs, fixtures, or reports; only plan files are in scope; `package-lock.json` remains unstaged.

- [ ] **Step 6: Commit**

```powershell
git add package.json server/scripts/verifyVisualOntologyPilot.js server/scripts/verifyVisualOntologyV2Integration.js
git commit -m "test: gate signed visual pilot v0.2 readiness"
```

- [ ] **Step 7: Run final broad review**

Generate a review package from this plan’s merge base through HEAD. The reviewer must triage every original residual finding and the HMAC secret/key-management boundary. Any Critical or Important finding keeps Task 13 blocked.

---

## Execution Boundary

Tasks 1–7 are offline implementation and verification. Task 13 real samples and paid generation remain outside this plan. After the final broad review is clean, request separate user approval for:

1. the real 30–60-image manifest and rights decisions;
2. the 6–12 real task batch;
3. every paid provider generation call.
