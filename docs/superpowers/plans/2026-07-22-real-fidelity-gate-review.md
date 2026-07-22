# Real Fidelity Gate and Chinese Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Require real visual fidelity verification for paid generation and present actionable Chinese review states without repeated reference images.

**Architecture:** Runtime readiness prevents paid generation with Mock fidelity. Generation jobs enter a verifying state after image creation; the verifier’s match/mismatch/unknown checks determine passed, failed or manual-review status, which is persisted into the task projection and rendered by the canvas.

**Tech Stack:** Node.js provider services, APIMart/OpenAI-compatible vision API, browser JavaScript

## Global Constraints

- Mock fidelity remains test-only.
- Paid APIMart generation cannot silently use Mock verification.
- Required mismatch fails; required unknown requires manual review.
- Raw checks remain immutable and auditable.
- Default result view shows only the generated image.

---

### Task 1: Fidelity runtime readiness

**Files:** Modify server/config/validateRuntimeConfig.js, server/config/providerReadiness.js, .env.example, server/scripts/verifyRuntimeConfig.js.

- [ ] Add failing tests for AI_PROVIDER=apimart with missing or mock fidelity configuration, and a ready APIMart vision configuration.
- [ ] Run npm run verify:config and confirm failure.
- [ ] Add fidelity readiness with FIDELITY_PROVIDER, FIDELITY_BASE_URL, FIDELITY_API_KEY, FIDELITY_MODEL and FIDELITY_PATH.
- [ ] Reject paid generation readiness when fidelity is mock or incomplete; retain mock/mock test mode.
- [ ] Document exact variables in .env.example.
- [ ] Run verify:config and commit with message: feat: require fidelity readiness for paid generation.

### Task 2: Strict persisted fidelity state

**Files:** Modify server/providers/fidelityProvider.js, server/services/productFidelityService.js, server/services/generationRunner.js, server/services/generationState.js, server/services/promptSuiteTaskView.js, server/scripts/verifyFidelityProvider.js, server/scripts/verifyAsyncGeneration.js.

- [ ] Add failing tests for all-match passed, any-required-mismatch failed, required-unknown manual_review_required, provider provenance persistence and retry diagnostics.
- [ ] Run verify:fidelity-provider and verify:async-generation; confirm failure.
- [ ] Normalize required checks and compute the three-state verdict. Persist provider, model, execution time, immutable checks and Chinese reasons.
- [ ] Set the slot to verifying after asset save; only passed becomes succeeded. Preserve failed and manual-review versions for audit but exclude them from automatic success count.
- [ ] Add failed check repair instructions to a retry Prompt without changing locked facts.
- [ ] Run focused tests and commit with message: feat: enforce real product fidelity gate.

### Task 3: Chinese review and compact evidence

**Files:** Modify promptOptimizationWorkspace.js, app.js, styles.css, server/scripts/verifyPromptOptimizationUi.js, server/scripts/verifyGenerationUi.js.

- [ ] Add failing UI assertions for Chinese check labels, generated-image-only default layout, collapsed fidelity evidence, Provider trace and absence of repeated standard-image columns.
- [ ] Run both UI verification scripts and confirm failure.
- [ ] Add the approved machine-key to Chinese-label map. Render generated result at full width and place standard images, raw keys, provider/model, execution ID and time in a details element named 保真依据.
- [ ] Render passed, manual-review and failed states with retry; require a reason for human review and preserve raw checks.
- [ ] Run both UI tests and commit with message: feat: localize fidelity review experience.

### Task 4: Real-provider contract verification

**Files:** Modify server/scripts/verifyFidelityProvider.js and provider integration documentation.

- [ ] Add isolated HTTP contract tests that send standard and generated images and validate strict JSON, required keys, provenance and timeout classification without paid live calls.
- [ ] Run verify:fidelity-provider and verify:providers.
- [ ] Run one explicitly approved minimal live smoke test only if valid credentials and model configuration are present; otherwise report configuration as the only remaining external verification.
- [ ] Commit with message: test: verify fidelity provider contract.

### Task 5: Stage verification

- [ ] Run verify:config, verify:fidelity-provider, verify:async-generation, verify:prompt-suite-generation, verify:prompt-optimization-ui and verify:generation-ui.
- [ ] Run npm run verify.
- [ ] Run git diff --check and confirm a clean worktree.

