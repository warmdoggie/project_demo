# Creative IR Claim Reference Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent unknown or pending claims from being emitted in Creative IR and recover one invalid provider response without weakening strict validation.

**Architecture:** Filter claims at the outbound planner boundary and expose an explicit ID allowlist. Keep the validator authoritative, but classify invalid claim references as narrowly repairable so the existing contract runner can request one constrained regeneration with trusted planner context.

**Tech Stack:** Node.js CommonJS, existing script-based verification harness, OpenAI-compatible chat-completions adapter.

## Global Constraints

- Do not rename persisted claim or fact IDs and do not migrate historical plans.
- Do not approve, map, or silently substitute pending or unknown claims.
- Keep the Creative IR response schema unchanged.
- Preserve strict final Creative IR validation and the existing one-repair-attempt limit.
- Touch only the planner boundary, validator diagnostics, and focused regression tests.

---

### Task 1: Filter and identify planner claims

**Files:**
- Modify: `server/scripts/verifyPromptAgentProvider.js`
- Modify: `server/agents/openaiCompatibleTemuPromptAgent.js`

**Interfaces:**
- Consumes: `input.claimRegistry: Array<{ claimId, status, ... }>`.
- Produces: provider payload fields `claimRegistry` containing only `verified` or `approved` entries and `allowedClaimIds: string[]` containing their exact IDs.

- [ ] **Step 1: Write the failing provider-payload test**

Add a scenario containing one approved claim and one pending claim. Capture the first provider request and assert that only the approved record is present in `claimRegistry`, only its ID is present in `allowedClaimIds`, and the system message requires exact allowlist copying while distinguishing Fact Registry IDs.

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `node server/scripts/verifyPromptAgentProvider.js`

Expected: FAIL because `allowedClaimIds` is absent, the pending claim is still exposed, or the exact policy is absent.

- [ ] **Step 3: Implement the minimal outbound filter**

In `plannerInput`, derive:

```js
const allowedClaims = (input.claimRegistry || [])
  .filter((claim) => ["verified", "approved"].includes(claim.status));
```

Use `allowedClaims` for the outbound `claimRegistry` and add:

```js
allowedClaimIds: allowedClaims.map((claim) => claim.claimId)
```

Add a planner policy sentence requiring every `copy.claimRefs` value to exactly copy `allowedClaimIds` and forbidding claim-shaped Fact Registry IDs unless explicitly present in that allowlist.

- [ ] **Step 4: Run the focused verification and confirm GREEN**

Run: `node server/scripts/verifyPromptAgentProvider.js`

Expected: PASS.

### Task 2: Repair invalid claim references once

**Files:**
- Modify: `server/scripts/verifyPromptAgentProvider.js`
- Modify: `server/agents/creativeIrValidator.js`
- Modify: `server/agents/openaiCompatibleTemuPromptAgent.js`

**Interfaces:**
- Produces validator error details `{ repairable: true, issues: [{ field, issueType: "claim_reference", expected, actual }] }` for invalid `copy.claimRefs`.
- Consumes those issues in the planner repair callback and sends `allowedClaimIds` plus trusted filtered planner context with the repair request.

- [ ] **Step 1: Write the failing repair-success test**

Configure the fake provider to return a valid Creative IR item with `claimRefs: ["claim_001"]` on its first call, inspect the second request, then return the same item with the approved allowlisted claim ID. Assert two provider calls, claim-specific repair instructions, available trusted planner context, and a successful final result that preserves the original objective and creative direction.

- [ ] **Step 2: Run the focused verification and confirm RED**

Run: `node server/scripts/verifyPromptAgentProvider.js`

Expected: FAIL with `VALIDATION_ERROR` after one provider call because invalid claim references are not yet repairable.

- [ ] **Step 3: Add structured repairable validation details**

For invalid claim references, retain the existing message and add a repairable issue per invalid ID:

```js
{
  repairable: true,
  invalidClaimRefs,
  issues: invalidClaimRefs.map((claimId) => ({
    field: `${slot.slotInstanceId || slot.id}.copy.claimRefs`,
    issueType: "claim_reference",
    expected: "an exact verified or approved claim ID",
    actual: claimId
  }))
}
```

- [ ] **Step 4: Add the narrow repair policy and trusted context**

Detect `claim_reference` issues before the general semantic branch. Tell the provider to change only invalid `claimRefs`, use only `allowedClaimIds`, and preserve all other Creative IR fields. Include the filtered planner contract data in the repair user payload so responses longer than the diagnostic preview can still be regenerated correctly.

- [ ] **Step 5: Run the focused verification and confirm GREEN**

Run: `node server/scripts/verifyPromptAgentProvider.js`

Expected: PASS.

### Task 3: Preserve strict failure after repair and run regressions

**Files:**
- Modify: `server/scripts/verifyPromptAgentProvider.js`

**Interfaces:**
- Confirms the contract runner still rejects a second response containing an unknown, pending, or fact-shaped claim ID.

- [ ] **Step 1: Add the strict-failure regression assertion**

Add a fake provider that returns the same invalid claim reference on both calls. Assert exactly two calls and final `VALIDATION_ERROR` with two recorded prompt attempts.

- [ ] **Step 2: Run the focused verification**

Run: `node server/scripts/verifyPromptAgentProvider.js`

Expected: PASS if Task 2 preserved the one-repair limit; otherwise FAIL and correct only the repair-loop behavior.

- [ ] **Step 3: Run claim and prompt regression suites**

Run:

```powershell
npm run verify:prompt-agent-provider
npm run verify:prompt-brief-claims
npm run verify:prompt-compiler
npm run verify:prompt-optimization
```

Expected: all commands exit 0.

- [ ] **Step 4: Inspect the final diff**

Run:

```powershell
git diff --check
git status --short
git diff -- server/agents/creativeIrValidator.js server/agents/openaiCompatibleTemuPromptAgent.js server/scripts/verifyPromptAgentProvider.js
```

Expected: no whitespace errors and every changed production line maps to the approved design.
