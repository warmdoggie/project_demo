# Final whole-branch review fix report

Date: 2026-08-17

Workspace: `C:\Users\EDY\Desktop\project_demo-main\.worktrees\chinese-prompt-review`

Reviewed base: `14cf58e fix: preserve signed constraint review semantics`

Scope: the three authorized Important findings plus the surgical FABE consequence. No other finding, dependency, migration, provider, storage, or workspace refactor was included.

## Important 1 — Creative IR exact verified originals

### Root cause

`assertGeneratedChinese()` rejected every multi-letter Latin run. `validateCreativeIr()` called it for `objective`, `creativeDirection`, and `graphicMotifs` without any fact context, although the planner contract explicitly requires exact brand, SKU, specification, packaging, and approved identifiers to remain unchanged.

### RED

- Added direct Creative IR with `突出 FRAME 产品`, `保留 SKU 03 与 120 × 20 mm 规格`, and a `FRAME` motif, backed by an exact fact registry.
- Added first-attempt provider behavior requiring the same legal item to pass without repair.
- Added one-repair behavior where only `unrelated luxury` is repaired while verified originals remain exact.
- Added a second-invalid response and `OTHERBRAND` case proving unrelated English remains rejected after the existing single repair.
- `npm.cmd run verify:prompt-agent-provider` exited `1` at `hero.objective must use Simplified Chinese`, proving legal `FRAME` was rejected before implementation.

### GREEN

- `assertGeneratedChinese()` now accepts optional exact originals/identifiers only for the caller-provided context; the default path remains strict.
- Creative IR derives allowed originals only from `lockLevel === "exact"` facts. `Logo` is backed by brand/package facts, `SKU` by exact SKU facts, and `TEMU` by the trusted platform context.
- Provider and service validation pass the trusted platform context. Unrelated English still emits the existing repairable structured language issue and still receives at most one repair.
- The planner policy now requires manual `visualStyle` and `user_text` Style IR intent to be expressed in each slot's Simplified-Chinese `creativeDirection`, without copying raw English into artist-facing fields.
- `npm.cmd run verify:prompt-agent-provider` exited `0`.

## Important 2 — Manual style intent without raw English review/runtime text

### Root cause

`textStyleIr()` correctly preserved raw `user_text` for the planner, but `promptCompiler.atmosphereLines()` also inserted `constraints.visualStyle` directly. Pure English was generically replaced after rendering and lost its specific intent; mixed Chinese/English remained and failed the final gate. The same leak could occur when a manual style and image-reference Style IR were both present.

### RED

- Added compiler behavior for pure English `clean luxury`, mixed `高级 clean luxury`, and image-reference plus manual `clean pale blue commercial studio`.
- Added per-slot Chinese Creative IR assertions proving one slot cannot inherit another slot's translated direction.
- Added deterministic-slot behavior requiring the registered Chinese representation `遵循用户指定的风格方向`.
- Added runtime assertion proving manual raw style never enters `userPrompt` and exact `englishAdCopy` still appears once.
- First RED: `verify:prompt-compiler` exited `1` because the pure-English style section did not use the planner's Chinese Creative IR direction.
- Follow-up RED from Golden Set/compiler: `clean pale blue commercial studio` reached the final language gate when manual text coexisted with image-reference Style IR.
- Planner-policy RED: provider verification failed because no policy required manual style intent to be converted into Chinese Creative IR.

### GREEN

- Planner/hybrid slots render the current item's validated Chinese `creativeDirection` as the artist-facing visual style.
- Deterministic slots with a non-empty manual style use the fixed Chinese representation; raw manual text stays available to planner input and input fingerprinting but never enters review/runtime Prompt text.
- Removed the post-render whole-string English replacement; no machine translation or page-load behavior was added.
- Pure, mixed, and mixed-source cases, slot isolation, Golden Set, suite generation, and runtime exact-copy assertions all pass.

## Important 3 — semantic version bump and persisted-item compatibility

### Root cause

The compiler/manual-style semantics and Creative IR language contract changed while versions remained `prompt-compiler-v3`, `creative-ir-v2`, and provider contract `creative_ir.v1`. `startCompiledItemGeneration()` recompiled before establishing compatibility, so an old confirmed item could fail as a raw language/localization error or fall through to generic `PROMPT_PLAN_STALE`.

### RED

- Required provider contract `creative_ir.v2`, execution compiler `prompt-compiler-v4`, and Creative IR schema `creative-ir-v3` in provider/compiler/HTTP/visual-pilot tests.
- Persisted a confirmed item with v3/v2 versions and legacy English Creative IR, then attempted regeneration.
- `verify:prompt-optimization` exited `1`: expected `PROMPT_CONTRACT_VERSION_INCOMPATIBLE`, received raw `VALIDATION_ERROR`.
- `verify:visual-ontology-v2-integration` exited `1`: both arms still exposed the old semantic versions.
- UI behavior test verifies the actionable compatibility message is shown and no job is added.

### GREEN

- Bumped only the semantic contracts: provider `creative_ir.v2`, bundle `creative-ir-v3`, compiler `prompt-compiler-v4`. Other bundle versions are unchanged.
- Before any stale-package recompilation, confirmed-item generation now compares stored compiler/Creative IR versions with the current bundle.
- Old or missing semantic versions return HTTP 409 `PROMPT_CONTRACT_VERSION_INCOMPATIBLE` with `action: "replan"`, stored/required versions, structured version issues, and the user-facing instruction to regenerate and reconfirm the suite.
- The incompatibility path creates no partial generation job. Compatible items still use fingerprint/version-order-insensitive stale checks; other version/fact changes continue to return `PROMPT_PLAN_STALE`.
- The stored visual-constraint baseline remains intentionally v3/v2 as a compatibility fixture; current output is compared after only the explicit v4/v3 substitutions. V2/pilot/HTTP exact-version assertions use the current contracts.

## Minor consequence — FABE brand scrubber

### RED

- Added adapter behavior requiring `FRAME` to fail when absent from allowed fact originals and requiring `NOVA` to fail when only `FRAME` is verified.
- `verify:prompt-visual-constraints` exited `1`: no-fact `FRAME` was accepted because of the hard-coded scrubber.

### GREEN

- Removed the `FRAME` special case. FABE brand originals now come only from exact verified fact values; reference-only facts are excluded.
- Registered identifiers `SKU`, `Logo`, and `TEMU` retain the existing allowed-identifier semantics.
- Signed artifact validation still runs before rendering; signatures, source keys, rule provenance, tamper checks, and optimized-arm-only source mappings are unchanged.

## Verification evidence

Targeted commands exited `0` after the fixes:

- `npm.cmd run encoding:check`
- `npm.cmd run verify:prompt-slot-skills` — 213 cases
- `npm.cmd run verify:prompt-contract-runner` — 12 cases
- `npm.cmd run verify:prompt-agent-provider` — provider first attempt, one repair, terminal rejection, contract v2
- `npm.cmd run verify:prompt-visual-ir` — 27 cases
- `npm.cmd run verify:prompt-visual-provider` — 22 cases
- `npm.cmd run verify:prompt-compiler`
- `npm.cmd run verify:prompt-brief-claims` — 9 cases
- `npm.cmd run verify:prompt-copy-agent` — 19 cases
- `npm.cmd run verify:prompt-golden-set` — 6 fixtures, coverage/determinism 1, unauthorized claim rate 0
- `npm.cmd run verify:prompt-optimization` — old confirmed item compatibility and no partial job
- `npm.cmd run verify:prompt-suite-generation` — 54 cases
- `npm.cmd run verify:prompt-optimization-ui` — 191 cases
- `npm.cmd run verify:generation-state` — 17 cases
- `npm.cmd run verify:async-generation` — 68 cases
- `npm.cmd run verify:fidelity-provider` — 9 cases
- `npm.cmd run verify:fidelity-repair` — 10 cases
- `npm.cmd run verify:prompt-visual-constraints` — 12 rendered signed rules
- `npm.cmd run verify:visual-constraint-compiler` — 30 rules with signed-parent/budget checks
- `npm.cmd run verify:visual-ontology-v2-integration` — all arm/signature/adversarial checks
- `npm.cmd run verify:visual-pilot-experiment` — 36 cells, signed publication, current v4/v3 bundle
- `npm.cmd run verify:visual-ontology-pilot` — all 14 aggregate commands
- `npm.cmd run verify:http` — 42 cases against a script-created temporary PostgreSQL database

The final complete `npm.cmd run verify` exited `0`, including Mihomo A/B, all Prompt/HTTP/generation checks, the visual ontology aggregate, development visual prefill, and visual annotation workbench.

Environment notes:

- The first standalone HTTP attempt was blocked before health by missing `VISUAL_PILOT_APPROVAL_SECRET`; rerun used task-local test HMAC values and passed. No production secret was read.
- One `verify:async-generation` run inside a 21-command parallel batch hit its revision-start timing assertion. An isolated rerun passed 68 cases, and the sequential full `npm verify` passed the same command. No code was changed for this resource-contention observation.

## Self-review

- `git diff --check` is clean.
- No second Prompt representation was introduced.
- The final Chinese gate remains active and unrelated English still fails.
- `englishAdCopy` still reaches runtime exactly once; Chinese copy meaning is never assembled into `userPrompt`.
- One-repair behavior remains unchanged.
- Signed artifact verification and source provenance remain intact.
- No `package-lock.json` or unrelated user change is present in the change set.
- Planned commit title: `fix: close final Chinese prompt review findings`.

## Concerns

No unresolved functional concern. The two environment/timing observations above were both cleared by the required isolated/sequential verification paths.

## User-authorized deterministic manual-style residual fix

Date: 2026-08-17

Scope: only the residual deterministic `sourceType:user_text` behavior and its compiler-version consequence.

### Root cause

Planner/hybrid items have a validated Chinese `creativeDirection`, but deterministic items have no Creative IR. Compiler v4 therefore rendered every non-empty deterministic manual style as the same `遵循用户指定的风格方向`, so `clean luxury`, `industrial`, mixed `高级 clean luxury`, and specific Chinese input all became indistinguishable.

The existing concrete semantic value is `styleIr.composition.layoutFamily` (created from `visualStyle` by `textStyleIr()`). It can be used directly only when it is valid Chinese review text, with exact verified product originals/registered identifiers allowed. Pure or mixed unrelated English has no trustworthy Chinese semantic representation and must require user correction rather than translation or a generic placeholder.

### RED

- Compiler tests changed pure `industrial` and mixed `高级 clean luxury` deterministic inputs from the generic-label expectation to controlled rejection.
- Added valid Chinese `工业金属质感`, requiring that exact semantic text in review/runtime Prompt and forbidding the generic placeholder.
- Added exact English-copy count for the valid Chinese deterministic runtime Prompt.
- `verify:prompt-compiler` exited `1`: deterministic English/mixed inputs were not rejected.
- Service test persisted pure English `user_text`, then required a controlled code, actionable details, and preservation of prior Prompt items. `verify:prompt-optimization` exited `1` because planning incorrectly succeeded.
- HTTP test created deterministic-only plans for pure English, mixed English, and valid Chinese styles. Initial `verify:http` exited `1` because the English plans did not expose a correction contract.
- UI behavior test covers the same message/action path and retained editable state.
- Because this residual changes deterministic compiler output after committed v4 semantics, exact visual-pilot tests were changed to require `prompt-compiler-v5`. `verify:visual-ontology-v2-integration` exited `1` while production still emitted v4.

### GREEN

- Planner/hybrid behavior remains first-priority and unchanged: use the current slot's validated Chinese `creativeDirection`.
- Deterministic rendering now uses the existing `styleIr.composition.layoutFamily` (or `visualStyle` when no Style IR exists) when it passes the strict generated-Chinese check with exact verified originals/`Logo`/`SKU`/`TEMU` allowances.
- Valid Chinese style is preserved verbatim in the same single review/runtime Prompt.
- Pure/mixed unrelated English returns HTTP 400 `PROMPT_MANUAL_STYLE_CHINESE_REQUIRED` with `field: "visualStyle"`, `action: "edit_style"`, slot identity, structured language issue, and the Chinese instruction to edit the style and regenerate Prompt.
- Planning error wrapping now preserves only the safe actionable field/action/slot details. Failure occurs before item commit, so prior Prompt items remain unchanged.
- UI already surfaces the actionable message; no page-load translation, dependency, hidden English instruction, or second Prompt was added.
- Compiler version is now `prompt-compiler-v5`; `creative_ir.v2` and `creative-ir-v3` remain unchanged because their semantics did not change in this residual.
- The old grouped-claims fixture used an invalid English style despite testing SKU grouping; it now uses equivalent Chinese style. Explicit English/mixed rejection remains covered by the new tests.

### Verification

Fresh targeted passes:

- `npm.cmd run encoding:check`
- `npm.cmd run verify:prompt-agent-provider`
- `npm.cmd run verify:prompt-visual-ir`
- `npm.cmd run verify:prompt-visual-provider`
- `npm.cmd run verify:prompt-compiler`
- `npm.cmd run verify:prompt-optimization`
- `npm.cmd run verify:prompt-suite-generation` — 54 cases
- `npm.cmd run verify:prompt-optimization-ui` — 192 cases
- `npm.cmd run verify:prompt-copy-agent` — 19 cases
- `npm.cmd run verify:prompt-golden-set` — 6 fixtures, coverage/determinism 1
- `npm.cmd run verify:fidelity-provider` — 9 cases
- `npm.cmd run verify:prompt-visual-constraints` — compiler v5, 12 signed rule sources
- `npm.cmd run verify:visual-ontology-v2-integration`
- `npm.cmd run verify:visual-pilot-experiment` — v5/v3 package
- `npm.cmd run verify:http` — 42 cases, including two actionable 400 responses and successful Chinese deterministic style

Final `npm.cmd run verify` exited `0`, including Mihomo A/B, Prompt/generation/HTTP, signed visual aggregate, development prefill, and visual annotation workbench.

### Concerns

No unresolved concern. Arbitrary English remains blocked, valid Chinese intent remains specific, planner/hybrid Creative IR is unchanged, and exact English ad copy remains separate and appears once at runtime.
