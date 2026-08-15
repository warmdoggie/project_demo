# Owner Visual Research Production Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make owner-led AI visual research production-safe with exact server-owned paid-call approvals, durable cross-process synthesis, evidence-grounded synthesis, and a real signed constraint preview while making zero real provider or generation calls during implementation and verification.

**Architecture:** Add one pure server-owned quote/contract module, extend the existing visual-research service with atomic quote consumption and synthesis leases, and keep the runner as an executor of persisted claims. Enrich the safe synthesis payload from existing ontology metadata, compile previews from the stored signed knowledge artifact, and expose only sanitized projections through the existing route and four-stage UI.

**Tech Stack:** Node.js CommonJS, Express, existing JSON/PostgreSQL repositories, existing artifact authority and visual ontology modules, DOM-based focused verifiers, in-app browser acceptance.

## Global Constraints

- No implementation or verification step may make a real visual analysis, synthesis, or generation call; every provider transport is injected and fake.
- The client may not choose or override provider, model, price, provider URL, or credentials.
- A provider operation starts only after the owner confirms the exact unexpired server quote digest that covers that operation.
- Smoke covers one observation; completion covers remaining observations plus one synthesis, including a one-image run with zero remaining observations and one synthesis.
- Additional observation or synthesis attempts require unused confirmed allowance or a new retry quote.
- Claiming paid work atomically consumes one allowance; two processes cannot consume or execute it twice.
- Only the owner may confirm paid work, decide rules, publish knowledge, or request generation; administrators retain read/operational recovery access only.
- Synthesis completion/failure requires a live persisted claim ID, observation digest, and provider-contract digest.
- Startup recovery runs in the background and never creates or confirms a quote.
- Unresolved `verified_performance` evidence is downgraded to `curated_correlation`; curated images alone never prove CTR, conversion, GMV, or causality.
- Constraint preview compiles and verifies a signed pack but returns `generationApprovalRequired: true` and makes zero generation calls.
- Preserve the existing strict-annotation workflow and the 1280px desktop, 900px two-column, and 760px single-column layouts.
- The missing legacy `server/scripts/migrateSqliteToPostgres.js` remains a separately tracked baseline defect and must not be hidden or redefined.
- This is the final-review fix wave: one implementer may create several focused commits, followed by exactly one scoped re-review of the complete fix range.

---

### Task 1: Server-Owned Provider Contract, Quotes, and Atomic Allowances

**Files:**
- Create: `server/visualResearch/providerQuote.js`
- Create: `server/config/visualResearchProviderCatalog.js`
- Modify: `server/services/visualResearchService.js`
- Modify: `server/routes/visualResearch.js`
- Modify: `.env.example`
- Modify: `server/scripts/verifyVisualResearchService.js`
- Modify: `server/scripts/verifyVisualResearchHttp.js`

**Interfaces:**
- Consumes: `assertPromptRoleReady("visual_analyzer")`, `contentDigest(value)`, repository `updateDatabase(updater)`, owner/admin actor records.
- Produces: `resolveVisualResearchProviderContract()`, `createVisualResearchQuote({ run, phase, sampleId, clock })`, `service.getOperationQuote({ runId, phase, sampleId, actor })`, and quote-bound `approveSmoke`, `approveRemaining`, `retryObservation`, and later `retrySynthesis`.
- Quote phases are exactly `smoke`, `completion`, `observation_retry`, and `synthesis_retry`.
- Operation keys are exactly `observation` and `synthesis`.

- [ ] **Step 1: Add failing quote and injection tests**

Extend `verifyVisualResearchService.js` and `verifyVisualResearchHttp.js` with literal assertions equivalent to:

```js
await expectCode(
  () => service.createRun({
    projectId,
    researchQuestion: "Find reusable hero-image rules.",
    modelConfig: { provider: "attacker", model: "cheap", estimatedCostPerCallCny: 0 },
    actor: owner
  }),
  "VISUAL_RESEARCH_MODEL_CONFIG_FORBIDDEN"
);

const smokeQuote = await service.getOperationQuote({ runId, phase: "smoke", actor: owner });
assert.deepEqual(smokeQuote.operations, { observation: 1, synthesis: 0 });
assert.equal(smokeQuote.totalCalls, 1);
assert.equal(smokeQuote.provider, "mock");
assert.equal(smokeQuote.requestedModel, "vision-test");

await expectCode(
  () => service.approveSmoke({ runId, confirm: true, quoteDigest: "0".repeat(64), actor: owner }),
  "VISUAL_RESEARCH_QUOTE_STALE"
);

const oneImageCompletion = await service.getOperationQuote({ runId: oneImageRun.id, phase: "completion", actor: owner });
assert.deepEqual(oneImageCompletion.operations, { observation: 0, synthesis: 1 });
```

Add HTTP assertions that `POST /runs` rejects `modelConfig`, anonymous/admin quote confirmation cannot spend owner allowance, and quote responses never expose provider secrets.

- [ ] **Step 2: Run RED verification**

Run:

```powershell
npm.cmd run verify:visual-research-service
npm.cmd run verify:visual-research-http
```

Expected: failures for missing quote APIs, accepted client model configuration, and missing quote-digest validation.

- [ ] **Step 3: Implement the pure provider contract and quote module**

`providerQuote.js` must export pure functions with this shape:

```js
const QUOTE_TTL_MS = 15 * 60 * 1000;

function providerContract({ roleConfig, observationCostCny, synthesisCostCny, manifestDigest, ontologyVersion, analysisContractVersion, researchQuestion }) {
  return {
    provider: roleConfig.provider,
    requestedModel: roleConfig.model,
    observationCostCny,
    synthesisCostCny,
    contractDigest: contentDigest({
      provider: roleConfig.provider,
      requestedModel: roleConfig.model,
      observationCostCny,
      synthesisCostCny,
      manifestDigest,
      ontologyVersion,
      analysisContractVersion,
      researchQuestion
    })
  };
}

function quotePayload({ run, phase, sampleId, operations, createdAt, expiresAt }) {
  const totalCalls = operations.observation + operations.synthesis;
  const estimatedCostCny = Number((
    operations.observation * run.model.observationCostCny
      + operations.synthesis * run.model.synthesisCostCny
  ).toFixed(6));
  return { phase, sampleId: sampleId || null, provider: run.model.provider,
    requestedModel: run.model.requestedModel, providerContractDigest: run.model.contractDigest,
    operations, totalCalls, observationCostCny: run.model.observationCostCny,
    synthesisCostCny: run.model.synthesisCostCny, estimatedCostCny, createdAt, expiresAt };
}
```

The persisted quote adds `id`, `digest`, `confirmedBy`, `confirmedAt`, and `consumed: { observation: 0, synthesis: 0 }`. Compute `digest` from the exact public quote payload plus `id`; do not include mutable consumption fields.

Default production resolution reads explicit server variables `VISUAL_RESEARCH_OBSERVATION_COST_CNY` and `VISUAL_RESEARCH_SYNTHESIS_COST_CNY`. A real configured provider without either explicit finite non-negative value fails with `VISUAL_RESEARCH_PRICING_NOT_CONFIGURED`. Injected/mock role configuration may explicitly use zero.

- [ ] **Step 4: Persist and confirm quotes in the service**

Run creation stores only the server-resolved immutable `model` contract and `quotes: []`; reject any request containing `modelConfig` or `modelContract`.

`getOperationQuote` computes phase operations from current persisted state, reuses an identical unexpired unconfirmed quote, or stores a new quote. Confirmation requires owner identity, `confirm === true`, exact digest, non-expiry, matching provider contract, matching current observation digest where applicable, and the expected phase/sample.

Update `claimNextObservation` in the same repository mutation that stores the observation claim: locate a confirmed quote for the sample phase with `consumed.observation < operations.observation`, increment `consumed.observation`, and then store the claim. If no allowance remains, return no claim. This atomic step is the paid-call gate; an approval record without available allowance is insufficient.

Keep the existing route names for compatibility but require `quoteDigest` in the body:

```js
service.approveSmoke({ runId, confirm, quoteDigest, actor });
service.approveRemaining({ runId, confirm, quoteDigest, actor });
service.retryObservation({ runId, sampleId, confirm, quoteDigest, actor });
```

Add `POST /runs/:runId/quotes` with `{ phase, sampleId? }` to return the sanitized quote. Never accept quote totals from the client.

- [ ] **Step 5: Verify GREEN and commit**

Run both focused verifiers plus `npm.cmd run encoding:check` and `git diff --check`. Expected: all exit `0`, one-image completion reports one synthesis call, and fake provider calls remain `0` in service/HTTP tests.

Commit:

```powershell
git add .env.example server/visualResearch/providerQuote.js server/config/visualResearchProviderCatalog.js server/services/visualResearchService.js server/routes/visualResearch.js server/scripts/verifyVisualResearchService.js server/scripts/verifyVisualResearchHttp.js
git commit -m "feat: bind visual research calls to server quotes"
```

---

### Task 2: Persisted Synthesis Claims, Failure, Retry, and Detached Recovery

**Files:**
- Modify: `server/services/visualResearchService.js`
- Modify: `server/services/visualResearchRunner.js`
- Modify: `server/index.js`
- Modify: `server/routes/visualResearch.js`
- Modify: `server/scripts/verifyVisualResearchService.js`
- Modify: `server/scripts/verifyVisualResearchRunner.js`
- Modify: `server/scripts/verifyVisualAnnotationPostgresConcurrency.js`
- Modify: `server/scripts/verifyVisualResearchHttp.js`

**Interfaces:**
- Consumes: confirmed quote operation allowances from Task 1 and the existing atomic repository updater.
- Produces: `service.claimSynthesis(runId)`, `service.completeSynthesis({ runId, claimId, expectedObservationDigest, synthesis })`, `service.failSynthesis({ runId, claimId, expectedObservationDigest, failure })`, and `service.retrySynthesis({ runId, confirm, quoteDigest, actor })`.

- [ ] **Step 1: Write failing durable-state and two-instance tests**

Add service/runner cases that assert:

```js
const [left, right] = await Promise.all([
  serviceA.claimSynthesis(runId),
  serviceB.claimSynthesis(runId)
]);
assert.equal([left, right].filter(Boolean).length, 1);

await service.failSynthesis({ runId, claimId: live.claimId, expectedObservationDigest: live.observationDigest,
  failure: { category: "unavailable", retryable: true } });
const failed = await service.getRunPublic(runId, owner);
assert.equal(failed.synthesisWork.status, "failed");
assert.deepEqual(failed.synthesisWork.failure, { category: "unavailable", retryable: true });

await expectCode(() => service.retrySynthesis({ runId, confirm: true, quoteDigest: staleDigest, actor: owner }),
  "VISUAL_RESEARCH_QUOTE_STALE");
```

In the PostgreSQL concurrency verifier, create two services/runners sharing the temporary database and a shared fake synthesis counter. Wake both concurrently and assert one fake synthesis call and one ready result.

Add an index/startup characterization that a never-settling visual-research recovery promise does not keep `ready` pending.

- [ ] **Step 2: Run RED verification**

Run:

```powershell
npm.cmd run verify:visual-research-service
npm.cmd run verify:visual-research-runner
npm.cmd run verify:visual-annotation-postgres-concurrency
npm.cmd run verify:visual-research-http
```

Expected: missing synthesis claim methods, duplicate synthesis execution, absent public failure/retry state, or readiness waiting on recovery.

- [ ] **Step 3: Implement synthesis work normalization and atomic transitions**

Every run has:

```js
synthesisWork: {
  status: "waiting_approval" | "pending" | "running" | "failed" | "ready",
  observationDigest,
  providerContractDigest,
  attempts,
  failure: null | { category, retryable },
  claim: null | { claimId, claimedAt, leaseExpiresAt },
  updatedAt
}
```

Do not expose `claim` publicly. `claimSynthesis` runs inside one repository mutation, verifies terminal observations and confirmed unconsumed synthesis allowance, consumes one synthesis allowance, and stores a five-minute lease. Expired matching leases become claimable only when another unused confirmed synthesis allowance exists; a paid attempt whose request may already have started is never silently re-spent.

Completion and failure compare claim ID plus both digests. Stale completion throws `VISUAL_RESEARCH_SYNTHESIS_CLAIM_STALE`. Failure stores only the existing safe categories and retryable flag. Retrying requires a new confirmed synthesis-retry quote after the prior allowance was consumed.

Legacy runs with `synthesis` and no `synthesisWork` normalize to `ready`; terminal runs without synthesis normalize to `waiting_approval` or `pending` only when a confirmed synthesis allowance exists.

- [ ] **Step 4: Make the runner claim work instead of synthesizing a snapshot directly**

Replace `synthesizeStableRun(run)` with:

```js
const claim = await service.claimSynthesis(run.id);
if (!claim) return false;
try {
  const synthesis = await synthesizer.synthesizeVisualResearch(await synthesisInput(claim.run));
  await service.completeSynthesis({ runId: run.id, claimId: claim.claimId,
    expectedObservationDigest: claim.observationDigest, synthesis });
} catch (error) {
  await service.failSynthesis({ runId: run.id, claimId: claim.claimId,
    expectedObservationDigest: claim.observationDigest, failure: failureFor(error) });
}
return true;
```

Keep `inFlight` only as a same-process optimization; correctness must come from the persisted claim. Recovery enumerates claimable runs and wakes them independently without confirming work.

- [ ] **Step 5: Detach visual-research recovery from readiness**

Add and export `scheduleVisualResearchRecovery({ recover, onError })` from `visualResearchRunner.js`; it invokes `recover()` in a detached promise, passes only `{ code, category }` to `onError`, and returns immediately. After storage/default-user and existing recovery requirements resolve, `server/index.js` calls this helper without adding the recovery promise to `ready`. In `verifyVisualResearchRunner.js`, pass a never-settling `recover` function and assert the scheduler returns `undefined` synchronously:

```js
scheduleVisualResearchRecovery({
  recover: () => visualResearchRunner.recoverInterruptedRuns(),
  onError: (error) => console.error("Visual research background recovery failed", {
    code: error?.code || "VISUAL_RESEARCH_RECOVERY_FAILED",
    category: error?.category || "unknown"
  })
});
```

Do not include that promise in exported `ready`. Do not log provider secrets or raw responses.

- [ ] **Step 6: Add synthesis retry HTTP action, verify, and commit**

Add `POST /runs/:runId/synthesis/retry` requiring `{ confirm: true, quoteDigest }`, returning `202`, waking the runner, and preserving owner-only confirmation. Run all four RED commands again plus encoding and diff checks; expect exit `0` and fake transport counts matching explicit confirmed operations.

Commit:

```powershell
git add server/services/visualResearchService.js server/services/visualResearchRunner.js server/index.js server/routes/visualResearch.js server/scripts/verifyVisualResearchService.js server/scripts/verifyVisualResearchRunner.js server/scripts/verifyVisualAnnotationPostgresConcurrency.js server/scripts/verifyVisualResearchHttp.js
git commit -m "fix: persist visual research synthesis claims"
```

---

### Task 3: Safe Semantic Synthesis, Performance-Evidence Downgrade, and Observation Repair

**Files:**
- Modify: `server/visualResearch/synthesizer.js`
- Modify: `server/visualResearch/synthesisSchema.js`
- Modify: `server/visualResearch/constraintAdapter.js`
- Modify: `server/agents/openaiCompatiblePromptVisualAnalyzer.js`
- Modify: `server/agents/visualResearchObservationAdapter.js`
- Modify: `server/scripts/verifyVisualResearchSynthesis.js`
- Modify: `server/scripts/verifyVisualResearchObservationAdapter.js`
- Modify: `server/scripts/verifyVisualResearchKnowledge.js`

**Interfaces:**
- Consumes: run research question, ontology catalog/applicability metadata, authorized product facts/business evidence resolved server-side, and fake/request transport contract.
- Produces: safe synthesis task data with `researchQuestion`, `ontologyVersion`, `fieldSemantics`, `approvedProductFacts`, and `authorizedBusinessEvidence`; normalized evidence strength/provenance; one repair attempt for observation structure.

- [ ] **Step 1: Write failing semantic payload, downgrade, signature, and repair tests**

Assert literal behavior:

```js
assert.equal(captured.task.researchQuestion, "Which hero-image rules repeat across this set?");
assert.deepEqual(captured.task.fieldSemantics[0], {
  fieldId: "D03.F017", nameZh: "主体位置", definition: expectedDefinition,
  dataType: expectedType, allowedValues: expectedAllowedValues
});

const normalized = validateVisualResearchSynthesis(performanceFixture, evidenceIndexWithoutBusinessRecords);
assert.equal(normalized.rules[0].evidenceStrength, "curated_correlation");
assert.equal(normalized.rules[0].businessEvidenceRef, undefined);
assert.doesNotMatch(normalized.rules[0].statement, /CTR|转化|GMV|提升/iu);

assert.equal(fakeVisionCalls, 2);
assert.equal(repaired.modelMeta.repaired, true);
```

The repair fake returns invalid JSON/shape first and valid contract data second. A second-invalid case must throw `VISUAL_RESEARCH_OBSERVATION_INVALID` and make exactly two fake calls.

- [ ] **Step 2: Run RED verification**

Run:

```powershell
npm.cmd run verify:visual-research-synthesis
npm.cmd run verify:visual-research-observation-adapter
npm.cmd run verify:visual-research-knowledge
```

Expected: research question/semantics absent, fabricated business reference accepted, or research observation uses one call only.

- [ ] **Step 3: Build the allowlisted synthesis task**

Use the existing ontology catalog/selectors; do not copy a second field registry. For field IDs present in ready observations, emit only:

```js
{ fieldId, nameZh, nameEn, definition, dataType, allowedValues }
```

Omit undefined optional labels; preserve deterministic field ordering. Add the saved research question and ontology version. Resolve product facts and business evidence through injected functions returning already-authorized records; default to empty arrays. Never pass URLs, storage keys, signatures, credentials, or full database rows.

- [ ] **Step 4: Downgrade unresolved performance claims before final validation**

An authorized evidence index maps reference ID to owner/project-bound safe provenance. When a rule requests `verified_performance` and its reference is absent, normalize it to `curated_correlation`, remove `businessEvidenceRef`, and reject any statement/rationale that still makes a commercial-outcome or causal claim. When the reference resolves, retain safe provenance `{ evidenceId, evidenceType, measuredAt }` in synthesis, knowledge, and pack source metadata without exposing private metrics.

Update signed knowledge/pack validation so evidence strength cannot be changed without invalidating the signature. Knowledge rules add exact fields `evidenceStrength` and `evidenceProvenance`; compiled pack entries add the same fields beside `code`, `text`, `machineStatement`, `sourceKey`, and `sourceRef`. `evidenceProvenance` is either `null` or `{ evidenceId, evidenceType, measuredAt }`. Compiled text never contains a downgraded performance claim.

- [ ] **Step 5: Add one structure-only observation repair attempt**

Let `visualResearchObservationAdapter` pass a local `validateData(value)` callback to the research analyzer; it must not be serialized into the provider task. Use the existing prompt-contract repair mechanism with:

```js
{ role: "system", content: `${RESEARCH_POLICY} Repair JSON structure only; do not add or reinterpret observations. ${instruction}` },
{ role: "user", content: JSON.stringify({ rawResponse, issues }) }
```

The returned metadata records both attempt request IDs/latencies and `repaired: true`. The adapter performs final validation again with canonical metadata.

- [ ] **Step 6: Verify and commit**

Run all three focused verifiers, `npm.cmd run verify:prompt-visual-constraints`, encoding, and diff checks. Expected: exit `0`, fake calls only, unresolved performance evidence excluded from signed prompt text.

Commit:

```powershell
git add server/visualResearch/synthesizer.js server/visualResearch/synthesisSchema.js server/visualResearch/constraintAdapter.js server/agents/openaiCompatiblePromptVisualAnalyzer.js server/agents/visualResearchObservationAdapter.js server/scripts/verifyVisualResearchSynthesis.js server/scripts/verifyVisualResearchObservationAdapter.js server/scripts/verifyVisualResearchKnowledge.js
git commit -m "fix: ground visual research synthesis evidence"
```

---

### Task 4: Signed Constraint Preview and Successful HTTP Publication Coverage

**Files:**
- Modify: `server/services/visualResearchService.js`
- Modify: `server/routes/visualResearch.js`
- Modify: `server/scripts/verifyVisualResearchHttp.js`
- Modify: `server/scripts/verifyVisualResearchKnowledge.js`

**Interfaces:**
- Consumes: stored `knowledgeSnapshotId`, `visualResearchKnowledgeSnapshots`, artifact authority, prepared manifest sample category/slot values, `compileResearchConstraintPack`, and `validateResearchConstraintPack`.
- Produces: public run field `availableTaskScopes: Array<{ category, slotId }>` and `service.compileConstraintPreview({ runId, task, actor }) -> { packDigest, task, sections, includedRuleIds, manualReviewTriggers, generationApprovalRequired: true }`.

- [ ] **Step 1: Write failing production-path tests**

Add a published-run HTTP scenario that records an owner decision, publishes, and asserts successful response bodies. Then call compile preview:

```js
const response = await request(`/api/visual-research/runs/${runId}/compile-preview`, {
  method: "POST",
  body: { task: { taskId: "preview-1", category: "face", slotId: "hero" } }
});
assert.equal(response.status, 200);
assert.equal(response.data.generationApprovalRequired, true);
assert.match(response.data.constraintPreview.packDigest, /^[a-f0-9]{64}$/);
assert.deepEqual(response.data.constraintPreview.includedRuleIds, ["rule-accepted", "rule-edited"]);
assert.equal(fakeGenerationCalls, 0);
```

Assert unpublished runs, tampered knowledge, unsupported category/slot, and a task scope absent from the prepared manifest fail closed.

- [ ] **Step 2: Run RED verification**

Run `npm.cmd run verify:visual-research-http` and `npm.cmd run verify:visual-research-knowledge`. Expected: current route returns `GENERATION_APPROVAL_REQUIRED` without compiling.

- [ ] **Step 3: Implement compile preview through signed artifacts**

The service loads the published run and exact stored knowledge artifact, re-verifies ownership/access and artifact integrity, derives the allowlisted prepared-manifest scope set, validates the requested task, compiles the signed pack, immediately verifies it, and returns a sanitized projection. `getRunPublic` exposes the same deterministic sorted scope pairs as `availableTaskScopes`; it never exposes the underlying manifest rows. Do not return raw signatures or full source artifacts.

Section projection shape:

```js
sections: SECTION_KEYS.map((name) => ({ name, count: payload[name].length,
  rules: payload[name].map(({ code, text }) => ({ code, text })) }))
```

Return `generationApprovalRequired: true` beside the preview. Do not throw that flag as an error and do not invoke a generation service.

- [ ] **Step 4: Verify and commit**

Run both focused verifiers, `npm.cmd run verify:visual-constraint-compiler`, `npm.cmd run verify:prompt-visual-constraints`, encoding, and diff checks. Expected: successful owner publication and constraint preview, tamper/scope failures, zero generation calls.

Commit:

```powershell
git add server/services/visualResearchService.js server/routes/visualResearch.js server/scripts/verifyVisualResearchHttp.js server/scripts/verifyVisualResearchKnowledge.js
git commit -m "feat: preview signed visual research constraints"
```

---

### Task 5: Quote, Failure, Evidence, Preview, and Keyboard UI

**Files:**
- Modify: `visualResearchWorkspace.js`
- Modify: `styles.css`
- Modify: `server/scripts/verifyVisualResearchUi.js`

**Interfaces:**
- Consumes: public quote/run projections and compile-preview response from Tasks 1–4.
- Produces: quote-confirmation cards, synthesis retry, evidence provenance labels, task-scope preview controls, and WAI-ARIA tab keyboard navigation.

- [ ] **Step 1: Write failing UI behavior tests**

Extend the fake request layer and DOM harness to assert:

```js
assert.match(root.innerHTML, /provider-test/);
assert.match(root.innerHTML, /vision-test/);
assert.match(root.innerHTML, /观测调用 0/);
assert.match(root.innerHTML, /综合调用 1/);
assert.match(root.innerHTML, /预计总费用/);

await click("[data-visual-research-confirm-completion]");
assert.equal(lastRequest.body.quoteDigest, completionQuote.digest);

dispatchKey(activeTab, "ArrowRight");
assert.equal(document.activeElement.id, "visual-research-tab-analysis");
dispatchKey(document.activeElement, "End");
assert.equal(document.activeElement.id, "visual-research-tab-validation");
```

Also assert a persisted synthesis failure renders its safe category plus retry action; curated correlation is labeled and performance wording absent; stage 4 renders the returned pack digest/rules and still says generation requires separate approval.

- [ ] **Step 2: Run RED verification**

Run `npm.cmd run verify:visual-research-ui`. Expected: missing quote fetch/confirmation, synthesis retry, preview, provenance, or keyboard behavior.

- [ ] **Step 3: Implement quote-first actions**

Before showing an enabled smoke/completion/retry button, request the corresponding quote and store it in controller state keyed by phase/sample. Render provider, model, operation counts, unit prices, total calls, CNY total, and expiry. Confirmation sends only `{ confirm: true, quoteDigest }` plus no caller-controlled totals.

Refresh the run and clear the consumed quote after success. A quote error disables confirmation and displays the API error.

- [ ] **Step 4: Implement synthesis/evidence/preview UI**

Render `synthesisWork.status === "failed"` with safe failure category and owner-only retry quote/action. Rule cards show `精选图相关性` or authorized evidence provenance. Stage 4 selects only task scopes returned/derived from the run, sends the exact task object, and displays the sanitized signed-pack preview plus the independent generation boundary.

- [ ] **Step 5: Implement standard tabs keyboard behavior**

On tablist `keydown`, support ArrowLeft/ArrowRight with wrapping, Home, and End. Update selected stage, rerender, then locate and focus the newly selected tab. Mouse/click behavior remains unchanged. Do not add global key handlers.

- [ ] **Step 6: Verify regressions and commit**

Run:

```powershell
npm.cmd run verify:visual-research-ui
npm.cmd run verify:visual-annotation-ui
npm.cmd run verify:visual-annotation-admin-ui
npm.cmd run verify:visual-annotation-interaction
npm.cmd run encoding:check
node --check visualResearchWorkspace.js
git diff --check
```

Expected: all exit `0` and no real provider calls.

Commit:

```powershell
git add visualResearchWorkspace.js styles.css server/scripts/verifyVisualResearchUi.js
git commit -m "feat: expose safe visual research approvals"
```

---

### Task 6: Aggregate Verification, Browser Acceptance, Runbook, and Fix-Wave Report

**Files:**
- Modify: `docs/runbooks/quality/visual-annotation-workbench-runbook.md`
- Modify: `.superpowers/sdd/2026-08-15-owner-visual-research-production-hardening/progress.md` (git-ignored ledger)
- Create: `.superpowers/sdd/2026-08-15-owner-visual-research-production-hardening/final-fix-report.md` (git-ignored report)
- Create: `tmp/visual-research-production-hardening-desktop.png` (untracked QA artifact)
- Create: `tmp/visual-research-production-hardening-intermediate.png` (untracked QA artifact)
- Create: `tmp/visual-research-production-hardening-mobile.png` (untracked QA artifact)

**Interfaces:**
- Consumes: all prior task behavior.
- Produces: operator instructions, fresh aggregate evidence, one final-fix commit range, and browser screenshots for the scoped re-review.

- [ ] **Step 1: Update the runbook**

Document exact quote phases, quote expiry/staleness, one-image synthesis disclosure, synthesis failure/retry, administrator limits, evidence downgrade, signed constraint preview, separate generation approval, and zero-call test policy. State the two required production price variables without example secrets.

- [ ] **Step 2: Run all aggregate gates with safe local environment loading**

Run:

```powershell
npm.cmd run verify:visual-research
npm.cmd run verify:visual-ontology-pilot
npm.cmd run verify:visual-annotation-workbench
npm.cmd run verify:development-security
npm.cmd run encoding:check
npm.cmd run verify:visual-annotation-postgres-concurrency
git diff --check 83f528f..HEAD
```

Load the main workspace `.env` into the test process only when PostgreSQL/signature tests require it; never print values. Expected: all listed gates exit `0`, fake provider counts equal confirmed fake operations, real provider calls `0`, generation calls `0`.

Run `npm.cmd run verify:postgres` separately and record its expected pre-existing failure: `SQLite-to-PostgreSQL migration command should exist`. Do not report it as newly green or change the gate.

- [ ] **Step 3: Run browser acceptance at three widths**

Using the local mock-provider server, verify without real login credentials:

- 1280px: title remains one line, quote details and secondary actions align;
- 900px or representative intermediate width: start panel and quote cards do not overflow;
- 760px or representative mobile width: one-column flow, tabs remain operable, quote/preview text remains readable;
- keyboard ArrowRight/ArrowLeft/Home/End changes and focuses the selected tab;
- published fixture shows a signed constraint preview and the separate generation-approval notice.

Save the three screenshots at the paths above. Record viewport, visible assertions, and screenshot paths in `final-fix-report.md`.

- [ ] **Step 4: Commit tracked documentation/aggregate registration**

```powershell
git add docs/runbooks/quality/visual-annotation-workbench-runbook.md
git commit -m "docs: operate hardened visual research"
```

Do not stage `.superpowers` or `tmp`.

- [ ] **Step 5: Prepare the single scoped re-review package**

Record the implementation fix base as the commit containing this plan, immediately before Task 1 begins. Generate one package from that exact base through final HEAD. Hand the package, this plan, the hardening spec, the original whole-branch findings, and `final-fix-report.md` to one independent reviewer. The reviewer must verdict all five Important findings, the observation-repair plan gap, and any new Critical/Important breakage.

No second fix wave is allowed. Any residual load-bearing Critical/Important finding is reported to the user and the branch remains unready; residual Minor findings are recorded with explicit rulings in the ledger.
