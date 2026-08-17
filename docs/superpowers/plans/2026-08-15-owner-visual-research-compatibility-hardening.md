# Owner Visual Research Compatibility Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Canonicalize safe persisted visual-research contracts/quotes and reliably replace quotes that are already expired when received or reshown, with zero real provider or generation calls.

**Architecture:** Add pure persisted-contract and executable-quote validators beside the quote module, then apply them at every service entry that reads or spends provider state. In the UI, deduplicate quote fetches by key and perform one guarded replacement when receipt/show detects an already-expired quote.

**Tech Stack:** Node.js CommonJS, existing visual-research service/quote module, JSON/PostgreSQL repositories, DOM controller/verifiers, in-app browser acceptance.

## Global Constraints

- Safely recognizable pre-bundle contracts normalize to the exact canonical `1 + 1 = 2` request bundle.
- Partial/conflicting bundle values and unknown/tampered digests fail with `VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID`.
- Normalization runs before projection, quote, approval, claim, recovery, duplicate detection, and publication.
- Legacy quotes without exact maximum disclosure remain audit-only and cannot be returned, confirmed, or consumed.
- Duplicate detection compares canonical digests; malformed legacy data is never treated as a changed contract.
- Already-expired quotes trigger at most one automatic replacement per key/refresh cycle.
- Hidden/destroyed workspaces start no quote request; reshown workspaces replace hidden-expired quotes exactly once.
- One in-flight promise per quote key prevents duplicate calls and refresh loops.
- All tests use fake/injected transports; real provider and generation calls remain `0`.
- Do not modify lease expiry, structure repair, signed constraints, evidence provenance, or the legacy migration baseline.

---

### Task 1: Canonicalize Persisted Contracts and Invalidate Legacy Quotes

**Files:**
- Modify: `server/visualResearch/providerQuote.js`
- Modify: `server/services/visualResearchService.js`
- Modify: `server/scripts/verifyVisualResearchService.js`
- Modify: `server/scripts/verifyVisualResearchHttp.js`
- Modify: `server/scripts/verifyVisualResearchRunner.js`
- Modify: `server/scripts/verifyVisualAnnotationPostgresConcurrency.js`

**Interfaces:**
- Consumes: stored run model fields, manifest digest, ontology version, analysis contract version, research question, quote payload/digest.
- Produces: `normalizePersistedProviderContract(run) -> normalizedRun`; `isExecutableVisualResearchQuote(quote, run) -> boolean`.

- [ ] **Step 1: Write failing canonical/legacy/conflict tests**

Build literal persisted fixtures and assert:

```js
const normalized = normalizePersistedProviderContract(legacyRun);
assert.equal(normalized.model.primaryRequestsPerObservation, 1);
assert.equal(normalized.model.maximumRepairRequestsPerObservation, 1);
assert.equal(normalized.model.maximumProviderRequestsPerObservation, 2);
assert.equal(normalized.model.contractDigest, canonicalDigest);

assert.throws(
  () => normalizePersistedProviderContract({
    ...legacyRun,
    model: { ...legacyRun.model, primaryRequestsPerObservation: 1 }
  }),
  (error) => error.code === "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID"
);

assert.throws(
  () => normalizePersistedProviderContract({
    ...canonicalRun,
    model: { ...canonicalRun.model, maximumProviderRequestsPerObservation: 3 }
  }),
  (error) => error.code === "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID"
);
```

Compute the expected legacy digest independently from the pre-bundle literal fields. Add an unknown digest fixture and assert fail-closed.

- [ ] **Step 2: Write failing legacy quote and duplicate tests**

Persist a valid legacy run with an unconfirmed quote missing maximum fields. Assert `getOperationQuote` returns a new canonical quote, not the old digest. Persist a confirmed legacy quote and assert approval/claim cannot use it. Assert a canonical new run is blocked by an active safely normalized legacy run.

Add PostgreSQL/JSON coverage proving both repository implementations make the same normalization/duplicate decision without a provider call.

- [ ] **Step 3: Run RED**

Run:

```powershell
npm.cmd run verify:visual-research-service
npm.cmd run verify:visual-research-http
npm.cmd run verify:visual-research-runner
npm.cmd run verify:visual-annotation-postgres-concurrency
```

Expected: missing normalizer, legacy quote accepted/returned, or duplicate legacy/new runs both created.

- [ ] **Step 4: Implement canonical and recognized-legacy digest calculation**

In `providerQuote.js`, expose pure helpers that use the same input fields as `providerContract`. Canonical digest includes bundle constants. Recognized legacy digest omits only those three constants.

`normalizePersistedProviderContract(run)` validates plain finite values, exact all-or-none bundle field presence, and digest membership in `{ canonicalDigest, legacyDigest }`. It returns a cloned run with canonical model fields/digest. It never mutates the stored object.

Use `createHttpError(409, "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID", ...)` or an equivalent error carrying that exact code.

- [ ] **Step 5: Validate executable quote shape**

`isExecutableVisualResearchQuote` returns true only when the quote:

```js
quote.providerContractDigest === run.model.contractDigest
&& quote.observationImages === quote.operations.observation
&& quote.primaryObservationRequests === quote.observationImages
&& quote.conditionalRepairRequests === quote.observationImages
&& quote.maximumObservationProviderRequests === quote.observationImages * 2
&& quote.synthesisRequests === quote.operations.synthesis
&& quote.maximumProviderRequests === quote.maximumObservationProviderRequests + quote.synthesisRequests
&& quote.maximumEstimatedCostCny === expectedMaximumCost
&& quote.digest === quoteDigest(exactQuotePayload, quote.id)
```

All counts/costs must be finite and non-negative integers/numbers as appropriate. Missing/extra inconsistent values make it audit-only.

- [ ] **Step 6: Apply normalization before every provider-state boundary**

Normalize runs returned by `findRun`/public/internal reads and every collection member used by duplicate detection/recovery. Mutations persist the normalized run when they already replace it.

Equivalent-quote selection, `confirmedQuote`, idempotent approval, observation claim, and synthesis claim require `isExecutableVisualResearchQuote`. A legacy invalid quote remains in `run.quotes` but is ignored for execution. Do not retroactively modify its digest or imply the owner saw new maximum fields.

Duplicate detection compares normalized `model.contractDigest`. A normalization error propagates instead of classifying the run as changed.

- [ ] **Step 7: Verify GREEN and commit**

Run all four focused commands, encoding, syntax, and `git diff --check`. Expected: canonical/legacy cases pass, conflicts fail closed, legacy quotes are never executable, cross-store behavior matches, provider/generation calls `0`.

Commit:

```powershell
git add server/visualResearch/providerQuote.js server/services/visualResearchService.js server/scripts/verifyVisualResearchService.js server/scripts/verifyVisualResearchHttp.js server/scripts/verifyVisualResearchRunner.js server/scripts/verifyVisualAnnotationPostgresConcurrency.js
git commit -m "fix: canonicalize visual research provider state"
```

---

### Task 2: Replace Already-Expired Quotes Exactly Once

**Files:**
- Modify: `visualResearchWorkspace.js`
- Modify: `server/scripts/verifyVisualResearchUi.js`

**Interfaces:**
- Consumes: injected clock/request/scheduler, quote keys, quote needs, visible/destroyed controller state.
- Produces: `state.quoteRequests: Map<quoteKey, Promise>` and guarded one-replacement quote fetch behavior.

- [ ] **Step 1: Write failing initially-expired and hidden-expired tests**

For a needed smoke quote, return an expired digest first and a valid digest second:

```js
await controller.show();
assert.equal(quoteRequests.length, 2);
assert.equal(state.operationQuotes.smoke.digest, "replacement-digest");
assert.equal(quoteRequests.filter((request) => request.key === "smoke").length, 2);
```

Return expired twice and assert exactly two requests total, disabled error UI, and no scheduled refresh loop.

Load a valid quote, hide, advance the injected clock beyond expiry, call `show()`, and assert exactly one replacement request and no reuse of the old digest.

- [ ] **Step 2: Write failing in-flight/hide/destroy tests**

Call show/render/refresh concurrently while one quote promise is unresolved; assert one network request for that key. While hidden or destroyed, call the refresh scheduler and assert zero quote requests and no quote timer.

- [ ] **Step 3: Run RED**

Run `npm.cmd run verify:visual-research-ui`. Expected: initially expired quote remains disabled without replacement, hidden-expired quote persists, or duplicate requests occur.

- [ ] **Step 4: Implement one in-flight fetch per quote key**

Add `state.quoteRequests = new Map()`. `fetchQuote({ phase, sampleId }, { allowExpiredReplacement })` returns the existing promise when present. Its `finally` removes only the same promise from the map.

On response:

1. validate quote shape needed by the UI;
2. compare `expiresAt` to `clock()`;
3. store valid quote;
4. if expired and replacement is allowed, discard and call one second fetch with `allowExpiredReplacement: false`;
5. if the second response is expired, store a disabled quote error and stop.

Never recurse beyond the one guarded replacement.

- [ ] **Step 5: Evict hidden-expired quotes on show**

Before `show()` refreshes quote needs, remove all quotes whose expiry is at/before the injected clock. Then request replacements for visible needs. `hide()` and `destroy()` stop quote timers and must not call fetch. Existing future-expiry and server expired/stale error paths call the same guarded fetch helper.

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

Expected: all exit `0`, expired-first paths make exactly two requests, expired-twice stops, concurrent refresh deduplicates, provider/generation calls `0`.

Commit:

```powershell
git add visualResearchWorkspace.js server/scripts/verifyVisualResearchUi.js
git commit -m "fix: replace expired visual research quotes"
```

---

### Task 3: Aggregate Verification, Browser QA, and One Review

**Files:**
- Modify: `docs/quality/visual-annotation-workbench-runbook.md`
- Modify: `.superpowers/sdd/2026-08-15-owner-visual-research-compatibility-hardening/progress.md` (git-ignored)
- Create: `.superpowers/sdd/2026-08-15-owner-visual-research-compatibility-hardening/final-report.md` (git-ignored)
- Create: `tmp/visual-research-compatibility-desktop.png` (untracked)
- Create: `tmp/visual-research-compatibility-intermediate.png` (untracked)
- Create: `tmp/visual-research-compatibility-mobile.png` (untracked)

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: aggregate/browser evidence and one independent read-only review verdict.

- [ ] **Step 1: Update the existing runbook**

Document canonical legacy-contract acceptance, conflicting contract failure, audit-only old quotes, and already-expired quote replacement. Do not create a second runbook.

- [ ] **Step 2: Run aggregates**

Run:

```powershell
npm.cmd run verify:visual-research
npm.cmd run verify:visual-ontology-pilot
npm.cmd run verify:visual-annotation-workbench
npm.cmd run verify:development-security
npm.cmd run encoding:check
npm.cmd run verify:visual-annotation-postgres-concurrency
git diff --check bacb80d..HEAD
```

Load required main-workspace environment values into test processes without printing them. Run `verify:postgres` separately and record only the known missing-migration failure.

- [ ] **Step 3: Browser acceptance**

At 1280/900/760 widths, verify canonical maximum quote disclosure, initially expired quote replacement, expired-twice disabled stop, hidden-expired replacement, no overflow, and provider/generation counters `0`. Save the three screenshots above and record console errors `0`.

- [ ] **Step 4: Commit documentation**

```powershell
git add docs/quality/visual-annotation-workbench-runbook.md
git commit -m "docs: explain visual research legacy quotes"
```

- [ ] **Step 5: Run exactly one independent scoped review**

Generate a package from third-wave design base `bacb80d` through final HEAD. Reviewer verdicts:

1. canonical stored contract unchanged;
2. recognized legacy contract normalized;
3. partial/conflicting/tampered contracts fail closed;
4. legacy active run blocks identical canonical duplicate;
5. old quote cannot be returned/confirmed/consumed;
6. already-expired receipt and hidden-expired show each replace exactly once;
7. replacement-expired and concurrent paths do not loop/duplicate;
8. no new Critical/Important breakage.

If Critical/Important remains, stop and report it. Do not start a fourth wave without new user authorization.
