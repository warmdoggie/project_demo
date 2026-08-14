# Owner-Led AI Visual Research Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the owner turn 1–60 curated images into an owner-approved, evidence-linked visual knowledge snapshot and generation constraints without completing per-image annotation fields.

**Architecture:** Add a separate `visualResearch` domain beside the formal annotation domain. Reuse prepared visual-annotation samples, reference assets, the configured visual-analyzer role, ontology validation, artifact authority, and prompt rendering, while persisting resumable machine observations, cross-image synthesis, and owner rule decisions in focused services. Keep the existing A/B annotation and adjudication path unchanged and expose ontology details only as an optional inspector.

**Tech Stack:** Node.js 22, Express 5, PostgreSQL/JSON storage repository, existing OpenAI-compatible visual analyzer, existing visual ontology and signed-artifact helpers, browser-native JavaScript UI, custom Node verification scripts.

## Global Constraints

- The default owner workflow requires no per-image or per-field confirmation.
- A one-image smoke call and the remaining analysis batch require separate explicit approvals with exact provider, model, call count, and estimated cost.
- Analysis approval never authorizes a generation call.
- Every proposed rule cites resolvable supporting images and internal observation fields; unsupported business-causality claims fail validation.
- Owner edits preserve the machine original, rationale, actor, and timestamp.
- Only accepted rules enter the published snapshot and generation constraints.
- Formal A/B annotation, adjudication, and signed resolved-annotation behavior remain available and unchanged.
- Automated verification uses injected fake transports and performs zero paid calls.
- Provider credentials, authorization headers, private object URLs, and unrestricted raw responses are never persisted or returned.

## File map

- Create `server/agents/visualResearchObservationAdapter.js`: build and validate one-image ontology observation requests.
- Create `server/visualResearch/observationSchema.js`: validate internal observation records and sanitized model metadata.
- Create `server/visualResearch/synthesisSchema.js`: validate evidence-linked rule proposals and owner decisions.
- Create `server/visualResearch/synthesizer.js`: derive deterministic cross-image summaries from observations through an injected synthesis model.
- Create `server/services/visualResearchService.js`: research-run lifecycle, approvals, claims, decisions, and publication.
- Create `server/services/visualResearchRunner.js`: sequential, resumable observation and synthesis execution.
- Create `server/visualResearch/constraintAdapter.js`: compile accepted owner rules into a signed research constraint pack consumable by prompt rendering.
- Create `server/routes/visualResearch.js`: owner/admin HTTP endpoints.
- Create `visualResearchWorkspace.js`: owner-facing four-stage controller and renderer.
- Modify `server/repositories/jsonRepository.js`: add normalized research collections.
- Modify `server/index.js`: mount routes and recover interrupted runs.
- Modify `index.html`, `app.js`, and `styles.css`: expose **AI 视觉研究** and keep strict annotation separate.
- Modify `server/visualOntology/promptConstraintAdapter.js`: accept verified research packs through an explicit validator branch.
- Modify `package.json`: register focused and aggregate verification commands.
- Modify `docs/quality/visual-annotation-workbench-runbook.md`: document owner research and preserve strict-mode instructions.

---

### Task 1: Define and validate internal machine observations

**Files:**
- Create: `server/visualResearch/observationSchema.js`
- Create: `server/scripts/verifyVisualResearchObservation.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: `validateAnnotationRecord({ sampleId, ontologyVersion, values }, context)` and ontology-selected fields.
- Produces: `validateVisualResearchObservation(input, { sampleId, context, modelMeta }) -> VisualResearchObservation` and `sanitizeVisualResearchModelMeta(meta) -> SanitizedModelMeta`.

- [ ] **Step 1: Write the failing schema verification**

Create `verifyVisualResearchObservation.js` with one valid 66-field fixture obtained from `selectApplicableFields(context)` and assertions that missing, duplicate, extra, invalid-value, invalid-evidence, private-URL, and causal-claim inputs fail:

```js
const assert = require("node:assert/strict");
const { selectApplicableFields, validateAnnotationRecord } = require("../visualOntology/annotationSchema");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { validateVisualResearchObservation } = require("../visualResearch/observationSchema");

const context = { category: "face", slotId: "hero", hasCopy: true, hasPerson: true, hasProps: false, isSuite: true, isComparison: false, isSkuSeries: false };
const fields = selectApplicableFields(context);
const values = fields.map((field) => ({ fieldId: field.fieldId, state: "unknown", value: null, confidence: 0, evidenceRegions: [] }));
const observation = validateVisualResearchObservation({
  schemaVersion: "visual-research-observation-v1",
  sampleId: "sample-1",
  ontologyVersion: VISUAL_ONTOLOGY_VERSION,
  openDescription: "A centered cosmetics hero image.",
  values,
  anomalies: [],
  modelMeta: { provider: "mock", requestedModel: "vision-test", resolvedModel: "vision-test", latencyMs: 12, usage: { totalTokens: 10 } }
}, { sampleId: "sample-1", context });
assert.equal(observation.values.length, fields.length);
assert.deepEqual(validateAnnotationRecord(observation, context).values, observation.values);
```

- [ ] **Step 2: Run the verification and confirm the missing-module failure**

Run: `node server/scripts/verifyVisualResearchObservation.js`

Expected: FAIL with `Cannot find module '../visualResearch/observationSchema'`.

- [ ] **Step 3: Implement the minimal observation schema**

Validate exact root keys, a non-empty open description, the complete applicable field set, normalized evidence coordinates, and anomaly entries shaped as `{ code, fieldId|null, note }`. Sanitize model metadata to `{ provider, requestedModel, resolvedModel, latencyMs, usage, repaired }`; reject keys containing `apiKey`, `authorization`, `rawResponse`, `privateUrl`, or `session`.

- [ ] **Step 4: Run focused and existing ontology verification**

Run: `node server/scripts/verifyVisualResearchObservation.js`

Run: `npm.cmd run verify:visual-annotation-schema`

Expected: both exit `0`; the focused script reports the valid observation field count and rejected mutation count.

- [ ] **Step 5: Commit the schema boundary**

```powershell
git add package.json server/visualResearch/observationSchema.js server/scripts/verifyVisualResearchObservation.js
git commit -m "feat: validate visual research observations"
```

---

### Task 2: Add the real vision observation adapter

**Files:**
- Create: `server/agents/visualResearchObservationAdapter.js`
- Create: `server/scripts/verifyVisualResearchObservationAdapter.js`
- Modify: `server/agents/promptVisualAnalyzer.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: reference-asset image content, sample context, `selectApplicableFields(context)`, and an injected `requestVisionContract` transport.
- Produces: `analyzeVisualResearchImage({ sample, asset, context, providerConfig }) -> Promise<VisualResearchObservation>` and `createVisualResearchObservationAdapter({ requestVisionContract, clock })`.

- [ ] **Step 1: Write a failing adapter verification with a fake transport**

Assert that the request contains one image block, exact ontology field definitions and allowed values, direct-observation instructions, normalized evidence instructions, and a ban on commercial-causality claims. Return a complete fake response and verify it passes Task 1 validation. Return one missing field and verify `VISUAL_RESEARCH_OBSERVATION_INVALID`.

```js
const adapter = createVisualResearchObservationAdapter({
  requestVisionContract: async (request) => {
    captured = request;
    return { data: validModelPayload, meta: { provider: "mock", requestedModel: "vision-test", resolvedModel: "vision-test", latencyMs: 9, usage: { totalTokens: 12 } } };
  },
  clock: () => new Date("2026-08-14T00:00:00.000Z")
});
const result = await adapter.analyzeVisualResearchImage({ sample, asset, context, providerConfig: { provider: "mock", model: "vision-test" } });
assert.equal(captured.assets.length, 1);
assert.equal(captured.task.fields.length, selectApplicableFields(context).length);
assert.equal(result.schemaVersion, "visual-research-observation-v1");
```

- [ ] **Step 2: Run and confirm the missing-adapter failure**

Run: `node server/scripts/verifyVisualResearchObservationAdapter.js`

Expected: FAIL because `visualResearchObservationAdapter.js` does not exist.

- [ ] **Step 3: Implement the adapter and analyzer entry point**

Add `analyzeResearchImage(input)` to `promptVisualAnalyzer.js`. For provider `mock`, use an injected deterministic analyzer in tests. For configured providers, delegate through the same OpenAI-compatible image transport already used by product/style analysis; do not duplicate endpoint, proxy, or secret-handling logic.

- [ ] **Step 4: Verify adapter and existing visual analyzer behavior**

Run: `node server/scripts/verifyVisualResearchObservationAdapter.js`

Run: `npm.cmd run verify:prompt-visual-provider`

Expected: both exit `0`, and the fake transport records exactly one call.

- [ ] **Step 5: Commit the adapter**

```powershell
git add package.json server/agents/promptVisualAnalyzer.js server/agents/visualResearchObservationAdapter.js server/scripts/verifyVisualResearchObservationAdapter.js
git commit -m "feat: analyze visual research images"
```

---

### Task 3: Persist resumable owner research runs

**Files:**
- Create: `server/services/visualResearchService.js`
- Create: `server/scripts/verifyVisualResearchService.js`
- Modify: `server/repositories/jsonRepository.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: prepared visual-annotation project/sample/reference-asset records and authenticated owner/admin actors.
- Produces: `createVisualResearchService(deps)` with `createRun`, `approveSmoke`, `approveRemaining`, `claimNextObservation`, `completeObservation`, `failObservation`, `retryObservation`, `excludeObservation`, `saveSynthesis`, `recordRuleDecision`, `publishKnowledge`, `getRunInternal`, and `getRunPublic`.

- [ ] **Step 1: Write failing lifecycle tests against an in-memory database**

Use three samples, deterministic IDs, and a fixed clock. Assert owner/admin access, one active run per project/manifest/model contract, exact one-sample smoke approval, separate remaining approval, five-minute claim leases, stale-claim rejection, individual retry, exclusion denominator, and idempotent repeated approvals.

```js
const service = createVisualResearchService({
  readDatabase: async () => db,
  updateDatabase: async (updater) => { db = await updater(db); return db; },
  createId: (prefix) => `${prefix}-${++sequence}`,
  clock: () => new Date(now),
  projectService
});
const run = await service.createRun({ projectId: "project-1", researchQuestion: "Extract reusable hero rules", actor: owner });
await service.approveSmoke({ runId: run.id, confirm: true, actor: owner });
const first = await service.claimNextObservation(run.id);
assert.equal(first.sampleId, "sample-1");
await assert.rejects(() => service.approveRemaining({ runId: run.id, confirm: true, actor: owner }), { code: "VISUAL_RESEARCH_SMOKE_NOT_READY" });
```

- [ ] **Step 2: Run and verify the missing-service failure**

Run: `node server/scripts/verifyVisualResearchService.js`

Expected: FAIL because the service and research collections do not exist.

- [ ] **Step 3: Add normalized collections and the minimal lifecycle**

Add `visualResearchRuns: []` and `visualResearchKnowledgeSnapshots: []` to `emptyDatabase` and `normalizeDatabase`. Store per-sample states `waiting`, `pending`, `running`, `ready`, `failed`, or `excluded`; preserve validated observations only in `ready` state. Public projections expose image counts, sanitized failure categories, approvals, model metadata, synthesis, and decisions but never raw asset storage keys or private URLs.

- [ ] **Step 4: Verify storage and concurrency behavior**

Run: `node server/scripts/verifyVisualResearchService.js`

Run: `npm.cmd run verify:postgres`

Expected: both exit `0`; repeated claim attempts cannot own the same sample concurrently.

- [ ] **Step 5: Commit persisted lifecycle support**

```powershell
git add package.json server/repositories/jsonRepository.js server/services/visualResearchService.js server/scripts/verifyVisualResearchService.js
git commit -m "feat: persist owner visual research runs"
```

---

### Task 4: Synthesize evidence-linked cross-image rules

**Files:**
- Create: `server/visualResearch/synthesisSchema.js`
- Create: `server/visualResearch/synthesizer.js`
- Create: `server/scripts/verifyVisualResearchSynthesis.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: ready observations, excluded/failed denominators, sample metadata, and an injected structured-text synthesis transport.
- Produces: `synthesizeVisualResearch({ run, samples, observations }) -> Promise<VisualResearchSynthesis>` and `validateVisualResearchSynthesis(input, evidenceIndex)`.

- [ ] **Step 1: Write failing synthesis and adversarial evidence tests**

Use six observations covering hero/detail slots and require the output shape below:

```js
const synthesis = {
  schemaVersion: "visual-research-synthesis-v1",
  summary: "The curated set favors centered hero compositions and restrained props.",
  clusters: [{ id: "cluster-hero-centered", label: "Centered hero", sampleIds: ["s1", "s2", "s3"] }],
  outliers: [{ sampleId: "s6", note: "Uses a scene background instead of a solid studio background." }],
  rules: [{
    ruleId: "rule-hero-centered",
    section: "compositionTargets",
    statement: "For face hero images, keep the primary face and product centrally dominant.",
    appliesTo: { categories: ["face"], slots: ["hero"] },
    supportingEvidence: [{ sampleId: "s1", fieldIds: ["D03.F017"] }, { sampleId: "s2", fieldIds: ["D03.F017"] }],
    contradictingEvidence: [{ sampleId: "s6", fieldIds: ["D03.F017"] }],
    confidence: 0.86,
    evidenceStrength: "curated_correlation",
    rationale: "Five of six hero images use central dominance."
  }]
};
```

Reject missing sample/field references, duplicate rule IDs, unsupported sections, confidence outside `0..1`, empty support, and `verified_performance` without a business-evidence reference.

- [ ] **Step 2: Run and confirm the missing-synthesizer failure**

Run: `node server/scripts/verifyVisualResearchSynthesis.js`

Expected: FAIL because synthesis modules do not exist.

- [ ] **Step 3: Implement schema validation and one synthesis-model call**

Build a compact evidence index from sanitized observations, pass only sample IDs, metadata, open descriptions, field values, and evidence coordinates to the synthesizer, and validate every returned citation against that index. Preserve failed and excluded image counts in `denominators`. Do not pass private image URLs to the text synthesis call.

- [ ] **Step 4: Verify deterministic validation and mutation rejection**

Run: `node server/scripts/verifyVisualResearchSynthesis.js`

Expected: exit `0` with six samples, one accepted fixture rule, and all evidence/causality mutations rejected.

- [ ] **Step 5: Commit synthesis support**

```powershell
git add package.json server/visualResearch/synthesisSchema.js server/visualResearch/synthesizer.js server/scripts/verifyVisualResearchSynthesis.js
git commit -m "feat: synthesize evidence-linked visual rules"
```

---

### Task 5: Run observations and synthesis with restart recovery

**Files:**
- Create: `server/services/visualResearchRunner.js`
- Create: `server/scripts/verifyVisualResearchRunner.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 2 adapter, Task 3 service claims, Task 4 synthesizer, and reference-asset content resolution.
- Produces: `createVisualResearchRunner(deps)` with `wake(runId)` and `recoverInterruptedRuns()`.

- [ ] **Step 1: Write failing sequential-runner tests**

Inject three claims where the second analysis fails once. Assert maximum concurrency is one per run, the first result survives, only the failed sample is retried, synthesis waits until no sample is pending/running, and a run waiting for remaining approval never advances beyond smoke.

```js
let active = 0;
let maxActive = 0;
const analyze = async ({ sample }) => {
  active += 1;
  maxActive = Math.max(maxActive, active);
  try {
    if (sample.id === "sample-2" && attempts++ === 0) throw Object.assign(new Error("upstream body"), { category: "invalid_response" });
    return observationFor(sample.id);
  } finally { active -= 1; }
};
await runner.wake("run-1");
assert.equal(maxActive, 1);
assert.equal(failures[0].failure.category, "invalid_response");
assert.equal(JSON.stringify(failures).includes("upstream body"), false);
```

- [ ] **Step 2: Run and verify the missing-runner failure**

Run: `node server/scripts/verifyVisualResearchRunner.js`

Expected: FAIL because `visualResearchRunner.js` does not exist.

- [ ] **Step 3: Implement deduplicated wake loops and startup recovery**

Keep one in-flight promise per run. Resolve asset bytes through the existing private reference-asset service, call the observation adapter, and store only validated outputs. Sanitize failures to `{ category, retryable }`. After observations reach a terminal state, synthesize once against the current observation digest and save the validated synthesis. Mount startup recovery after database readiness; recovery resumes approved pending/expired work but never creates a provider approval.

- [ ] **Step 4: Verify runner, storage claims, and zero real calls**

Run: `node server/scripts/verifyVisualResearchRunner.js`

Run: `npm.cmd run verify:visual-annotation-postgres-concurrency`

Expected: both exit `0`; fake transport call count equals the expected analyzed sample count.

- [ ] **Step 5: Commit the runner**

```powershell
git add package.json server/index.js server/services/visualResearchRunner.js server/scripts/verifyVisualResearchRunner.js
git commit -m "feat: run resumable visual research analysis"
```

---

### Task 6: Publish owner decisions and compile research constraints

**Files:**
- Create: `server/visualResearch/constraintAdapter.js`
- Create: `server/scripts/verifyVisualResearchKnowledge.js`
- Modify: `server/services/visualResearchService.js`
- Modify: `server/visualOntology/promptConstraintAdapter.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: a validated synthesis, decisions shaped as `{ ruleId, decision: "accepted"|"edited"|"rejected"|"uncertain", editedStatement?, rationale? }`, artifact authority, and a generation task scope.
- Produces: `publishKnowledge({ runId, actor }) -> SignedVisualResearchKnowledgeV1`, `compileResearchConstraintPack({ knowledgeArtifact, task, authority }) -> SignedVisualResearchConstraintPackV1`, and prompt-render verification context.

- [ ] **Step 1: Write failing owner-decision and pack-compilation tests**

Assert accepted rules are copied, edited rules preserve `machineStatement`, rejected/uncertain rules remain in audit data but not the compiled pack, publishing rejects undecided rules only when they are marked critical, and task category/slot scope filters rules correctly. Render the signed pack through `renderVisualConstraintSections` and assert the accepted/edited text appears while rejected text does not.

- [ ] **Step 2: Run and confirm missing research-pack support**

Run: `node server/scripts/verifyVisualResearchKnowledge.js`

Expected: FAIL because research publication and constraint compilation do not exist.

- [ ] **Step 3: Implement immutable decisions and signed artifacts**

Use existing artifact authority helpers with new artifact types `signed-visual-research-knowledge-v1` and `signed-visual-research-constraint-pack-v1`. Bind the knowledge payload to manifest digest, observation batch digest, synthesis digest, owner ID, and decision timestamp. Pack sections must use the existing names `identityLocks`, `requiredVisuals`, `compositionTargets`, `styleDirections`, `copyRules`, `negativeConstraints`, `evaluationRules`, and `manualReviewTriggers`.

- [ ] **Step 4: Add an explicit prompt-render validator branch**

Update `renderVisualConstraintSections` to dispatch by signed artifact type: existing strict packs continue through `validateVisualConstraintPack`; research packs go through `validateResearchConstraintPack`. Do not weaken or broaden the strict validator.

- [ ] **Step 5: Verify knowledge, compiler, and prompt regressions**

Run: `node server/scripts/verifyVisualResearchKnowledge.js`

Run: `npm.cmd run verify:visual-constraint-compiler`

Run: `npm.cmd run verify:prompt-visual-constraints`

Expected: all exit `0`; existing strict signed packs render unchanged.

- [ ] **Step 6: Commit publication and constraint integration**

```powershell
git add package.json server/services/visualResearchService.js server/visualResearch/constraintAdapter.js server/visualOntology/promptConstraintAdapter.js server/scripts/verifyVisualResearchKnowledge.js
git commit -m "feat: publish owner visual research constraints"
```

---

### Task 7: Expose owner research HTTP endpoints

**Files:**
- Create: `server/routes/visualResearch.js`
- Create: `server/scripts/verifyVisualResearchHttp.js`
- Modify: `server/index.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 3 service and Task 5 runner.
- Produces routes under `/api/visual-research`:
  - `POST /runs`
  - `GET /runs/:runId`
  - `POST /runs/:runId/smoke`
  - `POST /runs/:runId/approve-remaining`
  - `POST /runs/:runId/samples/:sampleId/retry`
  - `POST /runs/:runId/samples/:sampleId/exclude`
  - `PUT /runs/:runId/rules/:ruleId/decision`
  - `POST /runs/:runId/publish`
  - `POST /runs/:runId/compile-preview`

- [ ] **Step 1: Write failing authorization, approval, and sanitization tests**

Mount the router factory in a small Express app. Assert anonymous `401`, non-owner/non-admin `403`, owner success, exact `confirm: true` requirements, `202` for asynchronous wake actions, sanitized GET projections, immutable published decisions, and a separate `GENERATION_APPROVAL_REQUIRED` response from compile preview rather than any generation call.

- [ ] **Step 2: Run and confirm endpoint failures**

Run: `node server/scripts/verifyVisualResearchHttp.js`

Expected: FAIL with missing router or `404` routes.

- [ ] **Step 3: Implement the focused router and mount it**

Use existing authentication middleware and project-role checks. `POST /smoke`, `/approve-remaining`, and `/retry` call `runner.wake(runId)` without awaiting provider completion. Public responses include provider/model, counts, sanitized usage/latency, synthesis, citations by sample ID, decisions, and snapshot digests; exclude asset storage keys, signatures not needed by the UI, raw provider output, and secrets.

- [ ] **Step 4: Verify HTTP and security regressions**

Run: `node server/scripts/verifyVisualResearchHttp.js`

Run: `npm.cmd run verify:development-security`

Expected: both exit `0` with no external requests.

- [ ] **Step 5: Commit the HTTP boundary**

```powershell
git add package.json server/index.js server/routes/visualResearch.js server/scripts/verifyVisualResearchHttp.js
git commit -m "feat: expose owner visual research API"
```

---

### Task 8: Replace the default annotation experience with AI visual research

**Files:**
- Create: `visualResearchWorkspace.js`
- Create: `server/scripts/verifyVisualResearchUi.js`
- Modify: `index.html`
- Modify: `app.js`
- Modify: `styles.css`
- Modify: `visualAnnotationWorkspace.js`
- Modify: `package.json`

**Interfaces:**
- Consumes: Task 7 HTTP projections and existing app navigation/controller conventions.
- Produces: `createVisualResearchWorkspace(options)` with `show`, `hide`, `loadRun`, `destroy`, and four owner stages: image set, AI analysis, rule summary, application validation.

- [ ] **Step 1: Write a failing DOM-controller verification**

Use the existing fake-root pattern and assert:

```js
assert.match(navigationHtml, /AI 视觉研究/);
assert.match(workspaceHtml, /图片集/);
assert.match(workspaceHtml, /AI 分析/);
assert.match(workspaceHtml, /规律总结/);
assert.match(workspaceHtml, /应用验证/);
assert.doesNotMatch(workspaceHtml, /D01\.F001/);
root.dispatch("click", eventTarget("[data-visual-research-smoke]"));
assert.deepEqual(requests.at(-1).options.body, { confirm: true });
root.dispatch("click", eventTarget('[data-rule-decision="accepted"]'));
assert.match(requests.at(-1).path, /\/rules\/rule-hero-centered\/decision$/);
```

Also assert evidence thumbnails, support/contradiction counts, accept/edit/reject/uncertain actions, optional **查看分析细节**, exact remaining-call confirmation, retry/exclude controls, publish blocking messages, and the separate generation approval boundary.

- [ ] **Step 2: Run and confirm the missing-workspace failure**

Run: `node server/scripts/verifyVisualResearchUi.js`

Expected: FAIL because `visualResearchWorkspace.js` and the new navigation entry do not exist.

- [ ] **Step 3: Implement the four-stage owner workspace**

Keep state isolated from `visualAnnotationWorkspace`. Poll only while observation or synthesis work is active and stop on hide/destroy. Rule cards display plain Chinese, applicability, confidence, supporting and contradicting thumbnails, sample counts, and machine rationale. The edit action requires a non-empty statement and records an optional rationale. The ontology inspector is collapsed by default and read-only.

- [ ] **Step 4: Preserve strict annotation as a secondary entry**

Rename the current owner-visible navigation entry to **AI 视觉研究** and add **严格标注模式** only for admins. Do not delete or rewrite existing annotation controller logic. Remove per-field annotation language from the default research page only.

- [ ] **Step 5: Add focused responsive styles**

Add `.visual-research-*` selectors for stage tabs, analysis progress, rule cards, evidence thumbnails, decision states, confidence, and mobile stacking. Do not reformat unrelated selectors.

- [ ] **Step 6: Verify UI and existing annotation regressions**

Run: `node server/scripts/verifyVisualResearchUi.js`

Run: `npm.cmd run verify:visual-annotation-ui`

Run: `npm.cmd run verify:visual-annotation-admin-ui`

Run: `npm.cmd run verify:visual-annotation-interaction`

Expected: all exit `0`; default owner flow contains no required field-confirmation interaction.

- [ ] **Step 7: Commit the owner experience**

```powershell
git add package.json index.html app.js styles.css visualAnnotationWorkspace.js visualResearchWorkspace.js server/scripts/verifyVisualResearchUi.js
git commit -m "feat: add owner AI visual research workspace"
```

---

### Task 9: Document operations and run the complete gate

**Files:**
- Modify: `docs/quality/visual-annotation-workbench-runbook.md`
- Modify: `package.json`

**Interfaces:**
- Consumes: all focused verification commands.
- Produces: `verify:visual-research` and an operator-safe owner workflow.

- [ ] **Step 1: Register the aggregate verification command**

Add:

```json
"verify:visual-research": "node server/scripts/verifyVisualResearchObservation.js && node server/scripts/verifyVisualResearchObservationAdapter.js && node server/scripts/verifyVisualResearchService.js && node server/scripts/verifyVisualResearchSynthesis.js && node server/scripts/verifyVisualResearchRunner.js && node server/scripts/verifyVisualResearchKnowledge.js && node server/scripts/verifyVisualResearchHttp.js && node server/scripts/verifyVisualResearchUi.js"
```

Insert it into the main `verify` chain immediately before `verify:visual-annotation-workbench`.

- [ ] **Step 2: Update the runbook with exact owner and strict workflows**

Document curated image input, smoke approval, remaining-batch approval, retry/exclude behavior, rule review, publication, constraint preview, the separate generation approval, and the admin-only strict annotation route. State that AI research with owner review is not inter-annotator agreement and does not prove commercial causality.

- [ ] **Step 3: Run the focused aggregate gate**

Run: `npm.cmd run verify:visual-research`

Expected: exit `0`; every analyzer uses fake transports and reports zero real provider calls.

- [ ] **Step 4: Run visual ontology, annotation, prompt, security, and encoding regressions**

Run: `npm.cmd run verify:visual-ontology-pilot`

Run: `npm.cmd run verify:visual-annotation-workbench`

Run: `npm.cmd run verify:development-security`

Run: `npm.cmd run encoding:check`

Expected: all four exit `0` with no failures.

- [ ] **Step 5: Inspect the final diff and secret surface**

Run: `git diff --check HEAD~9..HEAD`

Run: `rg -n "apiKey|Authorization|rawResponse|privateUrl|sessionId" server/visualResearch server/services/visualResearchService.js server/services/visualResearchRunner.js server/routes/visualResearch.js visualResearchWorkspace.js`

Expected: `git diff --check` exits `0`; matches are validation/rejection code or test fixtures only, never literal credentials, private URLs, or persisted raw responses.

- [ ] **Step 6: Commit documentation and aggregate verification**

```powershell
git add package.json docs/quality/visual-annotation-workbench-runbook.md
git commit -m "docs: explain owner visual research workflow"
```

---

### Task 10: Run one separately approved real smoke analysis

**Files:**
- No source files change.

**Interfaces:**
- Consumes: one non-sensitive curated image, configured `visual_analyzer` role, and authenticated owner session.
- Produces: one sanitized observation result with provider, resolved model, latency, available usage, schema validity, and either success or a sanitized failure category.

- [ ] **Step 1: Ask for approval immediately before the paid call**

Request approval for exactly one real analysis call. Earlier design or implementation approval does not authorize this provider call.

- [ ] **Step 2: Check readiness without exposing configuration secrets**

Run a small Node command that prints only `{ readiness, provider, model }` from `getPromptRoleReadiness("visual_analyzer")` and `getPromptRoleConfig("visual_analyzer")`.

Expected: readiness is `READY`; output contains no base URL, key, proxy, or header.

- [ ] **Step 3: Trigger exactly one smoke analysis through the owner UI**

Select **分析 1 张样图** and approve the one-call warning. Do not approve the remaining batch.

- [ ] **Step 4: Record sanitized evidence and stop at the batch boundary**

Verify the observation has the complete applicable field set, model metadata, latency, and no restricted material. Present the exact remaining image count and estimated calls/cost, then wait for a new explicit approval before processing them.
