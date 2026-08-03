# Visual ontology offline pilot runbook

This runbook governs a small, offline visual-ontology pilot. The runner has no provider integration, network request, image generation, or paid call. It prepares evidence, compares annotations, compiles constraints, and calculates a blinded outcome only.

## Offline artifacts

Use only explicit input and output paths. The runner writes atomically and refuses to overwrite an input file.

```powershell
npm run visual-pilot -- prepare --manifest <manifest-with-splits.json> --out <prepared-dir>
npm run visual-pilot -- agreement --left <annotator-a.json> --right <annotator-b.json> --out <agreement.json>
npm run visual-pilot -- compile --task <compiler-task.json> --out <compiled-dir>
npm run visual-pilot -- report --matrix <matrix-private.json> --ratings <ratings.json> --out <report.json>
```

`prepare` writes `<prepared-dir>/prepared-manifest.json`; `compile` writes `<compiled-dir>/compiled-constraints.json`. `agreement` and `report` write exactly their `--out` file. Every JSON artifact records ontology, pattern, prompt-compiler, and pilot versions, plus input path/hash provenance.

The manifest input is `{ "manifest": { "version": "...", "samples": [] }, "splitAssignments": {} }`. A compile task is `{ "taskId": "...", "input": <compileVisualConstraintPack input> }`; its pack must contain 15-30 constraints. Ratings are an array accepted by `calculateExperimentOutcome`. The report reads a private matrix because that is where label-to-arm mapping is held, but emits only aggregate outcome data -- never the mapping or public labels.

## Scope and corpus

Plan **30-60 images**, drawn from **12-20 listings** and **4-6 categories**. Include cosmetics plus at least three comparison categories. Cover single images and suites, person/no-person, copy/no-copy, and simple/complex backgrounds. Each image is expected to activate **35-70 applicable ontology fields**; this field range is not the sample-count range. Preserve listing-level partitions so a listing never crosses discovery, validation, and golden splits.

The supplied PPT is a methodological `curated_reference`. Embedded competitor images are not automatically copied into the dataset. Any extracted asset approved for internal use needs its own manifest provenance row and an explicit rights decision before use.

## Four mandatory human gates

### Gate 1 - manifest and provenance approval

The user reviews and approves the 30-60-image manifest, provenance, rights decisions, categories, listings, and split assignments. Do not annotate or compile tasks before approval.

### Gate 2 - independent annotation and adjudication

Two annotators first complete independent records without viewing one another's work. They then adjudicate every identity disagreement and all hard, critical, or fidelity-required disagreements in the agreement queue. If important-information coverage, core categorical agreement, ambiguity/duplicate-field rate, or trained review time is not acceptable, stop and revise the ontology before generation.

### Gate 3 - real generation and paid-call approval

The user approves **6-12** real generation tasks, covering at least three categories, and explicitly approves every paid provider call. Present provider, model, request count, candidates per arm, asset scope, and estimated cost (when available) before calling any provider. The offline runner is not authorization to generate.

### Gate 4 - blinded rating before reveal

Blind raters finish all scores before anyone reveals the private arm mapping. Keep `matrix-private.json` inaccessible to raters. Only after ratings are complete may the private matrix be supplied to `report` for aggregate calculation.

## Stop rules and decision

Hard fidelity or compliance failures stop the pilot immediately; they cannot be averaged away by component scores. Do not expand if optimized critical errors exceed baseline. `expand` requires at least 65% optimized preference, positive task-completion delta, no critical-error regression, and positive direction in at least three categories. `revise` covers every other non-stop outcome. Record failure locations in the ontology, compiler input, pattern, or model workflow.

This pilot may assess operational fidelity, compliance, and blinded task-quality evidence only. It makes no conversion, click-through, or causal business-performance claim.
