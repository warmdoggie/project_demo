# Dynamic Rich Prompt Suite Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Support 1–6 user-defined Prompt slots and compile differentiated, complete Chinese creative briefs.

**Architecture:** The browser owns editable slot rows with stable instance IDs and optional user directions. The planner consumes those directions, a new suite validator rejects repeated or semantically invalid creative plans, and the compiler translates structured IR into a Chinese art-direction document while retaining machine details separately.

**Tech Stack:** Browser JavaScript, Node.js CommonJS services, repository verification scripts

## Global Constraints

- Slot count is 1–6.
- Existing slot catalog remains selectable.
- User directions must be preserved from form to final Prompt.
- Facts, claims, SKU and dimensions remain registry-controlled.
- One repair attempt is allowed for suite diversity failures.

---

### Task 1: Dynamic slot editor

**Files:** Modify index.html, promptOptimizationWorkspace.js, styles.css, server/scripts/verifyPromptOptimizationUi.js.

- [ ] Add failing UI assertions for add/remove controls, user-direction input, minimum one row, maximum six rows, and collection of userDirection.
- [ ] Run npm run verify:prompt-optimization-ui and confirm failure.
- [ ] Replace DEFAULT_SUITE_TYPES-only rendering with stateful slot rows. Generate IDs as suite_slot_01 through suite_slot_06, render a select, text input, and delete button, and add an Add slot button disabled at six rows.
- [ ] Make collectSuiteSlots return slotInstanceId, slotIndex, slotType and trimmed userDirection. Reset an existing plan whenever rows or directions change.
- [ ] Run npm run verify:prompt-optimization-ui and expect all assertions to pass.
- [ ] Commit with message: feat: support dynamic prompt suite slots.

### Task 2: Persist slot directions through planning

**Files:** Modify server/services/temuSuiteTemplate.js, server/services/promptOptimizationService.js, server/agents/apimartTemuPromptAgent.js, server/scripts/verifyPromptOptimization.js, server/scripts/verifyPromptAgentProvider.js.

- [ ] Add failing tests that a four-slot request preserves count, order, stable identities and each userDirection in the planner payload and stored plan.
- [ ] Run npm run verify:prompt-optimization and npm run verify:prompt-agent-provider; confirm failure.
- [ ] Extend slot normalization to accept userDirection as a trimmed string capped at 1000 characters.
- [ ] Include userDirection in selectedSlots and add the planner policy: “Treat each non-empty userDirection as a binding visual requirement unless it conflicts with verified facts.”
- [ ] Persist userDirection on Prompt items for audit and editing.
- [ ] Run both verification scripts and expect success.
- [ ] Commit with message: feat: preserve per-slot creative directions.

### Task 3: Suite diversity and semantic validation

**Files:** Create server/services/promptSuiteDiversity.js; create server/scripts/verifyPromptSuiteDiversity.js; modify package.json, server/agents/apimartTemuPromptAgent.js, server/agents/promptContractRunner.js.

**Interfaces:** validatePromptSuiteDiversity(items, slots) returns items or throws VALIDATION_ERROR with conflicting slot IDs and dimensions.

- [ ] Write failing cases for identical creative signatures, usage_scene without human/context interaction, comparison substituting two SKUs for before/after, product_detail without macro/detail composition, and a valid four-image eyelash suite.
- [ ] Add verify:prompt-suite-diversity to package.json and run it; confirm module-not-found failure.
- [ ] Implement creative signatures from layout, count, anchor, shot/view, background/environment, human presence, action and narrative type.
- [ ] Reject exact signature duplicates and cross-type pairs matching four of five core dimensions.
- [ ] Add slot semantic checks and expose structured issues so the existing contract runner can perform one repair attempt.
- [ ] Run npm run verify:prompt-suite-diversity, verify:prompt-agent-provider and verify:prompt-contract-runner.
- [ ] Commit with message: feat: enforce prompt suite diversity.

### Task 4: Complete Chinese creative brief compiler

**Files:** Modify server/services/promptCompiler.js, server/services/promptExecutionPackage.js, promptOptimizationWorkspace.js, server/scripts/verifyPromptCompiler.js, server/scripts/verifyPromptOptimizationUi.js, server/fixtures/prompt-golden-set.json.

- [ ] Add failing compiler assertions for the ten required Chinese sections, translated layout/camera/background vocabulary, included objective/creativeDirection/userDirection, per-slot prohibitions and absence of raw machine keys in the art-facing text.
- [ ] Add the user’s four-image eyelash brief as a golden fixture and assert four distinct objectives, scenes and compositions.
- [ ] Run verify:prompt-compiler and verify:prompt-golden-set; confirm failure.
- [ ] Add Chinese translation maps and render the ten sections in order. Keep raw IR on the execution package, not in the art-facing Prompt.
- [ ] Render a collapsed “技术详情” in the UI and keep the complete Chinese Prompt in the main editor.
- [ ] Run verify:prompt-compiler, verify:prompt-golden-set, verify:prompt-optimization and verify:prompt-optimization-ui.
- [ ] Commit with message: feat: compile complete Chinese creative briefs.

### Task 5: Stage verification

- [ ] Run npm run verify:prompt-suite-diversity, verify:prompt-agent-provider, verify:prompt-compiler, verify:prompt-golden-set, verify:prompt-optimization and verify:prompt-optimization-ui.
- [ ] Run npm run verify.
- [ ] Run git diff --check and confirm a clean worktree.

