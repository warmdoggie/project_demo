# Cross-Batch Suite Diversity Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent cross-batch creative collisions by assigning global per-slot diversity directives and automatically repairing only conflicting slots once.

**Architecture:** `promptSuiteDiversity.js` owns deterministic blueprint construction and conflict diagnostics. `apimartTemuPromptAgent.js` creates the blueprint before batching, forwards each directive into planner input, and performs one targeted merged-suite repair when a cross-batch conflict remains. The existing strict validator remains the final authority.

**Tech Stack:** Node.js CommonJS services, APIMart OpenAI-compatible chat API, browser JavaScript verification scripts

## Global Constraints

- Keep `PROMPT_AGENT_MAX_SLOTS_PER_REQUEST=2` batching behavior.
- Do not lower the `sameCount >= 4` diversity threshold.
- Add at most one merged-suite repair model call.
- Never change product facts, approved copy, reference assets, or `userDirection` during repair.
- Do not trigger image generation during Prompt planning or repair.

---

### Task 1: Global Diversity Blueprint

**Files:**
- Modify: `server/services/promptSuiteDiversity.js`
- Modify: `server/scripts/verifyPromptSuiteDiversity.js`

**Interfaces:**
- Produces: `buildSuiteDiversityBlueprint(slots): Record<string, DiversityDirective>`
- Produces: `describeSuiteDiversityConflict(error): { conflictingSlotIds, matchingDimensionKeys }`
- Consumes: slot objects containing `slotInstanceId`, `slotType`, `slotIndex`, and optional `skill`

- [ ] **Step 1: Write failing blueprint tests**

Add cases that create six slot instances, call `buildSuiteDiversityBlueprint`, and assert every directive contains `layoutType`, `productAnchor`, `shotType`, `viewAngle`, `backgroundType`, and `backgroundEnvironment`. Assert directive values are selected from each slot skill's allowlists and that no pair matches four or more core dimensions.

- [ ] **Step 2: Run the focused test and confirm RED**

Run: `npm run verify:prompt-suite-diversity`

Expected: FAIL because `buildSuiteDiversityBlueprint` is not exported.

- [ ] **Step 3: Implement the minimal deterministic allocator**

Use the slot skill allowlists plus rotating safe camera/background pools. For each slot in display order, score available combinations against already assigned directives and choose the candidate with the fewest matching core dimensions. Preserve product-count limits and use the slot's first legal value when only one choice exists.

The exported directive shape is:

```js
{
  slotInstanceId,
  layoutType,
  productAnchor,
  productCount,
  shotType,
  viewAngle,
  backgroundType,
  backgroundEnvironment,
  instruction: "本图必须采用……，并与其他图位形成明显构图区分。"
}
```

- [ ] **Step 4: Add structured conflict dimension keys**

Change the existing failure details from only `matchingDimensions: number` to also include:

```js
matchingDimensionKeys: ["layoutType", "productCount", "productAnchor", "camera", "background"]
```

Keep `repairable: true` and the existing Chinese user-facing message.

- [ ] **Step 5: Run focused tests and commit**

Run: `npm run verify:prompt-suite-diversity && npm run encoding:check`

Expected: all cases pass.

Commit: `feat: allocate global suite diversity directives`

---

### Task 2: Cross-Batch Targeted Repair

**Files:**
- Modify: `server/agents/apimartTemuPromptAgent.js`
- Modify: `server/scripts/verifyPromptAgentProvider.js`

**Interfaces:**
- Consumes: `buildSuiteDiversityBlueprint(input.slots)`
- Adds planner input field: `diversityDirective`
- Produces: `repairMergedSuiteConflict({ input, merged, error, requestCompletion, blueprint })`

- [ ] **Step 1: Write the cross-batch reproduction test**

Create four slots split into two requests. Make both batches return schema-valid Creative IR, but return the same layout, anchor, camera, and background for slot 1 and slot 3. Configure the next mocked provider response as a corrected item for slot 3.

Assert:

```js
expect(providerCalls).toBe(3);
expect(result.items).toHaveLength(4);
expect(result.items.find((item) => item.slotInstanceId === "suite_slot_03").camera.viewAngle).not.toBe("front_three_quarter");
```

Also assert the third request contains only `suite_slot_03`, the conflicting dimension names, the full-suite summary, and the slot's `diversityDirective`.

- [ ] **Step 2: Run the provider test and confirm RED**

Run: `npm run verify:prompt-agent-provider`

Expected: FAIL with the existing “套图创意过度相似” validation error after the two batches merge.

- [ ] **Step 3: Forward the global blueprint into every batch**

Build the blueprint once before splitting. Attach the relevant directive to each slot passed into recursive batch calls. Include it in `plannerInput().selectedSlots` and add this planner policy:

```text
Each diversityDirective is binding. Follow its layout, anchor, camera and background assignments unless they conflict with verified product facts or the user's explicit direction.
```

- [ ] **Step 4: Correct semantic repair instructions**

For `creative_ir` semantic failures, replace “Repair JSON structure only; do not change creative facts” with an instruction that allows changing only the listed creative fields while keeping facts, copy references, assets, and user direction locked. Schema-only failures retain the existing structure-only instruction.

- [ ] **Step 5: Add one merged-suite targeted repair**

Wrap the post-merge `validatePromptSuiteDiversity` call. On a repairable conflict, select the later conflicting slot, submit one request containing only that slot plus the conflict dimensions, blueprint directive, other-slot summaries, fact registries, and output contract. Validate the returned item with `validateCreativeIr`, replace that slot in the merged result, and run full-suite validation again. Do not catch or retry a second failure.

- [ ] **Step 6: Verify request accounting and immutable fields**

Assert the merged meta contains all three Provider request IDs and attempts. Assert product identity asset IDs, approved copy references, fact references, and `userDirection` are unchanged after repair.

- [ ] **Step 7: Run focused tests and commit**

Run: `npm run verify:prompt-agent-provider && npm run verify:prompt-contract-runner && npm run verify:prompt-suite-diversity`

Expected: all cases pass.

Commit: `fix: repair cross-batch suite diversity conflicts`

---

### Task 3: User-Facing Recovery and Regression

**Files:**
- Modify: `promptOptimizationWorkspace.js`
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `server/scripts/verifyPromptOptimization.js`

**Interfaces:**
- Consumes API errors with `details.conflictingSlotIds` and `details.matchingDimensionKeys`
- Preserves existing `approvePromptAnalysis()` button `finally` recovery

- [ ] **Step 1: Write failing UI assertions**

Assert `approvePromptAnalysis()` sets the working copy to “正在规划套图差异…”, displays “检测到构图重复，正在自动调整冲突图位…” when the API returns repair progress metadata, and always restores the original button label and enabled state in `finally`.

- [ ] **Step 2: Run UI test and confirm RED**

Run: `npm run verify:prompt-optimization-ui`

Expected: FAIL because the new stage copy is absent.

- [ ] **Step 3: Implement concise progress and terminal error copy**

Use the existing action-status element. Preserve the current `finally` block. When a final diversity error remains, map slot instance IDs to visible “第 N 张” labels and show:

```text
第 1 张与第 3 张的构图、镜头和背景仍然重复，系统已自动调整一次但未通过。请修改其中一张的“本张补充要求”后重试。
```

Do not expose raw field keys in the default message.

- [ ] **Step 4: Run service and UI regressions**

Run:

```text
npm run verify:prompt-optimization-ui
npm run verify:prompt-optimization
npm run verify:prompt-agent-provider
npm run verify:prompt-suite-diversity
```

Expected: all pass.

- [ ] **Step 5: Run the complete verification suite**

Run: `npm run verify`

Expected: exit code 0, including `verify:http`, `verify:phase3`, and `verify:phase4`.

- [ ] **Step 6: Commit**

Commit: `fix: recover prompt planning from suite similarity`
