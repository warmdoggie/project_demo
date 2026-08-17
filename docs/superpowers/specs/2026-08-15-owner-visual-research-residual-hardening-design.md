# Owner Visual Research Residual Hardening

Date: 2026-08-15
Status: approved approach, pending written-spec review
Parent hardening design: `docs/superpowers/specs/2026-08-15-owner-visual-research-production-hardening-design.md`

## Purpose

Resolve the four Important residuals and two related Minor defects found by the independent scoped review of the first production-hardening wave. This second wave changes only provider-request disclosure, expired-work recovery, the repair payload, quote expiry behavior, provenance display, and terminal polling. It does not broaden the visual-research product or authorize a real model or generation call.

## Chosen approach

Treat one image observation as a disclosed bundle containing one primary provider request and at most one structure-only repair request. This preserves automatic structural repair without creating an undisclosed paid request. The alternative of pausing for a second owner approval would interrupt every malformed response; disabling repair would violate the parent design.

## 1. Observation request bundle

The server-owned provider contract adds an immutable observation bundle definition:

```text
primaryRequestsPerObservation = 1
maximumRepairRequestsPerObservation = 1
maximumProviderRequestsPerObservation = 2
```

The configured observation price remains the price per provider request. Every smoke, completion, and observation-retry quote must expose:

- image observation count;
- primary request count;
- conditional repair request count;
- maximum observation provider requests;
- synthesis request count;
- maximum total provider requests;
- price per provider request;
- maximum estimated cost.

The owner confirms the maximum request/cost ceiling. A claim atomically reserves the complete observation bundle allowance before the first provider request. The provider metadata records actual primary and repair requests separately, so actual usage may be lower than the approved ceiling. Unused conditional repair capacity is not reused for another image or synthesis.

Quote digest and provider-contract digest bind the bundle constants. Legacy runs without these constants normalize only when the configured contract is the existing one-primary/one-repair bundle; incompatible persisted contracts fail closed.

The UI must say “最多 2 次请求（1 次分析 + 最多 1 次结构修复）”, not present two guaranteed calls. Fake verifiers assert both the maximum quote and the actual one-request/two-request metadata paths.

## 2. Safe repair payload

The second structure-only request contains:

```json
{
  "task": "the exact original sanitized visual_research_observation task",
  "rawResponse": "the first model response",
  "issues": ["contract validation issues"]
}
```

The task is the same allowlisted object sent as text in the first request: sample ID, ontology version, safe context, field definitions, instructions, and requested timestamp. It contains no image block, asset URL, storage key, credential, provider configuration, or function. The repair system instruction continues to prohibit adding or reinterpreting observations.

The repair verifier must fail if task data is absent, mutated, or includes image/private data. A second invalid response remains terminal with `VISUAL_RESEARCH_OBSERVATION_INVALID`.

## 3. Expired claim transition

Observation and synthesis leases use one common rule:

1. Starting a provider attempt consumes its confirmed bundle/operation allowance.
2. If its persisted lease expires, the attempt is not silently replayed because the external request may already have been charged.
3. The next service/recovery inspection atomically removes the stale claim and transitions work to `failed` with `{ category: "timeout", retryable: true }`.
4. The owner can then request and confirm a fresh observation-retry or synthesis-retry quote.
5. Only that fresh confirmed allowance makes the work `pending` and claimable again.

The transition itself makes no provider call and consumes no new allowance. Completion/failure from the expired claim ID remains stale and is rejected.

The transition is available as a service operation used by both quote generation and background recovery. Recovery may expose the retryable state but may not create or confirm the retry quote.

PostgreSQL coverage must prove two processes attempting to expire the same claim produce one failed state and no provider call. JSON coverage must retain serialized behavior.

## 4. Replacement after terminal synthesis failure

A non-retryable synthesis failure is terminal for its provider contract and observation digest. It must not poll forever and cannot be retried under the same contract.

The owner may create a replacement run only when at least one input-contract component changes: research question, manifest digest, ontology version, analysis contract version, provider/model, pricing contract, or observation-bundle definition. The immutable provider-contract digest already binds these values and is the comparison key.

An active recoverable run with the same provider-contract digest continues to block duplicates. A published run does not block a new run. The old terminal run remains auditable and is not deleted or mutated into the new run.

## 5. Quote expiry in the UI

Quote rendering compares `expiresAt` with an injected clock:

- an expired quote is visibly marked expired and its confirmation button is disabled;
- a timer is scheduled for the nearest quote expiry while the workspace is visible;
- at expiry, the controller clears that quote, requests a replacement, and rerenders;
- hide/destroy cancels the timer;
- an API response with `VISUAL_RESEARCH_QUOTE_EXPIRED` or `VISUAL_RESEARCH_QUOTE_STALE` clears the affected quote and immediately refetches it;
- repeated clicks cannot resend an expired digest.

Approval-waiting states do not require general run polling merely to refresh quotes. Quote refresh owns its own timer and lifecycle.

## 6. Minor residuals

Authorized performance provenance displays the safe `evidenceId`, evidence type, and measurement timestamp. It never displays private metrics or unrestricted evidence records.

A non-retryable synthesis failure derives a distinct terminal public status and is excluded from UI polling. A retryable failure may also stop general polling because it waits for an owner quote/action; quote refresh continues only when a retry quote is actually needed and visible.

## 7. Verification

All tests use fake/injected transports. Expected real provider calls and generation calls are zero.

Required RED/GREEN cases:

1. smoke/completion/retry quotes disclose a maximum of two observation provider requests per image;
2. one valid observation records one actual request; repaired observation records two;
3. repair receives the exact sanitized original task and no image/private data;
4. expired observation claim becomes retryable failed and can receive a new retry quote;
5. expired synthesis claim becomes retryable failed and can receive a new retry quote;
6. two PostgreSQL processes cannot duplicate the expiry transition or next claim;
7. stale claim completion remains rejected after expiry;
8. a non-retryable synthesis failure allows a changed-contract replacement but blocks an identical-contract duplicate;
9. expired UI quote disables immediately, refreshes on its timer, and refreshes after server expired/stale errors;
10. hidden/destroyed workspaces cancel quote timers;
11. safe evidence ID renders;
12. terminal synthesis failure stops polling;
13. desktop/intermediate/mobile browser acceptance remains free of overflow;
14. aggregate visual-research, ontology, workbench, development-security, encoding, and PostgreSQL/JSON concurrency gates pass;
15. `verify:postgres` remains separately red only for the known missing legacy migration command.

## Non-goals

- No third provider request or semantic repair.
- No refund/billing reconciliation system; this records approved ceilings and actual usage only.
- No automatic paid retry after lease expiry.
- No removal or rewriting of existing audit history.
- No generation call, comparison experiment, or real single-image smoke.
- No repair of the unrelated legacy SQLite migration command.
