# Visual ontology offline pilot runbook

This runner is offline-only: it performs no provider call, network request, image generation, or payment. It prepares governed evidence, compares annotation batches, compiles paired prompt execution packages, and calculates an evaluator-bound blinded outcome.

## Commands and executable artifacts

```powershell
npm run visual-pilot -- prepare --manifest <manifest-with-splits.json> --out <prepared-dir>
npm run visual-pilot -- agreement --left <annotator-a-batch.json> --right <annotator-b-batch.json> --out <agreement.json>
npm run visual-pilot -- compile --task <task-batch.json> --out <compiled-dir>
npm run visual-pilot -- report --matrix <matrix-private.json> --ratings <ratings-artifact.json> --out <report.json>
```

Every output records input SHA-256 provenance and the actual ontology, pattern, visual-constraint schema/compiler, prompt compiler, and dataset-pilot versions. Writes are atomic, refuse input overwrite, and reject existing symbolic-link or junction routes. The accepted threat model is a trusted local runner: Node path APIs cannot eliminate a hostile privileged junction swap in the final OS syscall window.

### `prepare`

The input envelope contains `manifest` and `splitAssignments`. The real manifest uses `visual-pilot-manifest-v1`, a dataset version, `platform: "TEMU"`, rights-reviewed provenance records, and 30–60 image records. Each image records product family, source, capture time, dimensions, review decision, rights decision/reviewer/time, hashes, category, listing, slot, and evidence level.

`prepare` rejects an empty or six-record unit fixture. It requires 30–60 images, 12–20 listings, and 4–6 categories, then emits those counts and a content-digest `prepared-visual-manifest-v1` artifact. Listing, product-family, exact-SHA, and near-pHash connected components must remain in one discovery/validation/golden split. The six synthetic records remain valid only for the focused unit manifest verifier.

### `agreement`

Each side supplies `visual-annotation-batch-v1`, with one ontology version, mode, annotator, and records. Every record contains sample ID, context, open description, start/end timestamps, all applicable values, confidence, and normalized evidence regions. The runner validates every record through the authoritative annotation schema before comparison. Real mode requires 30–60 paired records; missing, extra, or duplicate samples fail.

The output retains both annotators’ values and evidence for disagreements, recomputes adjudication from ontology metadata, and reports paired sample coverage, annotation coverage, categorical/numeric/state agreement, and median review minutes.

### `compile`

The input is one `visual-pilot-task-batch-v1` containing 6–12 unique tasks across at least three categories and the prepared manifest artifact. Each task supplies one canonical prompt input and one visual constraint input. The constraint compiler consumes the real `{ facts, byId }` prompt fact registry, content-digest FABE approvals, a schema-validated annotation record, category, slot, prepared-manifest digest, and either:

- an approved category × slot pattern card whose sample refs resolve to rights-approved prepared provenance; or
- an explicit `no_pattern_control` with provenance and known bias when no approved card exists.

Home and electronics must use `no_pattern_control` until evidence-backed cards exist; do not invent category patterns. The runner creates baseline and optimized inputs itself, verifies that `visualConstraintPack` is their only difference, calls `compilePromptItem` for both, and emits both execution packages and fingerprints. Each pack contains 15–30 real rules plus schema/compiler versions, bound input digests, source digests, and a pack content digest. Compile output never contains a private experiment mapping.

### `report`

The private matrix must be an exact bijection with public cells and explicit blind comparison pairs. The `visual-pilot-ratings-v1` artifact contains exactly one digest-validated `visual-evaluation-vector-v1` per public label and exactly one `left`, `right`, or `tie` preference per pair. Raters cannot submit critical-error counts or task completion directly; the report derives them from bound evaluator vectors and retains failure locations. Missing, duplicated, unbound, or digest-tampered mappings/vectors/preferences fail before a decision.

## Corpus and annotation envelope

The pilot contains **30–60 images** from **12–20 listings** and **4–6 categories**. This is distinct from the **35–70 applicable ontology fields per image**. The ontology remains a 120-field research pool; applicability is selected by category, slot, activation, and explicit not-applicable profiles without slicing or a hard cap.

Include cosmetics plus at least three comparison categories, single images and suites, copy/no-copy, person/no-person, props/no-props, comparisons, and SKU series. The supplied PPT is a methodological `curated_reference`; embedded competitor images are not automatically dataset assets. Every approved extracted reference needs a provenance row and rights decision.

## Four mandatory human gates

1. The user approves the real manifest, provenance, rights, categories, listings, and split assignments.
2. Two annotators finish independent open descriptions and structured batches, then adjudicate every identity/hard/critical disagreement. Stop and revise if coverage, agreement, ambiguity, or review-time gates fail.
3. The user approves 6–12 real tasks and every paid call after seeing provider, model, request/candidate counts, asset scope, and estimated cost. The offline compile command is not generation authorization.
4. Blind raters finish evaluator vectors and pairwise preferences before the private mapping is revealed.

## Stop and decision semantics

An optimized critical-error or failed-candidate regression is a hard `stop`; component scores cannot offset it. `expand` requires at least 65% optimized preference among decided pairs, positive task-completion delta, no hard regression, and positive direction in at least three categories. Ties have explicit denominators. Every other non-stop result is `revise`.

This pilot reports offline fidelity, compliance, task completion, component deltas, and blinded preference only. It makes no click-through, conversion, GMV, or causal claim.
