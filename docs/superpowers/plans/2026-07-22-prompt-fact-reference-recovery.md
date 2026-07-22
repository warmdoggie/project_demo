# Prompt Fact Reference Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Prevent valid creative planning responses from failing when the model adds a redundant fact_ prefix, while preserving strict rejection of genuinely unknown facts and making generation progress visible beside the action.

**Architecture:** The APIMart planner contract publishes exact allowed fact IDs and normalizes only a provably reversible fact_ prefix at the provider boundary. The shared validator remains strict. The review UI exposes local working and error feedback without changing the execution log.

**Tech Stack:** Node.js, CommonJS, browser JavaScript, repository verification scripts

## Global Constraints

- Do not rename existing fact registry IDs.
- Do not use fuzzy matching or guess unknown facts.
- Do not change model timeout, output length, or Provider configuration.
- Normalize only when removing one leading fact_ produces an exact registered ID.
- Preserve strict validation for all unresolved fact references.

---

### Task 1: Recover deterministic fact-reference prefix mistakes

**Files:**
- Modify: server/agents/creativeIrValidator.js
- Modify: server/agents/apimartTemuPromptAgent.js
- Modify: server/scripts/verifyPromptAgentProvider.js

**Interfaces:**
- Consumes: factRegistry.byId and Creative IR items[].copy.factRefs
- Produces: normalizeCreativeIrFactReferences(items, factRegistry)

- [ ] **Step 1: Write the failing regression test**

Add assertions that known fact_product_name becomes product_name, an already-correct brand_name stays unchanged, the source object is not mutated, and fact_invented_claim remains unresolved. Also inspect the fake planner request and assert it contains allowedFactIds and the exact-copy policy.

```js
const sourceItems = [{ copy: { factRefs: ["fact_product_name", "brand_name"] } }];
const normalized = normalizeCreativeIrFactReferences(sourceItems, registry);
expect(normalized[0].copy.factRefs.join(",") === "product_name,brand_name",
  "Planner boundary recovers a redundant fact_ prefix");
expect(normalized[0] !== sourceItems[0] && normalized[0].copy !== sourceItems[0].copy,
  "Recovery does not mutate provider output");
const unresolved = normalizeCreativeIrFactReferences([
  { copy: { factRefs: ["fact_invented_claim"] } }
], registry);
expect(unresolved[0].copy.factRefs[0] === "fact_invented_claim",
  "Unknown references remain visible to strict validation");
```

- [ ] **Step 2: Run test to verify RED**

Run: npm run verify:prompt-agent-provider

Expected: FAIL because normalizeCreativeIrFactReferences is not exported or allowedFactIds is absent.

- [ ] **Step 3: Write minimal implementation**

Add and export this helper from creativeIrValidator.js:

```js
function normalizeCreativeIrFactReferences(items, factRegistry) {
  const registry = factRegistry?.byId || {};
  return (Array.isArray(items) ? items : []).map((item) => {
    const refs = item?.copy?.factRefs;
    if (!Array.isArray(refs)) return item;
    return {
      ...item,
      copy: {
        ...item.copy,
        factRefs: refs.map((factId) => {
          if (registry[factId]) return factId;
          const candidate = typeof factId === "string" && factId.startsWith("fact_")
            ? factId.slice("fact_".length)
            : "";
          return candidate && registry[candidate] ? candidate : factId;
        })
      }
    };
  });
}
```

In apimartTemuPromptAgent.js, add allowedFactIds from factRegistry.facts to the planner contract and add this policy:

```js
"Every copy.factRefs entry must exactly copy an ID from allowedFactIds; never add prefixes or construct fact IDs."
```

Normalize the parsed items inside the runPromptContract validation callback before validateCreativeIr so contracted.data contains canonical IDs.

- [ ] **Step 4: Run tests to verify GREEN**

Run: npm run verify:prompt-agent-provider; npm run verify:prompt-contract-runner; npm run verify:prompt-optimization

Expected: all scripts exit 0.

- [ ] **Step 5: Commit**

```text
git add server/agents/creativeIrValidator.js server/agents/apimartTemuPromptAgent.js server/scripts/verifyPromptAgentProvider.js
git commit -m "fix: recover prompt fact reference prefixes"
```

### Task 2: Show planning progress and failure beside the approval button

**Files:**
- Modify: index.html
- Modify: promptOptimizationWorkspace.js
- Modify: styles.css
- Modify: server/scripts/verifyPromptOptimizationUi.js

**Interfaces:**
- Consumes: errors caught by approvePromptAnalysis()
- Produces: #temuAnalysisActionStatus live-region text and temporary button label

- [ ] **Step 1: Write the failing UI contract test**

```js
expect(html.includes('id="temuAnalysisActionStatus"'),
  "Analysis action exposes local progress feedback");
expect(workspace.includes('button.textContent = "正在生成 Prompt…"'),
  "Approval button exposes its working state");
expect(workspace.includes("temuAnalysisActionStatus"),
  "Approval failures render beside the action");
```

- [ ] **Step 2: Run test to verify RED**

Run: npm run verify:prompt-optimization-ui

Expected: FAIL because the local status element and button-label transitions do not exist.

- [ ] **Step 3: Write minimal implementation**

Wrap the approval button in index.html:

```html
<div class="temu-analysis-actions">
  <span id="temuAnalysisActionStatus" role="status" aria-live="polite"></span>
  <button type="button" class="primary-button" id="temuApproveAnalysis">确认并生成 Prompt</button>
</div>
```

In approvePromptAnalysis(), store the original label, disable the button with the label 正在生成 Prompt…, clear the local status, show the caught error in the local status, and restore the original label in the finally block. Clear stale local errors when rendering a new review. Add a compact action layout and error color in styles.css using existing theme variables.

- [ ] **Step 4: Run test to verify GREEN**

Run: npm run verify:prompt-optimization-ui

Expected: exits 0.

- [ ] **Step 5: Commit**

```text
git add index.html promptOptimizationWorkspace.js styles.css server/scripts/verifyPromptOptimizationUi.js
git commit -m "fix: show prompt planning action status"
```

### Task 3: Run the complete relevant regression suite

**Files:**
- Verify only; no planned production edits

**Interfaces:**
- Consumes: Tasks 1 and 2
- Produces: verification evidence for the registry, contract, workflow, and UI

- [ ] **Step 1: Run all affected verification scripts**

```text
npm run verify:prompt-agent-provider
npm run verify:prompt-contract-runner
npm run verify:prompt-brief-claims
npm run verify:prompt-optimization
npm run verify:prompt-optimization-ui
```

Expected: every command exits 0 with no failed assertion.

- [ ] **Step 2: Inspect the final scoped diff**

```text
git diff --check
git status --short
```

Expected: no whitespace errors; unrelated pre-existing files remain untouched.

