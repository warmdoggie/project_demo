# Prompt Workspace Light Surfaces Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Remove hard-coded dark surfaces from the Prompt analysis and execution-log regions so the workspace uses one consistent light visual system.

**Architecture:** Keep the existing DOM and behavior unchanged. Replace dark component colors with shared light surface variables and add source-level UI regression assertions.

**Tech Stack:** HTML, CSS, browser JavaScript, Node.js verification scripts.

## Global Constraints

- Use one light visual system; do not add day/night theme branching.
- Preserve analysis, review, log expansion, scrolling, and generation behavior.
- Do not change other pages or backend business logic.

---

### Task 1: Convert Prompt review surfaces to the unified light palette

**Files:**
- Modify: `server/scripts/verifyPromptOptimizationUi.js`
- Modify: `styles.css`

**Interfaces:**
- Consumes: `.temu-prompt-run-log`, `.temu-analysis-review`, `.temu-analysis-columns article`, `.temu-claim-review`, `.temu-run-stage`, and `.temu-run-stage-body pre`.
- Produces: Light surfaces using `--surface-raised`, `--line`, `--text`, and `--muted`.

- [ ] **Step 1: Write the failing UI regression assertions**

Add after the existing `.temu-prompt-run-log` assertion:

```js
expect(!styles.includes("background: rgba(21, 29, 53, .72)"), "Analysis review does not retain a hard-coded dark surface");
expect(!styles.includes("background: rgba(7, 12, 20, 0.5)"), "Prompt run log does not retain a hard-coded dark surface");
expect(styles.includes(".temu-analysis-review") && styles.includes("background: var(--surface-raised)"), "Prompt review uses the shared light surface");
```

- [ ] **Step 2: Run the test and verify it fails**

Run `npm run verify:prompt-optimization-ui`.

Expected: FAIL with `Analysis review does not retain a hard-coded dark surface`.

- [ ] **Step 3: Implement the light component palette**

Use these visual properties while retaining existing layout declarations:

```css
.temu-prompt-run-log {
  border-color: var(--line);
  background: var(--surface-raised);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .72);
}

.temu-run-execution,
.temu-run-stage {
  border-color: var(--line);
}

.temu-run-stage-body pre {
  border: 1px solid var(--line);
  color: var(--text);
  background: rgba(239, 243, 250, .86);
}

.temu-analysis-review {
  border-color: var(--line);
  color: var(--text);
  background: var(--surface-raised);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .76);
}

.temu-analysis-columns article,
.temu-claim-review {
  border-color: var(--line);
  background: rgba(255, 255, 255, .5);
}
```

- [ ] **Step 4: Run focused verification**

Run `npm run verify:prompt-optimization-ui` and `npm run verify:ui-v2`.

Expected: both commands exit with code 0.

- [ ] **Step 5: Inspect the local workspace visually**

Open `http://localhost:3000` and confirm the analysis review and run log are light; text and JSON previews are readable; scrolling and stage expansion still work.

- [ ] **Step 6: Review the final diff**

Run `git diff --check` and `git diff -- styles.css server/scripts/verifyPromptOptimizationUi.js`.

Expected: no whitespace errors and no unrelated selectors changed.
