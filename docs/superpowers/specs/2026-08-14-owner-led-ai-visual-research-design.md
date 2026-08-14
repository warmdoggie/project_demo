# Owner-led AI visual research design

## Goal

Replace the default human field-annotation workflow with an owner-led AI image research workflow. The owner supplies an already curated image set, the vision model analyzes each image and synthesizes cross-image visual rules, and the owner approves, edits, or rejects those rules. The existing ontology, evidence, artifact signing, constraint compilation, and experiment machinery remain internal implementation details.

The user-facing result is a reusable visual knowledge snapshot, not a completed annotation form.

## Decision

The default workflow for the owner is:

1. select an existing curated image set;
2. approve one real-model smoke analysis and then the remaining batch;
3. inspect an AI-generated research summary and proposed visual rules;
4. accept, edit, or reject rules;
5. publish an owner-approved visual knowledge snapshot;
6. compile that snapshot into generation constraints and compare generated results.

The formal two-annotator and adjudication workflow stays available as an optional high-assurance mode. It is not required for normal owner research.

## Relationship to the existing prefill design

`2026-08-14-development-admin-visual-prefill-design.md` analyzes images into the complete ontology and asks an administrator to confirm images or exceptions. This design reuses its real-model adapter, cost approvals, resumable processing, ontology validation, provenance, and audit controls, but changes the primary product experience:

- per-image ontology fields are hidden by default;
- the main deliverable is a cross-image synthesis;
- the owner reviews proposed rules instead of confirming every image;
- low-level fields are an evidence/debug view, not required form work;
- the accepted result is labeled owner-reviewed AI research, not blind A/B annotation.

## Inputs

One research run consumes:

- 1–60 curated images already selected by the owner;
- existing sample metadata when available: product, category, slot, suite, source, rights, and hash;
- an optional research question such as “extract reusable TEMU cosmetics hero-image rules”;
- the current visual ontology and approved product facts;
- an explicitly chosen vision provider and model.

Image selection is treated as authoritative owner curation. The workflow does not require a second person to approve sample relevance. Missing rights or unreadable assets still fail closed because they affect custody and model access, not artistic judgment.

## Analysis pipeline

### 1. Per-image machine observation

The model produces a validated internal observation record for every image. It includes a concise open description, applicable ontology values, confidence, normalized evidence regions for critical claims, and detected anomalies. Invalid or incomplete structured output is repaired once for structure only and otherwise becomes a retryable image failure.

These records are stored for traceability but are not presented as forms the owner must complete.

### 2. Cross-image synthesis

After all usable images are observed, the system groups evidence by category, slot, product family, and suite role, then proposes:

- stable visual patterns;
- meaningful variation axes;
- forbidden or risky elements;
- slot-specific composition rules;
- lighting, color, material, text, person, product, and prop strategies;
- contradictions and outliers;
- confidence and supporting image references for every conclusion.

A rule cannot be proposed without at least one resolvable supporting image and field/evidence reference. The synthesis must distinguish frequent correlation from verified business performance. Curated images alone do not prove conversion, click-through rate, or causality.

### 3. Owner review

The owner reviews rule cards rather than annotation fields. Each card exposes:

- a plain-Chinese rule statement;
- where it applies;
- supporting and contradicting thumbnails;
- sample count and confidence;
- the machine rationale;
- actions: accept, edit, reject, or mark uncertain.

Editing preserves the machine original and records the owner value, rationale, actor, and timestamp. Publishing is blocked only by unresolved critical contradictions, failed required images, invalid evidence references, or missing explicit cost/knowledge approval. Ordinary low-confidence rules may be rejected or left uncertain without blocking unrelated rules.

### 4. Knowledge publication and generation

Publishing creates a signed owner-reviewed visual knowledge snapshot with parent links to the curated manifest, model observation batch, synthesis version, and owner decisions. Accepted rules are converted into existing pattern cards and visual constraint packs. Rejected and uncertain rules remain in the audit record but do not enter generation prompts.

The prompt compiler then produces baseline and optimized requests. Real paid generation remains a separate explicit approval. Results can be compared side by side, and the owner's selection is recorded as new evaluation evidence rather than silently rewriting the source rules.

## User interface

Rename the owner's primary navigation entry from **视觉标注** to **图片研究** or **AI 视觉研究**. The page contains four stages:

1. **图片集** — selected images, metadata readiness, rights status, and research question;
2. **AI 分析** — smoke call, batch approval, progress, retries, model, usage, and estimated cost;
3. **规律总结** — overview, clusters, outliers, and rule cards with evidence thumbnails;
4. **应用验证** — publish snapshot, compile constraints, generate an approved comparison, and record the owner's choice.

The ontology field inspector is available behind **查看分析细节**. Formal A/B annotation remains under an administrator-only **严格标注模式** entry and does not interrupt the normal owner flow.

## Cost and external-call controls

- Automated verification uses fake transports and performs zero real calls.
- A real analysis requires an explicit one-image smoke approval.
- Processing the remaining images requires a second approval displaying exact image count, provider, model, estimated calls, and estimated cost.
- Analysis approval does not authorize generation calls.
- Retrying failed images states the additional call count.
- Provider credentials, raw authorization data, and unrestricted raw responses are never exposed or persisted.

## Failure and recovery behavior

- Successful per-image observations survive reloads and process restarts.
- Failed images can be retried individually and never erase successful work.
- The owner may exclude a non-critical failed image with a recorded reason; excluded images are visible in synthesis denominators.
- A changed image set, ontology version, or model-analysis contract invalidates stale synthesis and requires regeneration.
- Unsupported or contradictory rules are shown explicitly; the system does not invent consensus.
- Publishing is atomic and never produces a partial knowledge snapshot.

## Verification

Automated checks must prove:

- 1–60 curated images can be processed idempotently with resumable per-image states;
- every machine observation validates against the internal ontology contract;
- synthesis rules cite valid supporting images and cannot claim business causality without business evidence;
- owner accept/edit/reject decisions preserve originals and audit metadata;
- only accepted rules enter pattern cards and constraint packs;
- the normal owner flow requires no per-image or per-field confirmation;
- formal A/B annotation remains available and unchanged;
- real analysis and real generation have separate explicit approvals;
- no secret, private URL, or unrestricted raw provider response enters public projections or artifacts.

One browser-level acceptance scenario must cover: curate/select images, approve smoke, approve batch, recover one failed image, review rule cards, edit one rule, reject one rule, publish, compile constraints, and reach the separate generation-approval boundary.

## Acceptance criteria

- The owner can turn a curated image set into an approved visual knowledge snapshot without completing annotation fields.
- The default screen presents cross-image conclusions and evidence, not the 120-field ontology.
- Every accepted rule is traceable to images and internal structured observations.
- The published rules can be consumed by the existing visual constraint and prompt compilers.
- The system labels the result as AI analysis with owner review and does not present it as inter-annotator agreement or proven commercial causality.
- No real provider or generation call occurs without its corresponding explicit approval.

## Out of scope

- Automatically training or fine-tuning a model;
- claiming CTR, conversion, or GMV improvement from curated images alone;
- deleting the existing formal annotation, adjudication, or signed-artifact path;
- crawling or importing third-party images without an approved source and rights record;
- automatically publishing generated images to TEMU.
