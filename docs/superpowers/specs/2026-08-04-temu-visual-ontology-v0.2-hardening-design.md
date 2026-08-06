# TEMU Visual Ontology Pilot v0.2 Hardening Design

**Date:** 2026-08-04
**Status:** Approved for implementation planning
**Platform:** TEMU
**Scope:** Offline multi-category product-image pilot hardening before any real sample or paid generation

## 1. Objective

The v0.1 pilot established the 15-domain/120-field ontology, annotation workflow, evidence-backed FABE registry, sample governance, pattern cards, bounded constraint compiler, prompt adapter, hard-gated evaluator, blinded experiment matrix, offline runner, and aggregate verification.

Final cross-process review found that several JSON artifacts were structurally valid but self-authorizing. It also found incomplete bindings between real facts, samples, categories, patterns, annotations, public/private experiment matrices, and evaluation vectors. v0.2 closes those trust and data-flow gaps before Task 13.

Success means:

- approval cannot be forged by recomputing a public digest;
- all downstream artifacts are bound to signed parent artifacts;
- every supported annotation context activates 35–70 fields without truncation;
- real 30–60-image batches are validated as a corpus, not as isolated objects;
- unsupported categories use an explicit no-pattern control rather than invented patterns;
- public and private experiment matrices cannot be swapped or damaged independently;
- ratings are bound to evaluator outputs rather than self-reported metrics;
- the offline runner produces traceable baseline/optimized execution packages for 6–12 tasks across at least three categories;
- no provider call, image generation, crawler, publication, UI, API, database, or model-training change is introduced.

## 2. Non-goals

- Running Task 13 with real images.
- Calling a paid image provider.
- Proving conversion causality from reference images.
- Creating unsupported home, electronics, or apparel “winning-pattern” claims.
- Building a key-management service, annotation UI, crawler, or online approval system.
- Providing resistance to a privileged hostile process that can replace filesystem paths between final OS syscalls; the runner remains a trusted-local offline tool.

## 3. Core architecture

v0.2 introduces one offline HMAC artifact authority and a signed chain of custody. SHA-256 remains the content-addressing primitive. HMAC-SHA256 becomes the approval/authentication primitive.

```text
canonical facts + FABE draft
  -> human approval
  -> signed FABE approval

real manifest + provenance + rights
  -> Gate 1 approval
  -> signed prepared manifest

approved catalog card or explicit no-pattern control
  -> category/slot/provenance validation
  -> signed pattern selection

6–12 task batch
  -> Gate 3 approval
  -> signed task batch
  -> baseline/optimized execution packages

candidate evaluation vectors
  -> signed evaluation batch

public matrix + private mapping
  -> shared binding digest
  -> signed public matrix + signed private matrix

blind preferences
  -> Gate 4 completion
  -> signed ratings batch
  -> expand/revise/stop report
```

Every downstream verifier checks the artifact signature, artifact type, schema version, audience/domain separator, payload digest, parent digests, and content-specific invariants.

## 4. HMAC artifact authority

### 4.1 Key contract

- The pilot reads the HMAC key from `VISUAL_PILOT_APPROVAL_SECRET`.
- The secret must be a non-empty high-entropy string and is never written to source control, logs, JSON artifacts, fingerprints, reports, or error details.
- `VISUAL_PILOT_APPROVAL_KEY_ID` identifies the active key without revealing it.
- Approval-producing commands fail closed when either value is missing.
- Unit tests inject an in-memory test key directly into the authority interface; production CLI tests use process-scoped environment variables.

### 4.2 Canonical signature envelope

```json
{
  "artifactType": "signed-fabe-approval",
  "artifactVersion": "visual-pilot-artifact-v2",
  "payloadSchemaVersion": "signed-fabe-approval-v2",
  "keyId": "pilot-key-2026-08",
  "payload": {},
  "payloadDigest": "64-lowercase-hex",
  "parentDigests": [],
  "reviewerId": "reviewer_001",
  "signedAt": "2026-08-04T00:00:00.000Z",
  "signature": "64-lowercase-hex"
}
```

The signed bytes are canonical JSON containing a domain separator, artifact type, artifact-envelope version, payload schema version, key id, payload digest, ordered parent digests, reviewer id, and signed timestamp. Artifact types cannot reuse one another’s signatures.

Signature comparison uses constant-time equality. Verification accepts a key resolver by `keyId`; the v0.2 pilot supports one configured active key while keeping the interface compatible with later rotation.

### 4.3 Draft migration

Old v0.1 JSON can be converted only to an unsigned `draft-v2` artifact. Migration never upgrades a draft to approved status. Human gates must revalidate and sign every migrated artifact.

## 5. Signed artifact chain

### 5.1 FABE approval

The canonical FABE payload contains trimmed claim id, feature, advantage, benefit, evidence refs, claim type, priority, product fact digest, reviewer id, and review timestamp. Duplicate ids after canonicalization are rejected. The normalized payload is deep-frozen.

Constraint compilation accepts only a verified `signed-fabe-approval`. Changing any claim, evidence ref, fact digest, reviewer, or timestamp invalidates the signature.

### 5.2 Prepared manifest

The exact approved corpus envelope is 30-60 images, 12-20 listings, and 4-6 categories. Creation and signed revalidation recompute and enforce all three bounds from the complete sample payload.

The signed prepared manifest payload contains:

- manifest schema and dataset version;
- TEMU platform marker;
- 30–60 images;
- 12–20 listings;
- 4–6 categories;
- source, capture time, rights decision, reviewer, dimensions, category, slot, listing and product-family metadata;
- canonical sample digests;
- category/listing/slot/evidence counts;
- discovery/validation/golden assignments;
- exact-duplicate and pHash connected components.

The signature binds the complete prepared payload, not a caller-supplied summary digest. Downstream compilation re-verifies the signature and recomputes all corpus invariants.

### 5.3 Pattern selection

A signed pattern selection references either:

- an exact approved catalog card id and catalog-card digest; or
- `no_pattern_control` with category, slot, reason, known bias, and manifest digest; the later task batch references this selection artifact.

Pattern mode requires byte-equivalent canonical content to the authoritative catalog entry. Callers cannot submit a structurally valid but unknown card. Category, slot, provenance refs, rights decisions, and manifest digest must match.

No-pattern control is mandatory for categories without an approved card. Its payload binds category, slot, reason, known biases, and the prepared-manifest digest. The later signed task batch references the selection artifact, avoiding a circular digest dependency. It is invalid when an approved card exists for the same category/slot unless the approved task explicitly declares a control arm.

### 5.4 Task batch

The reviewed implementation uses the distinct `signed-resolved-annotation-batch-v2` artifact as the task batch's annotation parent. That artifact is verified with both signed source batches and the signed Gate 2 agreement, and exact parent coverage rejects unused signed parents.

The signed task batch contains 6–12 unique tasks across at least three categories. Every task references a signed prepared manifest, signed FABE approvals, a signed pattern selection, canonical facts, category, slot, source sample ids, baseline creative input, and optimized pack request.

Task category and slot must match every referenced prepared sample and annotation context.

### 5.5 Experiment and rating artifacts

The Task 5 signed public/private matrix pair remains in restricted custody. The public review surface is a separate signed blind-review projection containing only blinded labels, task ids, candidate indexes, and pair ids; it omits the matrix binding digest and any arm oracle. Signed evaluation vectors, ratings, the Task 5 matrices, and custody metadata are retained in a separate restricted report-artifact file, while the public report contains only public-safe chain identifiers and aggregate signed-artifact counts.

Signed public and private matrices share one `matrixBindingDigest`. The public matrix exposes only blinded labels, task ids, candidate indexes, and pair ids. The private matrix contains the arm mapping and must form an exact bijection with public cells and pairs.

Signed evaluation vectors bind candidate id, public label, matrix binding digest, all component scores, gate, critical findings, evidence refs, and failure locations.

Signed ratings bind the public matrix digest, evaluator batch digest, one `left`/`right`/`tie` preference per pair, rater id, and completion timestamp. Ratings cannot self-report critical-error or task-completion values.

## 6. Ontology applicability and annotation batches

### 6.1 Applicability profiles

The ontology remains exactly 15 domains and 120 fields. Field selection remains metadata-driven and never applies `slice`, count padding, or post-selection truncation.

The root catalog declares supported categories, slots, and boolean context flags. Catalog validation exhaustively enumerates each supported category × slot × all 64 boolean combinations. Every legal combination must activate 35–70 fields.

Validation also requires:

- every conditional tag is activated by at least one legal profile;
- every field is reachable in at least one profile or explicitly marked research-only;
- mutually exclusive slot/category profiles do not contradict one another;
- suite, comparison, SKU, copy, person, and props profiles retain their required conditional fields;
- unsupported category/slot inputs use an explicit generic profile whose cardinality also satisfies 35–70.

If a future real sample reveals a missing profile, the catalog version is bumped. Runtime capping is forbidden.

### 6.2 Versioned annotation batch

Gate 2 signs both the agreement decision and a distinct canonical `visual-resolved-annotation-batch-v2` payload. The resolved artifact binds the prepared manifest, both immutable source batches, and the agreement artifact in exact parent order. Real task compilation accepts this resolved artifact only; a source batch or incomplete adjudication cannot bypass Gate 2.

`visual-annotation-batch-v2` contains annotator id, ontology version, manifest digest, mode, and records. Each record contains sample id, context, open description, start/end timestamps, values, confidence, and normalized evidence regions.

Each record is validated against the signed prepared manifest and ontology applicability before comparison. Observed values obey data type, allowed values, and range. Missing states carry null.

Agreement requires:

- distinct annotator ids;
- identical ontology and manifest digests;
- identical sample-id sets;
- identical contexts for each paired sample;
- no duplicate or extra records;
- 30–60 records in real mode.

Outputs retain both sides’ states, values, evidence regions, confidence, and notes. Summary includes field coverage, state agreement, categorical agreement, numeric tolerance agreement, disagreement queue, fidelity disagreements, and median annotation time.

## 7. Canonical constraint compiler

For a real pilot, the compiler consumes annotation records only from the verified signed resolved Gate 2 batch, together with its two signed source batches and agreement artifact.

The exact constraint-pack bound is 15-30 rules. Deterministic priority selection retains every hard product-identity requirement, compliance negative, required fidelity evaluation, platform/slot coverage, and resolved Gate 2 ancestry; it fails closed when mandatory coverage alone exceeds 30. Lower-priority commercial and style directions fill only the remaining budget.

The compiler accepts one canonical input shape:

- verified real `promptFactRegistry`;
- verified signed FABE approvals;
- validated annotation records from a signed batch;
- signed prepared manifest;
- signed pattern selection or signed no-pattern control;
- signed task batch entry;
- slot skill.

There is one ontology-driven annotation-to-constraint adapter:

- fact -> identity lock;
- approved FABE -> required visual and copy rule;
- observation -> the section specified by `generationMapping`;
- inference -> style direction or manual review;
- evaluation -> evaluation rule;
- negative mapping -> negative constraint.

Field evidence type, constraint strength, generation mapping, data type, source sample, category, slot, and manifest digest are validated before rule creation.

The 15–30 rule bound remains. Mandatory identity, platform, slot, pattern negatives, evaluation coverage, and provenance cannot be silently truncated. The serialized pack is itself signed and includes all verified parent digests and compiler/schema versions.

## 8. Prompt compilation

Public compile output omits restricted Task 5 matrix digests and mappings as well as per-evaluation commitments; those values remain in restricted custody.

The offline runner accepts one signed 6–12-task batch. For every task it builds:

- baseline input with no visual constraint pack;
- optimized input with the verified signed pack.

After removing `constraints.visualConstraintPack`, the two inputs must be deeply identical. Both are compiled through production `compilePromptItem`.

Output includes execution packages, fingerprints, actual prompt compiler version, constraint compiler version, ontology version, task digest, manifest digest, pattern-selection digest, and FABE approval digests. Public output never contains HMAC secrets, private matrix mapping, or provider credentials.

## 9. Evaluation and blinded decision

The evaluator remains non-aggregate. It produces separate 0–5 component values, explicit N/A states, fidelity gate, critical findings, evidence, and failure locations.

The experiment validator requires:

- signed public/private matrices with the same binding digest;
- exact public/private cell and pair bijection;
- equal candidate counts per task and arm;
- evaluator vectors signed and bound to public labels;
- one rating per public pair;
- no arm, critical-error, or task-completion fields supplied by raters.

The outcome reports optimized preference rate, critical-error delta, task-completion delta, visual-quality delta, commercial-readiness delta, reference-pattern delta, suite-consistency delta, category trends, evidence, and failure locations.

Decision order:

1. any optimized critical/fidelity/compliance regression -> `stop`;
2. preference rate >= 0.65, task-completion delta > 0, at least three positive categories, and no core component regression -> `expand`;
3. otherwise -> `revise`.

No aggregate score can offset a hard failure.

## 10. Offline runner and human gates

In the reviewed runner contract, `agreement` emits the signed resolved annotation artifact. `compile` publishes the signed blind-review projection and keeps the bound public/private matrix pair in restricted custody. `report` publishes only the public-safe outcome and writes signed evaluation/rating artifacts to a separate restricted custody file.

`agreement` also uses split custody. Its public file contains only Gate 2 counts/rates and safe signed-artifact metadata. The adjacent restricted `agreement-artifacts.json` contains both source annotation artifacts, full comparisons/resolutions, the agreement artifact, the resolved artifact, and raw provenance. Both files are preflighted and published as one atomic rollback set; public output alone cannot authorize Task 4.

The runner remains offline and exposes prepare, agreement, compile, and report phases. Approval-producing operations additionally require HMAC authority configuration. `agreement` validates raw human annotation batches, signs both immutable batch artifacts at ingestion, compares them, and signs the Gate 2 result. `compile` also emits the signed public/private matrix pair for candidate slots. `report` validates raw evaluator/rater drafts, signs evaluation and ratings artifacts, and then calculates the bound outcome.

Human gates:

1. approve and sign the 30–60-image manifest, provenance, rights, and splits;
2. complete two independent annotation batches and adjudicate all identity/fidelity disagreements;
3. approve and sign 6–12 real tasks and separately authorize every paid provider call;
4. complete blind ratings before revealing the signed private mapping.

The PPT remains a methodological `curated_reference`. Embedded competitor images are not copied automatically. Any extracted asset requires an explicit manifest provenance row, rights decision, and Gate 1 approval.

## 11. Error handling

All public validators fail closed with stable error codes for:

- missing approval key;
- unknown key id;
- invalid signature;
- wrong artifact type or schema;
- payload or parent-digest mismatch;
- category/slot/sample mismatch;
- invalid applicability profile;
- batch sample/context mismatch;
- corpus envelope or split leakage;
- unknown or altered pattern card;
- public/private matrix binding mismatch;
- evaluator/rating digest mismatch;
- baseline/optimized input differences beyond the pack.

Validators do not automatically repair, resign, or accept unsigned legacy artifacts.

## 12. Implementation decomposition

v0.2 is implemented as seven independently reviewed tasks:

1. HMAC artifact authority and unsigned-draft migration.
2. Signed FABE, manifest, pattern-selection, and task artifacts.
3. Exhaustive applicability validation and versioned annotation batches.
4. Canonical compiler and signed prompt-pack integration.
5. Signed evaluator, public/private matrix, and ratings chain.
6. Real 6–12-task offline runner pipeline and runbook updates.
7. Cross-process adversarial aggregate, full regression, and Task 13 readiness gate.

## 13. Verification strategy

Each task follows RED -> GREEN -> independent review. Adversarial tests cover:

- self-authored and rehashed approval artifacts;
- wrong HMAC key and wrong artifact type;
- mutated parent digests;
- all supported category/slot/flag combinations;
- different annotation contexts for one sample;
- undersized/fabricated prepared manifests;
- cross-split duplicate components;
- invented pattern cards;
- mismatched task/sample categories;
- swapped public/private matrices;
- tampered evaluator vectors and ratings;
- baseline/optimized differences beyond the pack.

Final verification runs all focused visual commands, prompt compiler/golden/slot/diversity checks, encoding check, aggregate gate, and full repository verification with the local database. A final broad review must be clean before Task 13 approval is requested.

## 14. Task 13 readiness criteria

Task 13 remains blocked until all conditions are true:

- all seven v0.2 tasks pass independent review;
- the final broad review has no Critical or Important findings;
- the HMAC key is supplied through an approved secure environment;
- no unsigned legacy artifact is accepted;
- all supported contexts pass the 35–70 envelope;
- the real runner passes a 30-image minimum synthetic adversarial rehearsal;
- the user separately approves the real sample manifest, tasks, and paid generation call.
