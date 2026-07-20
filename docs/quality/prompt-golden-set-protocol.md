# Prompt Optimization Golden Set Protocol

## Purpose

Use a fixed, reviewable dataset to decide whether a prompt-planning model or mechanism change is safe to promote. Prompt text quality alone is not the target: the primary outcome is a compliant, recognizable, commercially useful generated image.

## Phase 1 Offline Gate

`server/fixtures/prompt-golden-set.json` contains six synthetic, non-branded contract cases. They cover hero, approved selling point, product detail, usage scene, single-SKU presentation, and multi-SKU presentation.

Run:

```bash
npm run verify:prompt-golden-set
```

The offline gate requires:

- every required fact appears exactly once;
- unapproved or forbidden text never appears;
- approved image copy appears when selected;
- product identity and style-reference asset roles remain distinct;
- every input fingerprint is a lowercase SHA-256 value;
- recompilation of identical inputs is byte-identical.

## Production Dataset

Extend the set to 30–50 consented real ecommerce cases before ranking models. Include several product categories, simple and reflective packaging, readable and difficult labels, zero/one/multiple SKUs, text-only styles, style-reference images, and both factual and regulated selling points. Remove customer identifiers and record permission for every retained image.

Each case stores the normalized brief, verified facts, claim states, approved copy, product/style asset roles, target slots, reference outcome, and reviewer notes. Do not store API keys, signed URLs, raw provider headers, or unrelated source files.

## Controlled Generation

- Compare one mechanism or model change at a time.
- Keep the image-generation provider, image model, dimensions, seed when supported, temperature, safety settings, reference assets, and compiler/provider-adapter versions fixed.
- Generate 2–3 repeats per case and candidate because image output is stochastic.
- Randomize and anonymize candidate order. Reviewers must not see the prompt model/provider name.
- Use at least two reviewers for preference judgments; resolve material disagreements through a third review.

## Metrics

Hard metrics:

- required fact coverage;
- unauthorized claim rate;
- package text, logo, SKU, geometry, and color preservation;
- product/style identity leakage;
- schema, compile, provider, and generation failure rates.

Soft metrics:

- pairwise human preference;
- commercial usefulness;
- visual hierarchy and product prominence;
- style match without copying reference identity;
- edit effort before delivery.

Engineering metrics:

- P50/P95 latency by role;
- prompt and completion tokens;
- image generations and retries per accepted result;
- cost per accepted image;
- manual-review and failure reasons.

## Promotion Rule

A candidate cannot be promoted if any agreed hard metric regresses beyond its tolerance. Only candidates that clear the hard gate may be ranked by blind human preference, edit effort, latency, and cost. Do not declare a model superior from a single run or from fewer than the agreed repeated cases.

Record the dataset version, model role configuration, compiler/schema/adapter versions, image model and parameters, run timestamps, aggregate metrics, and promotion decision in the release report.
