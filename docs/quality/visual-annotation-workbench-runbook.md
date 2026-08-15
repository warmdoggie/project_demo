# Visual annotation workbench runbook

The first workbench release is simulation-only. Live visual analysis and paid generation are disabled. The workbench must complete with zero provider calls; a live prefill request fails closed. Do not use this procedure as authorization for generation, crawling, training, blind image evaluation, or TEMU publishing.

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

## Development-only administrator visual prefill

This is a development aid for a prepared project, available only to an authenticated administrator while `NODE_ENV === "development"`. It neither replaces nor changes the formal Annotator A/Annotator B/adjudication process above. Do not use its output as A/B evidence, an agreement result, an adjudication result, or a model-superiority claim.

1. Open the prepared project and choose **Test real prefill on one image**. Review the image and explicitly approve one image analysis. That analysis can make at most two paid provider completions: the initial completion and, only when the first JSON structure is repairable, one structure-only repair completion. No call is automatic.
2. Inspect only the sanitized smoke result: provider, requested/resolved model, contract-validity result, actual provider-completion count, aggregate usage across every completion, total image latency, and projected remaining image and maximum provider-completion counts. Do not expose a credential, authorization header, session value, private image URL, or raw provider response.
3. To process the remaining images, make a second explicit approval with the displayed exact remaining image count and maximum provider-completion count (`remaining images × 2`). The smoke test never advances to a batch on its own. Each individual retry can also make at most two provider completions and requires its own explicit action.
4. Review exceptions first. A field is an exception when confidence is below `0.80`, its state is `unknown` or `not_observable`, its severity is `critical`, repair was used, or required evidence is missing. Model entries must contain exactly `fieldId`, `state`, `value`, `confidence`, `evidenceRegions`, and `note`; missing/extra entry keys or any server-normalization difference fail closed before persistence and therefore cannot become a zero-exception image. Use **View all** only when the complete validated model result is needed.
5. Resolve every required-review field, then select **Confirm image and next**. This whole-image confirmation atomically accepts the remaining valid model fields and records the administrator and confirmation time. A ready image with zero exceptions may be bulk-confirmed only after an exact-count confirmation.
6. Failed images show only a sanitized failure category. Retry one failed image when appropriate; completed results survive interruption and restart, and expired running leases are resumable only while the service is still in exact development mode. Production startup and both runner entry points skip development-prefill recovery, claims, private-asset loads, analyzer calls, and recovery timers. Ready or confirmed images are not called again unless an administrator explicitly retries them before report finalization. A manifest or ontology mismatch invalidates stale prefill data. Do not generate a report with pending, running, or unconfirmed successful images; failed images must be retried successfully or explicitly excluded and counted as failures.
7. Generate the development report only when the batch is eligible. It must include total provider-completion count, usage aggregated across all completion attempts, and per-image provider-completion count, latency, and available usage. It must prominently carry these labels: `Development validation`, `AI prefill`, `Single human review`, and `Not a blind A/B experiment`.

Automated verification uses injected mock transports and makes zero paid calls; no provider request reaches a real host. A real call is never automatic and requires the two approvals above. The normal `npm run verify` chain retains the current service, HTTP, concurrency, and production-artifact gates; do not add or restore a stale `verify:postgres` gate.

## Annotator visibility and recovery

Annotator A and Annotator B can read the same project images and ontology context but only their own drafts, submissions, and progress. They cannot read the other annotator's work, formal assignment labels, or the restricted sample-to-group mapping. Prefill presence can still reveal the likely group; this is partial blinding, not strict blinding.

The balanced two-column workspace keeps the image and normalized evidence overlay on the left and the 15-domain navigator on the right. Exactly one domain is expanded. Model originals remain preserved; edits display `model original → human value`. Critical observed fields and fields changed from prefill require normalized evidence regions. Ordinary observed fields may omit evidence.

Autosave writes a draft only. If autosave fails, the unsent snapshot remains in the browser and the failure is visible. Retry after connectivity returns. A stale-revision response prevents overwrite: use **Reload server draft**, review the recovered server version, reapply the unsent change if appropriate, and save again. Only **Complete and next** performs validation and creates an immutable submission.

## Return for rework

Only an administrator can return a current submission, and a non-empty reason is mandatory. From the project, identify the sample and current submission, choose return for rework, record the reason, and confirm. The original immutable submission remains in history; the system creates a new draft version carrying `returnedFromSubmissionId`, the reason, return actor, and return time. The annotator updates and explicitly resubmits it. A signed/finalized annotation batch cannot be returned; start a governed replacement project if a signed source must change.

## Resolved artifact and custody

Finalization stores the only accepted resolved result on the project record at `visualAnnotationProjects[].resolvedAnnotationArtifact`. Its authenticated parents include the prepared manifest, both immutable signed annotation batches, and the signed agreement. The administrator project-detail API can read this private project state; annotator serializers do not expose it. `resolvedAnnotationArtifact.payloadDigest` is the custody identifier to record with the project ID, authority key ID, reviewer, signing time, and parent digests. Do not copy raw annotation values, evidence regions, signatures, secrets, or restricted assignment data into public reports.

If the resolved artifact is absent, any disagreement is unresolved, a parent digest is stale, a signature fails, the provider-call counter is non-zero, or the readiness command fails, stop. Do not proceed to downstream compilation or any external provider.
