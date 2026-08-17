# Owner Visual Research Compatibility Hardening

Date: 2026-08-15
Status: approved approach, pending written-spec review
Parent design: `docs/superpowers/specs/2026-08-15-owner-visual-research-residual-hardening-design.md`

## Purpose

Resolve the two Important compatibility defects found after the second repair wave: persisted pre-bundle contracts/quotes bypass canonical validation, and quotes already expired when loaded or reshown do not refresh. This third wave is limited to compatibility normalization and quote receipt/resume behavior. It authorizes no real provider or generation call.

## Chosen approach

Normalize and validate persisted visual-research contracts at every service boundary, without a separate database migration. Safely recognizable legacy contracts are projected into the canonical one-primary/one-repair bundle. Conflicting contracts fail closed. Legacy quotes without the complete maximum disclosure remain audit records but cannot authorize future provider work.

The alternatives were rejected:

- Blocking all legacy runs requires manual intervention for safe data that can be recognized deterministically.
- A one-time JSON/PostgreSQL migration adds deployment, rollback, and mixed-version complexity beyond these two defects.

## 1. Canonical persisted provider contract

Add one pure normalizer used before public projection, quote generation/confirmation, duplicate-run detection, observation claim, synthesis claim, recovery, and constraint publication:

```text
normalizePersistedProviderContract(run) -> normalized run copy or fail-closed error
```

The canonical model contract contains exactly:

- provider;
- requested model;
- observation price per provider request;
- synthesis price per provider request;
- `primaryRequestsPerObservation = 1`;
- `maximumRepairRequestsPerObservation = 1`;
- `maximumProviderRequestsPerObservation = 2`;
- canonical contract digest bound to manifest digest, ontology version, analysis contract version, research question, model/prices, and bundle constants.

A stored contract is accepted when:

1. all scalar provider/model/price inputs are valid;
2. bundle fields are either all absent or exactly the canonical constants;
3. its digest is either the canonical digest or the recognized legacy digest computed from the same inputs before bundle fields existed.

When bundle fields are all absent and the legacy digest matches, return a normalized copy with canonical bundle fields/digest. When any bundle value conflicts, fields are partially present, or the digest matches neither form, throw `VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID`.

Normalization must not rewrite audit history merely because a run is read. The next authorized mutation may persist the canonical copy as part of its normal atomic update. Read projections and duplicate checks use the normalized copy immediately.

## 2. Legacy quote invalidation

An executable quote must contain exact, finite, internally consistent fields for:

- observation images;
- primary observation requests;
- conditional repair requests;
- maximum observation provider requests;
- synthesis requests;
- maximum provider requests;
- per-request prices;
- maximum estimated cost;
- canonical provider-contract digest;
- quote digest over the exact payload.

A legacy or malformed quote remains in stored audit data but is marked non-executable in the normalized run copy. It cannot be returned as an equivalent quote, confirmed, or consumed by observation/synthesis claims.

Unconfirmed invalid quotes are replaced by a new canonical quote. Confirmed invalid quotes cannot authorize an unstarted future request. Existing completed observations/synthesis remain audit results; they are not deleted. Pending work whose only allowance is an invalid quote has no executable allowance and requires a new owner-confirmed retry/phase quote through the existing safe state transitions.

Idempotent approval handling must not accept an old approval solely because its stored quote digest matches. It first verifies that the referenced quote is executable under the canonical contract.

## 3. Duplicate-run compatibility

Duplicate detection compares canonical provider-contract digests, not raw stored digests. A safely normalized legacy run and a newly requested identical run are the same contract and remain mutually exclusive.

The existing exception remains: a terminal non-retryable synthesis failure may be replaced only by a genuinely changed canonical contract. A malformed/conflicting legacy contract is not treated as “changed”; it fails closed and requires operator investigation.

## 4. Already-expired quote receipt and resume

The UI never stores an already-expired quote as usable controller state.

For each quote key:

- maintain at most one in-flight fetch promise;
- on receipt, compare `expiresAt` with the injected clock;
- if still valid, store and schedule its future expiry;
- if already expired, discard it and immediately request one replacement;
- allow at most one automatic replacement attempt for that refresh cycle;
- if the replacement is also expired or invalid, show a disabled error state and wait for a later explicit refresh/show cycle rather than looping.

When `show()` resumes a hidden workspace, it evicts every quote that expired while hidden and requests exactly one replacement per needed key. Hidden/destroyed workspaces do not start replacement requests. Existing future-expiry timers and server expired/stale-error refresh remain unchanged.

Repeated show/render calls share the same in-flight request and cannot create duplicate quote calls or resubmit the expired digest.

## 5. Verification

All provider and generation transports remain fake/injected; expected real calls are zero.

Required behavioral cases:

1. a fully canonical persisted contract remains unchanged;
2. a recognized pre-bundle legacy contract normalizes to canonical bundle fields/digest;
3. partial/conflicting bundle fields fail with `VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID`;
4. an unknown/tampered legacy digest fails closed;
5. a normalized legacy active run blocks an identical new run;
6. a genuinely changed canonical contract still permits replacement after terminal failure;
7. a legacy quote missing maximum fields is not returned, confirmed, or consumed;
8. a new canonical quote replaces an invalid unconfirmed legacy quote;
9. idempotent approval cannot reuse a non-executable quote;
10. an already-expired quote received from the API triggers exactly one replacement request;
11. a replacement that is also expired stops with a disabled error and no loop;
12. a quote expiring while hidden is replaced exactly once on `show()`;
13. concurrent render/show/refresh paths share one in-flight request per quote key;
14. hide/destroy starts no replacement request and leaves no timer;
15. aggregate visual-research, ontology, workbench, development-security, encoding, and PostgreSQL/JSON concurrency gates pass;
16. three-width browser acceptance remains overflow-free and provider/generation counters remain zero;
17. `verify:postgres` remains separately red only for the known missing migration command.

## Non-goals

- No bulk database rewrite or migration command.
- No attempt to infer or repair conflicting legacy prices, models, or bundle definitions.
- No reuse of a legacy confirmed quote for a future provider call.
- No change to structure repair, lease expiry, signed constraints, evidence provenance, or generation approval.
- No real single-image smoke or other paid provider call.
- No repair of the unrelated legacy SQLite migration baseline.
