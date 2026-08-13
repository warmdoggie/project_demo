# Hide Product Standardization Entry Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop reference-library cards from exposing the paused product-image standardization action while preserving the underlying standardization capability.

**Architecture:** Change the existing product-standardization UI contract from requiring a card trigger to forbidding one. Remove only the trigger markup, registration, and click binding from the reference-library renderer; retain the controller, modal, availability helper, backend endpoints, and scoped styles.

**Tech Stack:** Browser JavaScript, Node.js assertion scripts

## Global Constraints

- Reference-library cards must not render a “产品图标准化” button.
- Product selection, deletion, owner information, read-only state, and grid layout remain unchanged.
- Product standardization controller, modal, backend interface, and availability logic remain in place.
- Do not touch unrelated working-tree changes.

---

### Task 1: Remove the Reference-Card Standardization Entry

**Files:**
- Modify: `server/scripts/verifyProductImageStandardizationUi.js:109`
- Modify: `app.js:2268-2303`

**Interfaces:**
- Consumes: `renderReferenceLibrary(assets)` and the existing standardization controller/modal contracts.
- Produces: reference cards containing only their existing select and optional delete controls, with no standardization trigger.

- [ ] **Step 1: Write the failing UI contract**

Replace the current positive trigger assertion in `server/scripts/verifyProductImageStandardizationUi.js` with:

```js
assert.ok(
  !appSource.includes('data-standardize-asset="${escapeHtml(asset.id)}"'),
  "Reference cards do not expose the paused product standardization action"
);
```

Keep the assertions for `openProductStandardization`, modal markup, controller behavior, availability behavior, styles, and server delivery unchanged. This catches the specific regression: recreating the card entry while the underlying capability remains available for future use.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm.cmd run verify:product-standardization-ui`

Expected: FAIL at `Reference cards do not expose the paused product standardization action` because `app.js` still renders `data-standardize-asset`.

- [ ] **Step 3: Implement the minimal renderer change**

In `renderReferenceLibrary` inside `app.js`:

- Delete the `standardizeControl` declaration.
- Remove `${standardizeControl}` from `card.innerHTML`, leaving `${deleteControl}` immediately after the selection button.
- Delete the `standardizationTrigger` query and `registerTrigger` call.
- Delete the optional standardization click listener.

Do not remove `createProductStandardizationAvailability`, `openProductStandardization`, the modal, controller script, backend routes, or standardization styles.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `npm.cmd run verify:product-standardization-ui`

Expected: PASS with the script's JSON success output.

- [ ] **Step 5: Run related regression checks**

Run:

```powershell
npm.cmd run verify:reference-library
npm.cmd run verify:multi-upload
npm.cmd run verify:ui-v2
npm.cmd run encoding:check
git diff --check
```

Expected: every command exits with code 0.

- [ ] **Step 6: Inspect the surgical diff**

Run: `git diff -- server/scripts/verifyProductImageStandardizationUi.js app.js`

Expected: one test expectation is inverted and only the reference-card trigger markup/registration/click binding is removed from production code.

- [ ] **Step 7: Commit the verified change**

```powershell
git add server/scripts/verifyProductImageStandardizationUi.js app.js
git commit -m "fix: hide product standardization entry"
```
