# Owner-led AI visual research production hardening

Date: 2026-08-15
Status: approved approach, pending written-spec review
Parent design: `docs/superpowers/specs/2026-08-14-owner-led-ai-visual-research-design.md`

## Purpose

Close the production-readiness gaps found by the final whole-branch review without changing the product direction. The default path remains: curated images are analyzed by AI, AI proposes cross-image rules, and the owner reviews rule cards rather than completing ontology fields. Strict dual annotation remains optional and administrator-only. No implementation or verification step in this hardening work may make a real provider or generation call.

## Chosen approach

Implement the complete production path rather than disabling synthesis or leaving the feature as an internal prototype. The fix is one coordinated wave because paid-call approval, synthesis recovery, and constraint preview share the same persisted run contract.

The rejected alternatives were:

1. Disable real synthesis and constraint preview. This avoids paid-call risk but removes the cross-image deliverable.
2. Keep the current behavior and mark it experimental. This preserves the gaps and cannot be released as the owner workflow described by the parent design.

## 1. Server-owned provider contract and exact quotes

The client may submit only the project ID and research question when creating a run. It must not select provider, model, unit price, base URL, or any credential-bearing provider configuration.

The server resolves the visual analyzer role and its price from a server-owned catalog. Production readiness fails closed when a real provider is configured without a non-negative observation-call price and synthesis-call price. Tests may inject a mock catalog with zero prices.

Each run stores an immutable provider contract containing:

- provider and requested model;
- observation unit price and synthesis unit price;
- a digest binding those values to the manifest, ontology version, analysis contract version, and research question.

Before each paid phase, the API returns a quote with a quote ID/digest, provider, model, operation counts, unit prices, total calls, total estimated cost, and expiry. Confirmation must include `confirm: true` and the exact quote digest. A stale or mismatched quote is rejected.

The phases are:

- smoke: one observation call;
- completion: all unprocessed observation calls plus exactly one synthesis call, including a one-image run where the quote is zero observations plus one synthesis;
- retry: every additional observation or synthesis attempt that is not covered by an unused operation in an existing confirmed quote.

Provider work can start only after an appropriate confirmed quote has an unconsumed operation allowance. Claiming work atomically consumes that allowance so multiple processes cannot spend it twice. The UI displays provider, model, operation breakdown, call count, and estimated CNY cost before enabling confirmation. Usage returned by providers is shown after calls but never replaces the pre-call estimate.

## 2. Durable synthesis state machine

Replace the implicit `run.synthesis === null` state with persisted synthesis work:

- `waiting_approval`
- `pending`
- `running`
- `failed`
- `ready`

The work record binds the current observation digest, provider contract digest, attempts, sanitized failure `{ category, retryable }`, quote consumption, claim ID, claim owner, lease expiry, and timestamps. Only one process may atomically claim a digest. Completion and failure require the live claim ID and digest; stale writers are rejected.

A retryable failure is public, does not disappear during restart, and exposes an explicit owner/admin retry quote and action. A non-retryable failure remains auditable and requires a new run or a changed input contract. Retrying or excluding an observation invalidates ready synthesis and creates new synthesis work for the new observation digest.

Startup recovery must not delay server readiness. After storage readiness, recovery is scheduled in the background with errors contained per run. Expired observation and synthesis leases are made claimable, but recovery never creates or confirms a quote.

PostgreSQL coverage must prove two independent service/runner instances produce one synthesis provider call for one digest. JSON coverage must retain same-process serialization.

## 3. Synthesis input and evidence semantics

The structured synthesis request includes, as delimited data:

- the saved research question;
- ontology version;
- allowlisted semantics for every cited/applicable field: field ID, Chinese/English label where present, definition, value type, and allowed values;
- sanitized observations and evidence coordinates;
- approved product facts, if the project has authorized fact records;
- authorized business-evidence records, if supplied by a server-side registry.

It excludes asset URLs, storage keys, credentials, raw provider responses, and unrestricted database records.

`verified_performance` is valid only when every `businessEvidenceRef` resolves to an authorized record bound to the owner/project and is passed in the evidence index. If no such registry record exists, model output is normalized to `curated_correlation`, the unverified reference is removed, and the owner UI states that curated images show correlation rather than CTR, conversion, GMV, or causal improvement. This evidence strength and provenance remain visible in the rule card, signed knowledge snapshot, and compiled constraints.

Invalid observation structure still receives at most one structure-only repair attempt. The repair prompt receives validation errors and the same safe task data; it may not add new image interpretation. A second invalid response becomes a retryable failure.

## 4. Real constraint preview, separate generation boundary

After owner publication, stage 4 may request a constraint preview for an explicit task scope. The task scope contains only allowlisted category and slot identifiers available from the prepared manifest; arbitrary caller values are rejected.

The route retrieves and verifies the signed knowledge artifact, calls `compileResearchConstraintPack`, verifies the signed pack, and returns a sanitized preview containing its digest, scope, included rule IDs/text, section counts, and manual-review triggers. It stores no generation approval and makes no generation call.

The response separately reports `generationApprovalRequired: true`. Any future image comparison remains behind a different endpoint and explicit generation quote/approval. A constraint preview is therefore useful without weakening the analysis-versus-generation boundary.

## 5. UI and accessibility

The four stages remain unchanged. Required additions are:

- quote cards that render provider, model, observation calls, synthesis calls, total calls, unit prices, total cost, expiry, and confirmation state;
- persisted synthesis failure and retry controls;
- rule-card evidence-strength/provenance labels;
- task-scope selection and signed constraint-pack preview in stage 4;
- ArrowLeft, ArrowRight, Home, and End navigation for tabs, with focus retained on the selected tab after rerender.

The existing 1280px desktop layout, 900px two-column layout, and 760px single-column layout remain protected.

## 6. API surface

The focused API additions/changes are:

- run creation ignores/rejects client provider/model/price configuration;
- quote retrieval for smoke, completion, observation retry, and synthesis retry;
- quote-bound approval endpoints;
- explicit synthesis retry endpoint;
- compile-preview accepts a validated task scope and returns a signed-pack preview plus the separate generation-approval flag.

Public run projections expose provider/model, quote summaries, consumed/remaining operation counts, synthesis state/failure, sanitized usage, decisions, and artifact digests. They never expose signatures unnecessary to the UI, claim IDs, lease owners, private URLs, storage keys, credentials, raw model output, or full business-evidence records.

Owner-only rule decisions and publication remain unchanged. Administrators may inspect, retry operational failures, and recover expired work, but cannot confirm paid work on behalf of the owner, edit/accept/reject rules, publish knowledge, or request generation.

## 7. Verification and success criteria

All tests use injected fake transports; the expected real provider-call count is zero.

The unified fix must add behavioral coverage for:

1. client provider/model/price injection rejection;
2. pre-call quote contents and digest-bound confirmation;
3. a one-image run requiring one smoke observation and one separately disclosed synthesis call;
4. retry calls requiring unused confirmed allowance or a new retry quote;
5. two PostgreSQL instances making exactly one synthesis call for one digest;
6. persisted synthesis failure, restart recovery, explicit retry, and non-blocking startup;
7. research question and ontology semantics reaching the safe synthesis payload;
8. unresolved performance evidence being downgraded and excluded from causal prompt text;
9. successful owner decision/publication HTTP responses;
10. a real signed constraint preview followed by `generationApprovalRequired: true` and zero generation calls;
11. tab keyboard behavior and focus retention;
12. browser acceptance at desktop, intermediate, and mobile widths;
13. one structure-only observation repair attempt and failure after the second invalid response.

The existing visual research, visual ontology, annotation workbench, development security, encoding, PostgreSQL/JSON concurrency, and prompt-constraint regression suites must remain green. The legacy missing SQLite-to-PostgreSQL migration command remains a separately tracked pre-existing baseline defect; this hardening wave must not hide or redefine that failure.

## Non-goals

- No real visual analysis, synthesis, or generation call.
- No generation implementation or comparison experiment.
- No new payment system or usage billing ledger beyond exact operation allowances and audit data for this workflow.
- No rewrite of strict annotation or existing visual ontology machinery.
- No repair of the unrelated legacy SQLite migration command.
