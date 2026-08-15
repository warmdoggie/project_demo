# Owner Visual Research Residual Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Resolve the remaining paid-call disclosure, expired-claim recovery, repair-payload, quote-expiry UI, provenance, and terminal-polling defects without any real provider or generation call.

**Architecture:** Extend the immutable provider contract and quote projection with a two-request observation bundle, centralize stale-claim expiry inside the visual-research service, and give quote refresh its own UI timer. Keep the existing runner, repository, and signed artifact boundaries; no new workflow or billing subsystem is introduced.

**Tech Stack:** Node.js CommonJS, Express, existing JSON/PostgreSQL repositories, existing visual-research DOM controller/verifiers, in-app browser acceptance.

## Global Constraints

- One observation bundle contains exactly one primary request and at most one structure-only repair request.
- Quotes disclose maximum provider requests and maximum estimated cost; actual request counts remain separately audited.
- An expired claim never auto-replays or consumes a new allowance.
- Expiry transitions atomically to `{ category: "timeout", retryable: true }` before a retry quote can be created.
- Repair receives the exact original sanitized task but no image block, URL, storage key, credential, provider configuration, or function.
- Only the owner confirms new paid work; background recovery never creates or confirms quotes.
- Identical recoverable runs remain unique; a terminal non-retryable run permits only a changed-contract replacement.
- UI expired/stale quotes are disabled and replaced without general run polling.
- All transports are injected and fake; expected real provider and generation calls are `0`.
- Preserve signed knowledge, constraint preview, strict annotation, and the existing 1280/900/760 responsive layouts.
- Do not modify or hide the unrelated missing SQLite-to-PostgreSQL migration baseline.

---

### Task 1: Quote the Observation Bundle and Send the Safe Repair Task

**Files:**
- Modify: `server/visualResearch/providerQuote.js`
- Modify: `server/config/visualResearchProviderCatalog.js`
- Modify: `server/services/visualResearchService.js`
- Modify: `server/agents/openaiCompatiblePromptVisualAnalyzer.js`
- Modify: `server/scripts/verifyVisualResearchService.js`
- Modify: `server/scripts/verifyVisualResearchHttp.js`
- Modify: `server/scripts/verifyVisualResearchObservationAdapter.js`
- Modify: `visualResearchWorkspace.js`
- Modify: `server/scripts/verifyVisualResearchUi.js`

**Interfaces:**
- Consumes: existing provider contract, quote digest, observation claim, and prompt-contract repair callback.
- Produces: model fields `primaryRequestsPerObservation`, `maximumRepairRequestsPerObservation`, `maximumProviderRequestsPerObservation`; quote fields `observationImages`, `primaryObservationRequests`, `conditionalRepairRequests`, `maximumObservationProviderRequests`, `synthesisRequests`, `maximumProviderRequests`, and `maximumEstimatedCostCny`.

- [ ] **Step 1: Write failing bundle quote tests**

Add literal service/HTTP/UI assertions:

```js
assert.equal(smokeQuote.observationImages, 1);
assert.equal(smokeQuote.primaryObservationRequests, 1);
assert.equal(smokeQuote.conditionalRepairRequests, 1);
assert.equal(smokeQuote.maximumObservationProviderRequests, 2);
assert.equal(smokeQuote.maximumProviderRequests, 2);
assert.equal(smokeQuote.maximumEstimatedCostCny, 0.5);
assert.match(root.innerHTML, /最多 2 次请求/);
assert.match(root.innerHTML, /1 次分析 \+ 最多 1 次结构修复/);
```

Use a fake observation price of `0.25` CNY per provider request. Completion with two remaining images and one synthesis must disclose `4` maximum observation requests plus `1` synthesis request.

- [ ] **Step 2: Write the failing safe repair-payload test**

Capture both fake provider request bodies and assert:

```js
const repairPayload = JSON.parse(secondRequest.body.messages[1].content);
assert.deepEqual(repairPayload.task, firstSafeTask);
assert.deepEqual(repairPayload.issues, expectedIssues);
assert.equal(JSON.stringify(repairPayload).includes("data:image"), false);
assert.equal(JSON.stringify(repairPayload).includes("private.invalid"), false);
assert.equal(fakeTransportCalls, 2);
```

Add a second-invalid case that still makes exactly two fake calls and throws `VISUAL_RESEARCH_OBSERVATION_INVALID`.

- [ ] **Step 3: Run RED**

Run:

```powershell
npm.cmd run verify:visual-research-service
npm.cmd run verify:visual-research-http
npm.cmd run verify:visual-research-observation-adapter
npm.cmd run verify:visual-research-ui
```

Expected: bundle fields/cost are absent and the repair payload has no `task`.

- [ ] **Step 4: Implement the immutable bundle contract and quote projection**

Add constants in `providerQuote.js`:

```js
const PRIMARY_REQUESTS_PER_OBSERVATION = 1;
const MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION = 1;
const MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION = 2;
```

Bind all three into `providerContract(...).contractDigest`. `quoteOperations` continues to express image observations/synthesis operations for claim accounting; `quotePayload` additionally derives maximum provider requests and cost:

```js
const observationImages = operations.observation;
const primaryObservationRequests = observationImages;
const conditionalRepairRequests = observationImages;
const maximumObservationProviderRequests = observationImages * 2;
const synthesisRequests = operations.synthesis;
const maximumProviderRequests = maximumObservationProviderRequests + synthesisRequests;
const maximumEstimatedCostCny = Number((
  maximumObservationProviderRequests * run.model.observationCostCny
    + synthesisRequests * run.model.synthesisCostCny
).toFixed(6));
```

Keep `operations.observation` as the number of image bundles so one claim consumes one bundle. Preserve actual provider attempt metadata from the analyzer as the audit of whether repair capacity was used. Legacy model normalization injects these exact constants only when all other contract data is valid; any stored conflicting values fail closed.

- [ ] **Step 5: Include the exact safe task in repair**

Change only the repair user payload:

```js
{ role: "user", content: JSON.stringify({ task: input.task, rawResponse, issues }) }
```

Before serialization, require `input.task` to be a plain JSON-safe object and reuse the first request's same object. Do not copy `assets`, `providerConfig`, or `validateData` into the repair payload.

- [ ] **Step 6: Render maximum disclosure and verify GREEN**

The quote card renders maximum requests/cost and the exact Chinese bundle copy. It may additionally render actual usage after completion, but must not label the maximum as guaranteed usage.

Run all four focused commands, encoding, syntax, and diff checks. Expected: exit `0`, valid observation actual call count `1`, repaired observation actual call count `2`, maximum quote count `2` per image, real provider calls `0`.

- [ ] **Step 7: Commit**

```powershell
git add server/visualResearch/providerQuote.js server/config/visualResearchProviderCatalog.js server/services/visualResearchService.js server/agents/openaiCompatiblePromptVisualAnalyzer.js server/scripts/verifyVisualResearchService.js server/scripts/verifyVisualResearchHttp.js server/scripts/verifyVisualResearchObservationAdapter.js visualResearchWorkspace.js server/scripts/verifyVisualResearchUi.js
git commit -m "fix: disclose visual observation repair requests"
```

---

### Task 2: Expire Stale Claims into Retryable Work

**Files:**
- Modify: `server/services/visualResearchService.js`
- Modify: `server/services/visualResearchRunner.js`
- Modify: `server/scripts/verifyVisualResearchService.js`
- Modify: `server/scripts/verifyVisualResearchRunner.js`
- Modify: `server/scripts/verifyVisualAnnotationPostgresConcurrency.js`

**Interfaces:**
- Consumes: observation/synthesis claim lease timestamps, repository atomic updater, and retry quote phases.
- Produces: `service.expireStaleClaims({ runId? }) -> { expiredObservationCount, expiredSynthesisCount }`; changed-contract active-run comparison based on `model.contractDigest`.

- [ ] **Step 1: Write failing expiry and retry tests**

Use a fixed clock and assert:

```js
await service.expireStaleClaims({ runId });
const expired = await service.getRunInternal(runId);
assert.equal(expired.samples[0].status, "failed");
assert.deepEqual(expired.samples[0].failure, { category: "timeout", retryable: true });
assert.equal(expired.samples[0].claim, undefined);

const quote = await service.getOperationQuote({ runId, phase: "observation_retry", sampleId, actor: owner });
assert.equal(quote.operations.observation, 1);

await expectCode(
  () => service.completeObservation({ runId, sampleId, claimId: expiredClaimId, observation }),
  "VISUAL_RESEARCH_CLAIM_STALE"
);
```

Mirror the same assertions for synthesis, including a new `synthesis_retry` quote after expiry.

- [ ] **Step 2: Write failing PostgreSQL two-process and replacement-run tests**

Two service instances call `expireStaleClaims` concurrently. Assert one persisted transition, no fake provider call, and both results together report one expiration. Then assert a non-retryable synthesis failure blocks an identical `contractDigest` run but allows a run whose changed research question produces a different contract digest; both old/new runs remain stored.

- [ ] **Step 3: Run RED**

Run:

```powershell
npm.cmd run verify:visual-research-service
npm.cmd run verify:visual-research-runner
npm.cmd run verify:visual-annotation-postgres-concurrency
```

Expected: missing expiry API, running claims remain closed, or active-run matching rejects changed-contract replacement.

- [ ] **Step 4: Implement one atomic expiry normalizer**

Inside one `mutate` call, for every expired observation claim remove `claim`, set `status: "failed"`, and store the safe timeout failure. For expired synthesis work set:

```js
{
  ...work,
  status: "failed",
  failure: { category: "timeout", retryable: true },
  claim: null,
  updatedAt: now
}
```

Do not decrement consumed allowance, create a quote, set work pending, or wake a provider. Return counts derived from actual changed records so concurrent callers cannot both report the same expiration.

Call this transition before `expectedQuote` evaluates retry phases. Background recovery calls it first, then wakes only work that already has an unused confirmed allowance.

- [ ] **Step 5: Permit only changed-contract replacement after terminal failure**

Active-run duplicate detection compares immutable `model.contractDigest`. A same-digest unpublished run remains blocking unless its status is published. A run with non-retryable terminal synthesis failure blocks the same digest but does not block a different digest. Recoverable/awaiting runs continue to block other runs for the same project/manifest when their digest matches.

Expose a distinct terminal public status `synthesis_failed_terminal` for non-retryable synthesis failure and `synthesis_failed_retryable` for retryable failure.

- [ ] **Step 6: Verify GREEN and commit**

Run all three focused verifiers, HTTP/UI regressions, encoding, syntax, and diff checks. Expected: PostgreSQL reports one expiry transition/no provider call; new retry quote exists; stale claim completion fails; changed-contract replacement succeeds; identical contract remains blocked.

Commit:

```powershell
git add server/services/visualResearchService.js server/services/visualResearchRunner.js server/scripts/verifyVisualResearchService.js server/scripts/verifyVisualResearchRunner.js server/scripts/verifyVisualAnnotationPostgresConcurrency.js
git commit -m "fix: recover expired visual research claims"
```

---

### Task 3: Refresh Expired Quotes and Stop Terminal Polling

**Files:**
- Modify: `visualResearchWorkspace.js`
- Modify: `server/scripts/verifyVisualResearchUi.js`
- Modify: `styles.css`

**Interfaces:**
- Consumes: quote `expiresAt`, API error codes, synthesis terminal statuses, existing injected timeout scheduler.
- Produces: independent quote timer lifecycle and safe provenance display including `evidenceId`.

- [ ] **Step 1: Write failing quote-expiry lifecycle tests**

Inject a fixed `clock` plus captured `scheduleTimeout`/`cancelTimeout`. Assert:

```js
assert.equal(expiredButton.disabled, true);
assert.match(root.innerHTML, /报价已过期/);
assert.equal(scheduledDelay, millisecondsUntilExpiry);

await scheduledCallback();
assert.equal(requests.at(-1).path.endsWith("/quotes"), true);
assert.notEqual(state.operationQuotes.smoke.digest, expiredDigest);
```

Simulate `VISUAL_RESEARCH_QUOTE_EXPIRED` and `VISUAL_RESEARCH_QUOTE_STALE` from confirmation. Assert the old digest is cleared, exactly one replacement quote request occurs, and the old digest is not resubmitted. Hide/destroy must cancel the quote timer.

- [ ] **Step 2: Write failing provenance and terminal-poll tests**

Assert a verified rule renders safe `evidenceId`, type, and timestamp. Load `synthesis_failed_terminal` and assert no run polling timer is scheduled. Load retryable failure and assert only explicit retry quote UI is present; no general run polling continues.

- [ ] **Step 3: Run RED**

Run `npm.cmd run verify:visual-research-ui`. Expected: expired button enabled, no quote timer/refetch, missing evidence ID, or terminal status still polls.

- [ ] **Step 4: Implement the quote timer**

Add injected `clock = () => new Date()`, `state.quoteTimer`, `stopQuoteTimer()`, and `scheduleQuoteRefresh()`. Schedule only the nearest future expiry among visible quotes while visible/not destroyed. At expiry clear expired quotes, render disabled/loading state, fetch replacements, render, and reschedule. Call `stopQuoteTimer` on hide/destroy and before rescheduling.

`quoteCard` derives expiration at render time, adds an expired class/message, and disables confirmation. Confirmation error handling maps expired/stale codes to the affected quote key, clears it, refetches, and avoids resending the digest.

- [ ] **Step 5: Render provenance and correct polling status**

Render `evidenceProvenance.evidenceId` beside its safe type/timestamp. Remove both synthesis-failure statuses from general `activeStatuses`; retry quote loading remains driven by the visible quote need, not run polling.

- [ ] **Step 6: Verify GREEN and commit**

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

Expected: all exit `0`, timer cleanup is asserted, and no provider/generation call exists in the UI harness.

Commit:

```powershell
git add visualResearchWorkspace.js server/scripts/verifyVisualResearchUi.js styles.css
git commit -m "fix: refresh visual research quotes safely"
```

---

### Task 4: Aggregate Verification, Browser QA, and One Scoped Re-Review

**Files:**
- Modify: `docs/quality/visual-annotation-workbench-runbook.md`
- Modify: `.superpowers/sdd/2026-08-15-owner-visual-research-residual-hardening/progress.md` (git-ignored)
- Create: `.superpowers/sdd/2026-08-15-owner-visual-research-residual-hardening/final-report.md` (git-ignored)
- Create: `tmp/visual-research-residual-hardening-desktop.png` (untracked)
- Create: `tmp/visual-research-residual-hardening-intermediate.png` (untracked)
- Create: `tmp/visual-research-residual-hardening-mobile.png` (untracked)

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: operator documentation, fresh aggregate/browser evidence, and one independent scoped-review verdict.

- [ ] **Step 1: Update the existing runbook**

Document maximum two-request observation bundles, actual-versus-maximum usage, expired-claim retry approval, terminal replacement-run rule, and quote expiry refresh. Do not add new secret examples or duplicate the runbook path.

- [ ] **Step 2: Run aggregate verification**

Run:

```powershell
npm.cmd run verify:visual-research
npm.cmd run verify:visual-ontology-pilot
npm.cmd run verify:visual-annotation-workbench
npm.cmd run verify:development-security
npm.cmd run encoding:check
npm.cmd run verify:visual-annotation-postgres-concurrency
git diff --check c6b5147..HEAD
```

Load the main workspace `.env` into required test processes without printing values. Expected: all listed gates exit `0`, provider/generation counters are fake-only/zero-real.

Run `npm.cmd run verify:postgres` separately and record only the known missing-migration failure.

- [ ] **Step 3: Repeat three-width browser acceptance**

At 1280, 900, and 760 widths verify no horizontal overflow, maximum bundle copy/cost is readable, expired quote is disabled/refreshed, safe evidence ID appears, terminal failure does not poll, and generation remains separate. Save the three screenshots above; record provider/generation counters `0` and console errors `0`.

- [ ] **Step 4: Commit tracked documentation**

```powershell
git add docs/quality/visual-annotation-workbench-runbook.md
git commit -m "docs: explain visual research retry ceilings"
```

- [ ] **Step 5: Run exactly one independent scoped re-review**

Generate a package from second-wave design base `c6b5147` through final HEAD; this intentionally includes the implementation plan and every second-wave commit. The reviewer must verdict:

1. observation repair call is disclosed/priced;
2. repair includes exact safe task and no private/image data;
3. expired observation/synthesis claims become retry-quotable without automatic spend;
4. stale claim completion remains rejected;
5. changed-contract terminal replacement works while identical duplicates remain blocked;
6. UI expired/stale quotes disable/refetch and timers clean up;
7. evidence ID renders and terminal polling stops;
8. no new Critical/Important breakage.

If any Critical/Important remains, stop and report the exact blocker. Do not start a third implementation wave without new user authorization.
