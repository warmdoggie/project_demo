# Visual ontology v0.2 offline pilot runbook

This TEMU runner is fully offline. It prepares and authenticates governed evidence, compares annotation batches, compiles prompt execution packages, and derives a blinded decision. It does not call a provider, use the network, generate images, authorize payment, train a model, or add UI, API, database, or crawler behavior.

## Approval authority setup

All four commands require one process-scoped HMAC authority. Obtain the key id and secret through the approved offline secret channel. Set the exact environment names below without echoing, logging, committing, or placing real values in command history:

```powershell
$env:VISUAL_PILOT_APPROVAL_KEY_ID = "<approved-key-id>"
$env:VISUAL_PILOT_APPROVAL_SECRET = "<secret-from-approved-offline-vault>"
[bool]$env:VISUAL_PILOT_APPROVAL_KEY_ID
[bool]$env:VISUAL_PILOT_APPROVAL_SECRET
```

The two Boolean checks confirm presence without printing values. One runner process loads this authority once; domain validators receive it explicitly. Missing keys, wrong key ids, bad signatures, wrong parents, malformed reviews, and unsigned legacy JSON fail closed. Remove process values when the custody session ends:

```powershell
Remove-Item Env:VISUAL_PILOT_APPROVAL_KEY_ID -ErrorAction SilentlyContinue
Remove-Item Env:VISUAL_PILOT_APPROVAL_SECRET -ErrorAction SilentlyContinue
```

HMAC key rotation requires a new key id and explicit human re-review/re-signing. Never edit an envelope and calculate a replacement digest by hand.

## Exact command inputs and outputs

```powershell
npm run visual-pilot -- prepare --manifest <manifest-bundle.json> --out <prepared-dir>
npm run visual-pilot -- agreement --left <annotator-a-v2.json> --right <annotator-b-v2.json> --approval <gate-2-approval.json> --out <agreement.json>
npm run visual-pilot -- compile --task <signed-task-bundle.json> --out <compiled-dir>
npm run visual-pilot -- report --public-matrix <public-matrix.json> --private-matrix <private-matrix.json> --ratings <ratings-draft.json> --evaluations <evaluation-drafts.json> --out <report.json>
```

`agreement.json` is public-safe and contains only Gate 2 summary counts/rates plus artifact metadata. The runner transactionally writes adjacent `agreement-artifacts.json` as restricted annotator custody; it contains both signed source batches, complete disagreement/resolution content, the signed agreement, the resolved annotation artifact, and raw path/hash provenance. Move that restricted file into the Task 4 custody bundle. The public agreement file alone cannot compile tasks.

`prepare` accepts exactly `{ manifest, splitAssignments, review }`. The review has `reviewId`, `reviewerId`, and canonical `reviewedAt`. It writes `prepared-manifest.json`, containing a `signed-prepared-manifest-v2` over the complete real manifest, assignments, recomputed summaries, duplicate components, rights decisions, and Gate 1 identity.

`agreement` accepts two raw `visual-annotation-batch-v2` drafts. Its approval file contains exactly `{ preparedManifestArtifact, leftReview, rightReview, agreementReview, adjudication }`. Each batch review has `reviewerId` and `signedAt`. Adjudication has `status: "approved"` and exactly one resolution for every disagreement. A resolution is either `{ sampleId, fieldId, selection: "left" }`, `{ ..., selection: "right" }`, or `{ ..., selection: "canonical", canonicalValue }`, where `canonicalValue` is the complete ontology-validated field entry. Free-form, missing, duplicate, extra, and invalid resolutions fail. Restricted `agreement-artifacts.json` contains both immutable signed source batches, one `signed-annotation-agreement-v2`, and one `signed-resolved-annotation-batch-v2`; public `agreement.json` contains only the safe summary and artifact metadata. The resolved artifact deterministically selects every disputed value and authenticates the prepared manifest, both source batch digests, and agreement digest as parents.

`compile` accepts exactly `{ taskBatchArtifact, taskBatchParents, matrixOptions }`. The Task 4 parent bundle must contain the signed resolved annotation artifact, both source annotation artifacts, and Gate 2 agreement in addition to prepared-manifest, FABE, and pattern-selection artifacts. An ordinary single-annotator batch, proof without the resolved artifact, wrong agreement, or altered source fails. Caller-supplied `visualConstraintPack` values in baseline or optimized-request locations fail before the runner creates its own pack. `matrixOptions` contains candidate count, the offline blinding secret, reviewer id, and signing time. The output directory contains:

- `compiled-constraints.json`: six to twelve baseline/optimized production `compilePromptItem` pairs, signed constraint packs, fingerprints, actual compiler/schema versions, parent hashes, and only the public blind-review projection digest;
- `public-matrix.json`: a separately signed blind-review projection containing cells and pairs only, with no Task 5 matrix-binding/private-mapping commitment; and
- `private-matrix.json`: restricted custody material containing both bound Task 5 public/private matrix artifacts and the exact Task 4/matrix reconstruction context.

`report` accepts the signed blind-review projection, the restricted matrix custody file, raw evaluation drafts shaped as `{ evaluations: [...] }`, and a raw rating draft shaped as `{ ratings, raterId, completedAt }`. It validates the projection against the restricted signed Task 5 public matrix, signs each evaluator vector, signs ratings, canonically reconstructs both Task 5 matrices, and derives the outcome. Raters cannot submit critical counts, task completion, arm identity, or aggregate metrics. Public `report.json` exposes only evaluation count, the order-independent authenticated evaluation-batch digest, aggregate component deltas/trends, public-safe evidence/failure references, denominators, and the decision. It contains no individual/ordered evaluator digest, ratings digest, custody digest, bound matrix digest, per-label arm, evaluation envelope, equivalent join key, private mapping, HMAC secret, blinding secret, or raw environment. The actual signed evaluation/rating envelopes and individual digests are written beside it as restricted `report-artifacts.json` custody.

Public runner provenance contains only authenticated public-safe lineage digests such as task batch, prepared manifest, and blind-review projection. It never publishes a restricted/raw input path or file SHA-256 for the task custody bundle, private matrices, matrix options, ratings draft, evaluation draft, or restricted report artifacts. Full raw-input path/hash provenance remains inside restricted `report-artifacts.json`, where it cannot act as a public low-entropy hypothesis oracle.

Writes are atomic, refuse every existing output and input/output alias, and reject existing symbolic-link or junction routes. Multi-file agreement/compile/report outputs are preflighted as one set, written through unique temporary files, and rolled back if any member cannot be published; no partial set is retained. The accepted threat model is a trusted local runner; a privileged hostile process can still race operating-system path operations.

## Unsigned legacy migration

Unsigned v1 JSON is never an approval artifact and cannot enter `compile` or `report`. If old content must be retained for review, convert only its payload into an explicitly unsigned draft:

```powershell
node server/scripts/migrateVisualPilotArtifactDraft.js --type <target-artifact-type> --schema <target-schema-version> --input <legacy-payload.json> --out <unsigned-draft.json>
```

The result remains `unsigned-draft-v2`. A human must compare it with the authoritative source, provide current review metadata, and run the appropriate v0.2 boundary command to obtain a new signature. Migration never preserves or manufactures approval.

## Corpus and annotation controls

Gate 1 requires 30-60 rights-reviewed images from 12-20 listings and 4-6 categories. Every image records source, capture time, dimensions, category, slot, listing, product family, evidence level, hashes, review, and rights custody. This is distinct from the 35-70 applicable ontology fields selected per image from the fixed 15-domain, 120-field research catalog. Applicability is metadata-driven; slicing, padding, and runtime caps are forbidden.

Include cosmetics plus comparison categories, single images and suites, copy/no-copy, person/no-person, props/no-props, comparisons, and SKU series. The supplied PPT is methodological `curated_reference`; embedded competitor images are not dataset assets. Any extracted asset needs its own manifest provenance row, rights decision, and Gate 1 approval.

Annotation batches are independent: annotators first write open descriptions, then complete every applicable structured field without seeing the other batch. `not_applicable`, `not_observable`, and `unknown` remain distinct. Real batches must cover the same 30-60 samples with identical signed-manifest contexts.

Pattern selection is signed by category and slot. Use an exact approved catalog card only when its evidence and rights resolve to the prepared manifest. Otherwise use a signed `no_pattern_control` with reason and known bias. Home and electronics remain no-pattern controls until evidence-backed cards are approved; never invent a category pattern.

## Artifact custody

- Public custody: prepared output, public-safe agreement summary, compiled constraint result, public matrix, and final report may enter the approved evidence store after a secret scan.
- Restricted annotator custody: `agreement-artifacts.json`, raw batches, complete comparison/resolution content, open descriptions, evidence regions, and sensitive notes remain accessible only to the annotation team and Gate 2/Task 4 custodians.
- Restricted experiment custody: `private-matrix.json`, `report-artifacts.json`, the blinding secret, Task 4/Gate 2 parents, signed evaluator/rater envelopes, provider outputs, and arm mapping remain inaccessible to evaluators and raters until Gate 4 closes.
- Secret custody: the HMAC secret stays only in the approved process environment or offline vault. It is never written to an artifact, report, log, issue, or source control.
- Every transfer records artifact type, payload digest, parent digests, key id, reviewer, signing time, path, and receiving custodian. Verify signatures after transfer and before use.

## Four mandatory human gates

1. Gate 1: approve and sign the real 30-60-image manifest, provenance, rights decisions, categories, listings, and split assignments.
2. Gate 2: two annotators finish independent v2 batches; a reviewer selects left, right, or a complete explicit canonical value for every disagreement before signing the agreement and derived resolved batch. If coverage, agreement, ambiguity, resolution validation, or review-time targets fail, stop and revise.
3. Gate 3: approve and sign the six to twelve real TEMU tasks and their parents. Offline `compile` is not generation authorization. Separately approve every paid provider call only after seeing provider, model, request count, candidate count, asset scope, and estimated cost.
4. Gate 4: blind evaluators and raters finish all signed vectors and pair preferences before the restricted private mapping is revealed. Then run `report` and archive the custody record.

## Decision and stop semantics

Any optimized critical, fidelity, or compliance regression is `stop`; component scores cannot offset it. `expand` requires at least 65% optimized preference among decided pairs, positive task-completion delta, positive trends in at least three categories, and no core component regression. Every other non-stop result is `revise`. The pilot reports offline fidelity, compliance, task completion, component deltas, and blinded preference only; it makes no click-through, conversion, GMV, or causal claim.
