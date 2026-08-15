# Visual annotation workbench runbook

The strict-annotation workbench remains simulation-only: live prefill analysis and paid generation are disabled, its verification must complete with zero provider calls, and a live prefill request fails closed. Owner-led AI visual research is a separate workflow whose observation and synthesis calls are allowed only after the owner confirms an exact server quote as described below. Do not use either procedure as authorization for generation, crawling, training, blind image evaluation, or TEMU publishing.

## Signing authority and local readiness

The existing artifact authority requires these process environment variables:

```powershell
$env:VISUAL_PILOT_APPROVAL_KEY_ID = "<approved-key-id>"
$env:VISUAL_PILOT_APPROVAL_SECRET = "<secret-from-approved-vault>"
[bool]$env:VISUAL_PILOT_APPROVAL_KEY_ID
[bool]$env:VISUAL_PILOT_APPROVAL_SECRET
```

The Boolean checks confirm presence without displaying either value. Never print, log, commit, or put the secret in a file. Missing or invalid authority values fail closed. Remove both values when the operating session ends:

```powershell
Remove-Item Env:VISUAL_PILOT_APPROVAL_KEY_ID -ErrorAction SilentlyContinue
Remove-Item Env:VISUAL_PILOT_APPROVAL_SECRET -ErrorAction SilentlyContinue
```

## Owner-led AI visual research

Visual research starts only from a prepared visual-annotation project with a curated, rights-reviewed image set. The owner should select images that answer one stated research question, confirm that each prepared sample still has its private reference asset, and create the research run from that project. Do not add URLs, credentials, provider responses, or unreviewed images to the question, rule text, or rationale.

This is an owner-led AI research workflow, not an inter-annotator agreement study. Owner review of AI-generated observations does not measure independent human agreement and does not prove commercial, conversion, revenue, or other causal effects.

Production configuration must provide both `VISUAL_RESEARCH_OBSERVATION_COST_CNY` and `VISUAL_RESEARCH_SYNTHESIS_COST_CNY` as finite non-negative CNY prices. Do not accept price, provider, model, provider URL, or credentials from a browser request. Missing production pricing fails closed.

Persisted provider state is read through the canonical one-primary plus at-most-one-repair contract. A pre-bundle contract is accepted only when all three bundle fields are absent and its recognized legacy digest matches the same manifest, ontology, analysis contract, research question, provider, model, and prices; the service then uses the canonical bundle and digest without rewriting audit history on a read. Partially present bundle fields, conflicting bundle values, or an unknown/tampered digest fail with `VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID` and require operator investigation. Do not edit stored contracts to force a match.

1. The project owner or an administrator may create and read a run. Only the recorded project owner may confirm paid work, decide or edit rules, publish knowledge, or proceed to a later generation request. Administrators have read and permitted operational-recovery access, including excluding a failed sample, but the UI does not give them paid confirmation or paid retry controls.
2. Before every paid operation, review the server quote card: provider, requested model, observation image count, primary analysis requests, conditional structure-repair requests, synthesis requests, maximum provider requests, both unit prices, maximum estimated CNY total, and expiry. One observation is an approved bundle containing exactly one primary request and at most one structure-only repair request. The observation unit price is per provider request, so one image discloses and prices a maximum of two requests. Actual provider-attempt metadata remains the audit of whether conditional repair was used; unused repair capacity is not another operation allowance.
3. Quote phases are exactly `smoke`, `completion`, `observation_retry`, and `synthesis_retry`. `smoke` covers one observation bundle. `completion` covers all remaining observation bundles plus one synthesis. Two remaining images plus one synthesis disclose four maximum observation requests plus one synthesis request. For a one-image run whose smoke observation is already ready, completion discloses zero observation requests and one synthesis request. No earlier confirmation authorizes either retry.
4. Confirm the exact unexpired quote digest and wait for the claimed operation. Quotes expire after 15 minutes and become stale when their run phase, sample, provider contract, or relevant observation state changes. A legacy or malformed quote missing the complete maximum disclosure or canonical digest remains audit-only: it cannot be returned as the current quote, confirmed, reused idempotently, or consumed. An unconfirmed audit-only quote is replaced by a new canonical quote for owner review. The workspace never stores a quote already expired on receipt as usable state; it requests one replacement and, if that response is also expired or invalid, stops disabled without a loop. A quote that expires while the workspace is hidden is evicted and replaced exactly once on the next `show()` cycle. Future timer expiry and an expired/stale confirmation response likewise clear only the affected digest and request one replacement. Never reuse or alter the old digest, counts, or price. A confirmation consumes only the quoted allowance; creation, publication, a previous confirmation, or an administrator action is never implicit paid-call approval.
5. If an observation or synthesis lease expires, recovery atomically records `{ category: "timeout", retryable: true }` and removes the stale claim. It does not replay the external request, reuse the consumed allowance, create or confirm a quote, or contact a provider. The owner must review and confirm a fresh retry quote before work becomes pending again; completion from the expired claim remains rejected. A retryable synthesis failure stops general run polling and exposes the explicit retry quote/action. A non-retryable synthesis failure is terminal for the immutable contract: an identical `model.contractDigest` remains blocked, while a changed digest permits a replacement run and retains both runs for audit. Startup recovery may resume already-approved claimable work but cannot create or confirm a quote. Watch the image stage until every sample is `ready` or `excluded`; if a failed sample is intentionally omitted, exclude only that sample and record the reason.
6. Review the synthesized rule cards as the project owner. Each card identifies scope, confidence, supporting and contradicting image evidence, and evidence strength. Curated image patterns are labeled `curated_correlation` (精选图相关性) and never prove CTR, conversion, GMV, revenue, uplift, or causality. A requested performance claim without authorized owner/project-bound evidence is downgraded and commercial-outcome wording is rejected. Authorized performance evidence exposes only its safe evidence ID, type, and measurement time.
7. Use the evidence to accept, edit and accept, reject, or mark each required rule uncertain. The ontology inspector is traceability support, not a requirement to approve every AI observation field. Publish only when the run has a synthesis, no sample remains waiting, pending, running, or failed, and all required owner decisions are recorded. Publication creates an immutable signed visual-research knowledge snapshot; record its digest. Only accepted and edited rules enter compiled constraints. Do not place raw annotations, image locations, private URLs, signatures, private metrics, or secrets in downstream reports.
8. A constraint preview is allowed only for a published task scope from the current prepared manifest. The service re-verifies the signed knowledge, compiles a signed constraint pack, immediately verifies that pack, and returns only the sanitized digest, task, rule sections, included rule IDs, and manual-review triggers. Preview is not image generation and makes zero generation calls. `generationApprovalRequired: true` means generation still requires a separate explicit approval in the authorized generation workflow.

Strict annotation is separate from owner-led research. Use the visual-annotation project routes and workbench only as an administrator when creating or administering the strict annotation project; do not use this owner-led research route to bypass the administrator-only strict annotation controls.

For local verification of this workflow, run:

```powershell
npm.cmd run verify:visual-research
```

The aggregate verification uses only injected fake observation and synthesis transports and no generation service. Confirmed fake-call counts must match the quoted fake operations, while real provider calls and generation calls remain zero. This is a verification gate, not authorization to contact a provider.

Before an operating session, use the normal local PostgreSQL environment and run:

```powershell
npm.cmd run verify:visual-annotation-workbench
```

The readiness summary must be exactly `{"samples":30,"assisted":24,"manual":6,"providerCalls":0,"disagreements":2,"resolved":true}`.

## Administrator procedure

1. Sign in as an administrator. Create one project and select three distinct active users: Annotator A, Annotator B, and Adjudicator.
2. Upload one CSV or XLSX metadata file. It must contain these exact columns:

   ```text
   sampleId,imageFileName,listingId,productFamilyId,category,slot,suiteId,sourceType,source,capturedAt,rightsStatus,rightsReviewedBy,rightsReviewedAt,evidenceLevel,perceptualHash
   ```

   Confirm that every metadata filename maps to exactly one selected image and that there are no missing, extra, or duplicate filenames. The first pilot uses 30-60 rights-reviewed images, 12-20 listings, and 4-6 categories. Each validated sample keeps the existing 15-domain, 120-field ontology and its context-derived 35-70 applicable fields.
3. Select the images. The browser uploads them through the existing private reference-image endpoint in chunks of eight. A later chunk must not repeat successful earlier chunks. Do not activate until every expected filename has exactly one uploaded asset.
4. Activate the sample set. Activation binds the images, validated metadata, prepared manifest, and restricted random assignment. Do not disclose the per-sample assignment mapping.
5. Open prefill approval and request a `simulation` estimate. Confirm the displayed image count, model, estimated calls, and estimated cost. For 30 samples, the expected split is 24 assisted and six manual samples; estimated cost is CNY 0.00. Approve only the latest estimate ID. Never approve `live` mode: live visual analysis and paid generation remain disabled.
6. Monitor project metrics. Administrators and the adjudicator may read aggregate A/B progress, timing, field modification, evidence, return, block, disagreement, and adjudication-reason metrics. Annotators receive only their own progress. Metrics contain no assignment mode, sample-to-group map, composite performance score, or ranking.
7. After both annotators have explicitly completed every sample, the service signs each independent batch and opens adjudication. Autosave alone does not complete a sample.
8. The adjudicator resolves every disagreement by selecting A, selecting B, or entering one complete ontology-valid canonical value. Finalize only after every disagreement has a resolution bound to the current signed A and B digests.

## Annotator visibility and recovery

Annotator A and Annotator B can read the same project images and ontology context but only their own drafts, submissions, and progress. They cannot read the other annotator's work, formal assignment labels, or the restricted sample-to-group mapping. Prefill presence can still reveal the likely group; this is partial blinding, not strict blinding.

The balanced two-column workspace keeps the image and normalized evidence overlay on the left and the 15-domain navigator on the right. Exactly one domain is expanded. Model originals remain preserved; edits display `model original → human value`. Critical observed fields and fields changed from prefill require normalized evidence regions. Ordinary observed fields may omit evidence.

Autosave writes a draft only. If autosave fails, the unsent snapshot remains in the browser and the failure is visible. Retry after connectivity returns. A stale-revision response prevents overwrite: use **Reload server draft**, review the recovered server version, reapply the unsent change if appropriate, and save again. Only **Complete and next** performs validation and creates an immutable submission.

## Return for rework

Only an administrator can return a current submission, and a non-empty reason is mandatory. From the project, identify the sample and current submission, choose return for rework, record the reason, and confirm. The original immutable submission remains in history; the system creates a new draft version carrying `returnedFromSubmissionId`, the reason, return actor, and return time. The annotator updates and explicitly resubmits it. A signed/finalized annotation batch cannot be returned; start a governed replacement project if a signed source must change.

## Resolved artifact and custody

Finalization stores the only accepted resolved result on the project record at `visualAnnotationProjects[].resolvedAnnotationArtifact`. Its authenticated parents include the prepared manifest, both immutable signed annotation batches, and the signed agreement. The administrator project-detail API can read this private project state; annotator serializers do not expose it. `resolvedAnnotationArtifact.payloadDigest` is the custody identifier to record with the project ID, authority key ID, reviewer, signing time, and parent digests. Do not copy raw annotation values, evidence regions, signatures, secrets, or restricted assignment data into public reports.

If the resolved artifact is absent, any disagreement is unresolved, a parent digest is stale, a signature fails, the provider-call counter is non-zero, or the readiness command fails, stop. Do not proceed to downstream compilation or any external provider.
