# Task 3 report: ProductIdentityIR v2 and source isolation

## Outcome

Implemented an evidence-backed `ProductIdentityIR v2` builder and validator. The contract records exactly one canonical identity asset at order `0`, evidence-backed components and identity regions, component relationships, verified facts, visual observations, preservation IDs, and uncertainties. Validation returns a deep clone and rejects unknown assets, missing evidence, non-exact or invalid normalized regions, invalid confidence, unsafe claim anchors, contradictory product counts, ambiguous canonical roles, and unsupported component relations.

`identity_creative_v1` analysis now uses a dedicated `product_identity_analysis.v1` response contract. One grounded analyzer response carries both the legacy `productVisualIr` and rich identity observations; the service persists the original legacy IR plus additive `productIdentityIr`. Legacy plans continue using the original analyzer path and do not gain a `productIdentityIr` field.

Source handling is isolated as follows:

- human-entered product facts are stored under `verifiedFacts`;
- claims still pending the existing claim-review lifecycle are excluded;
- high-confidence visible observations remain under `visualObservations`;
- low-confidence, conflicting, occluded, claim-like, or unsupported observations are downgraded to `uncertainties`;
- image text is declared untrusted data and never analyzer instructions;
- different products, severe identity-region occlusion, and ambiguous asset roles are explicit blocking signals;
- missing semantic identity evidence fails closed and is not invented by a text-only repair call.

## Files changed

- `server/services/productIdentityIr.js` — new builder, source isolation, blocking rules, evidence validation, and deep-clone validation.
- `server/agents/promptVisualAnalyzer.js` — dedicated identity-analysis dispatch and deterministic IR construction.
- `server/agents/visualIrValidator.js` — exposes the ProductIdentityIR validator beside legacy validators.
- `server/agents/promptResponseContracts.js` — versioned combined identity-analysis response contract.
- `server/agents/openaiCompatiblePromptVisualAnalyzer.js` — grounded identity provider path, explicit safety/blocking policy, strict combined-response validation, and fail-closed semantic conflicts.
- `server/agents/mockPromptVisualAnalyzer.js` — deterministic combined legacy/identity fixture for offline integration.
- `server/services/promptOptimizationService.js` — identity-only analysis dispatch and additive persistence; pending claims are excluded from verified identity facts.
- `server/scripts/verifyPromptVisualIr.js` — ProductIdentityIR schema, source-isolation, evidence, uncertainty, canonical-role, and conflict regressions.
- `server/scripts/verifyPromptVisualAnalyzerProvider.js` — dedicated contract, safety policy, provider-boundary, fail-closed, and repair-budget regressions.
- `server/scripts/verifyPromptOptimization.js` — identity persistence and legacy-shape compatibility regressions.

## RED evidence

Initial tests failed for the intended missing behavior:

```text
> npm.cmd run verify:prompt-visual-ir
Error: Cannot find module '../services/productIdentityIr'

> npm.cmd run verify:prompt-visual-provider
Error: System policy treats image text only as untrusted data

> npm.cmd run verify:prompt-optimization
Error: Identity analysis additionally persists Product Identity IR v2
```

Review-driven RED cycles then exposed and proved the production-boundary gaps:

```text
Error: Evidence regions require exactly four coordinates: expected rejection
TypeError: analyzeProductIdentityWithConfig is not a function
Error: Identity analysis persists evidence-backed components through the production analyzer boundary
Error: Analyzer output without one resolved canonical role is blocked: expected rejection
Error: Identity analysis with a missing role decision is repaired exactly once
Error: Identity policy requires principal identity conflicts in blockingIssues
Error: productIdentityAnalysis must contain productVisualIr and visualAnalysis
Error: Missing identity role evidence is not invented by a text-only repair
```

The final two semantic-conflict tests additionally proved that missing role evidence was making two provider calls and that contradictory legacy/identity counts were accepted before the fail-closed validation was added.

## GREEN evidence

Fresh final verification:

```text
> npm.cmd run encoding:check
Encoding check passed.

> npm.cmd run verify:prompt-contract-runner
{ "ok": true, "cases": 12 }

> npm.cmd run verify:prompt-visual-ir
{ "ok": true, "cases": 52 }

> npm.cmd run verify:prompt-visual-provider
{ "ok": true, "cases": 34, "storageDir": "..." }

> npm.cmd run verify:prompt-optimization
{ "ok": true, "storageDir": "..." }

> npm.cmd run verify:prompt-compiler
{ "ok": true }

> npm.cmd run verify:prompt-suite-generation
{ "ok": true, "cases": 67, "storageDir": "..." }
```

`node --check` passed for every changed production JavaScript file. `git diff --check` completed with no whitespace errors.

## Self-review

The first independent review found that the initial implementation built identity v2 from the legacy v1 analyzer response, which could never return components, relations, or blocking signals. It also found claim-like anchors were promoted, evidence tuples accepted extra coordinates, and pending claims were labeled verified. These were fixed with the combined grounded contract, anchor filtering, exact tuple validation, and claim-review-aware facts.

The next review found ambiguous canonical decisions could be repaired without images, root schema diagnostics were not structured, and contradictory product counts could pass. The final implementation requires explicit complete role evidence, makes missing semantic evidence and identity conflicts non-repairable, checks both product counts equal exactly one, and retains structured diagnostics. All review findings received focused RED then GREEN coverage.

Every production change is limited to identity modeling, analyzer safety/grounding, validation, and additive identity-plan persistence. No creative concepts, layout IR, compiler, generation-provider mapping, UI, fidelity metrics, or rollout behavior was implemented.

## Concerns

- `identity_creative_v1` creative planning, compilation, and provider execution remain intentionally staged for later tasks; this task only establishes and persists the identity contract.
- The analyzer must classify blocking conditions from visible evidence. The deterministic builder treats any reported blocking issue as terminal and refuses ambiguous/missing role evidence, but model-quality evaluation belongs to the later fixed-dataset tasks.
- Contract immutability is semantic: identity fields and preservation IDs are isolated from creative fields, and validation returns a deep clone. Later consumers must continue treating this IR as read-only rather than mutating it in place.

## Fix Round 1

The independent review findings were addressed with isolated RED/GREEN cycles:

- component and anchor IDs are globally unique;
- reference asset, component, and anchor IDs are all covered by `mustPreserve` and cannot be selected through `allowedChanges`;
- `allowedChanges` rejects aliased, nested, array, unknown, and recursively hidden immutable targets while retaining creative paths such as `background.type` and `lighting.color`;
- visible promotional text is detected through supported text/value fields across all anchor types and visual observations, downgraded to explicitly unauthorized uncertainty by the builder, and rejected by standalone validation;
- the identity-analysis contract demonstrates evidence-backed text, logo, color, and material anchors;
- the real provider-to-wrapper path preserves `FRAME` and `5 ml` as `image_text` / `visual_identity_only`, while `24 HOUR WHITENING` remains `authorization: "none"` / `classification: "uncertainty_only"`.

### Fix Round 1 RED evidence

```text
Error: allowedChanges cannot hide immutable ids in nested target forms: expected rejection
Error: mustPreserve covers every immutable reference asset
Error: Promotional image text mislabeled as a logo is not trusted as identity
Error: Identity contract demonstrates evidence-backed package text anchors
Error: allowedChanges cannot hide immutable ids in nested target forms: expected rejection
```

The first and last messages are distinct cases: the first exercised nested selector shapes; the last exercised an immutable ID hidden recursively inside a nested `value` payload.

### Fix Round 1 GREEN evidence

```text
> npm.cmd run verify:prompt-visual-ir
{ "ok": true, "cases": 94 }

> npm.cmd run verify:prompt-visual-provider
{ "ok": true, "cases": 48, "storageDir": "..." }

> npm.cmd run verify:prompt-optimization
{ "ok": true, "storageDir": "..." }
```

The scoped independent re-review marked all three Important findings ADDRESSED and returned APPROVED with no new Critical or Important breakage.

## Fix Round 2

Three additional Important findings were addressed with separate RED/GREEN cycles:

- visible text authorization is now fail-closed and classification-based: only `brand_name`, `product_name`, `package_identity_text`, `capacity_text`, or `size_text` can become `visual_identity_only`; every unclassified text reading becomes explicitly unauthorized uncertainty;
- `allowedChanges` now accepts only string creative paths under the explicit `background`, `lighting`, `scene`, or `layout` namespaces, rejects every object/array selector, preserves opaque hyphenated/UUID-like IDs during comparison, and rejects immutable identity namespaces/fields;
- the production wrapper supplies validated legacy `identityAnchors` to the v2 builder, and each empty v2 anchor array falls back to the corresponding normalized legacy anchors; explicit legacy brand/capacity types survive while generic package text remains unauthorized uncertainty.

### Fix Round 2 RED evidence

```text
Error: BUY ONE GET ONE FREE is not authorized without an explicit safe identity-text classification
Error: allowedChanges rejects object selectors even when they name a creative path: expected rejection
Error: Identity contract demonstrates explicitly classified evidence-backed package text anchors
Error: Empty v2 anchor arrays fall back to classified legacy brand text
```

These failures respectively proved the non-exhaustive promotional-text bypass, object-selector acceptance, missing classification contract, and empty-array legacy-anchor loss before production changes.

### Fix Round 2 GREEN evidence

```text
> npm.cmd run verify:prompt-visual-ir
{ "ok": true, "cases": 107 }

> npm.cmd run verify:prompt-visual-provider
{ "ok": true, "cases": 51, "storageDir": "..." }

> npm.cmd run verify:prompt-optimization
{ "ok": true, "storageDir": "..." }

> npm.cmd run encoding:check
Encoding check passed.

> npm.cmd run verify:prompt-contract-runner
{ "ok": true, "cases": 12 }

> npm.cmd run verify:prompt-compiler
{ "ok": true }

> npm.cmd run verify:prompt-suite-generation
{ "ok": true, "cases": 67, "storageDir": "..." }
```

`node --check` passed for all six changed JavaScript files and `git diff --check` exited `0`. Scoped re-review approval is pending the controller's reviewer.

## Fix Round 3

Two residual findings were addressed with isolated RED/GREEN cycles:

- value-only observations now fail closed: any string-bearing observation without an explicit non-text type or an explicit safe text classification becomes unauthorized image-text uncertainty; explicit geometry/material/color-style observations remain non-text observations, and safe text classifications remain `visual_identity_only`;
- `allowedChanges` now uses a strict dot-separated identifier grammar under the four approved creative namespaces, rejects bracket syntax and punctuation-bearing selector paths, and compares every immutable opaque ID as a boundary-delimited whole substring so dotted IDs cannot be split past validation.

### Fix Round 3 RED evidence

```text
Error: Untyped value-only text cannot remain a trusted visual observation
Error: allowedChanges rejects dotted opaque identity ids without splitting the id: expected rejection
```

The first failure proved that `LIMITED EDITION` in an untyped `.value` field was trusted at confidence `0.99`. The second proved that `background.anchor.with.dots` bypassed an immutable ID equal to `anchor.with.dots`.

### Fix Round 3 GREEN evidence

```text
> npm.cmd run verify:prompt-visual-ir
{ "ok": true, "cases": 115 }

> npm.cmd run verify:prompt-visual-provider
{ "ok": true, "cases": 51, "storageDir": "..." }

> npm.cmd run verify:prompt-optimization
{ "ok": true, "storageDir": "..." }

> npm.cmd run encoding:check
Encoding check passed.

> npm.cmd run verify:prompt-contract-runner
{ "ok": true, "cases": 12 }

> npm.cmd run verify:prompt-compiler
{ "ok": true }

> npm.cmd run verify:prompt-suite-generation
{ "ok": true, "cases": 67, "storageDir": "..." }
```

`node --check` passed for both changed JavaScript files and `git diff --check` exited `0`. Scoped re-review approval is pending the controller's reviewer.
