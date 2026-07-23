# Default Sidebar and Auth Drag Fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Render the sidebar collapsed on every page load and prevent login password selection drags from dismissing the auth modal.

**Architecture:** Put the sidebar's initial state in server-delivered HTML so no expanded frame is painted before JavaScript runs. Remove auth backdrop dismissal entirely, leaving the existing close button and successful login as the two modal-closing paths.

**Tech Stack:** Static HTML, browser JavaScript, Node.js verification scripts.

## Global Constraints

- Refreshing the page always restores the collapsed sidebar state.
- Manual sidebar expansion remains available for the current page lifetime.
- Clicking the auth backdrop never closes the login modal.
- The close button and successful login continue to close the modal.
- Authentication APIs, password values, and mobile navigation remain unchanged.

---

## File Structure

- Modify `index.html`: own the sidebar's initial rendered class and accessibility state.
- Modify `app.js`: remove the auth backdrop dismissal listener without changing form submission.
- Modify `server/scripts/verifyUiV2.js`: verify both UI contracts from the shipped HTML and JavaScript.

### Task 1: Render the Sidebar Collapsed Initially

**Files:**
- Modify: `index.html:8-18`
- Test: `server/scripts/verifyUiV2.js`

**Interfaces:**
- Consumes: existing `.app-shell.sidebar-collapsed` CSS and the `#sidebarToggle` click handler.
- Produces: initial `.app-shell` state containing `sidebar-collapsed` and toggle state `aria-expanded="false"`.

- [ ] **Step 1: Add failing initial-state assertions**

Add these assertions before the final case output in `server/scripts/verifyUiV2.js` and update the reported case count from 30 to 33:

```js
expect(html.includes('<div class="app-shell sidebar-collapsed">'), "Sidebar should be collapsed in the initial HTML");
expect(/id="sidebarToggle"[^>]*aria-expanded="false"/.test(html), "Collapsed sidebar toggle should start with accurate accessibility state");
expect(appJs.includes('classList.toggle("sidebar-collapsed")'), "Sidebar should remain manually expandable after the initial collapse");
```

- [ ] **Step 2: Run the UI verification and verify RED**

Run: `npm run verify:ui-v2`

Expected: FAIL with `Sidebar should be collapsed in the initial HTML`.

- [ ] **Step 3: Set the initial sidebar state in HTML**

Change the app shell and toggle markup in `index.html`:

```html
<div class="app-shell sidebar-collapsed">
```

```html
<button type="button" class="sidebar-toggle" id="sidebarToggle" aria-label="Toggle sidebar" aria-expanded="false">
```

Do not add a load-time JavaScript toggle or local-storage persistence.

- [ ] **Step 4: Run the UI verification and verify GREEN**

Run: `npm run verify:ui-v2`

Expected: PASS with JSON containing `"ok": true` and `"cases": 33`.

- [ ] **Step 5: Commit the initial sidebar change**

```powershell
git add -- index.html server/scripts/verifyUiV2.js
git commit -m "fix: collapse sidebar by default"
```

### Task 2: Remove Auth Backdrop Dismissal

**Files:**
- Modify: `app.js:734-765`
- Test: `server/scripts/verifyUiV2.js`

**Interfaces:**
- Consumes: `hideAuthModal`, `#authClose`, and the existing `loginUser` success flow.
- Produces: an auth controller with no modal-backdrop click listener.

- [ ] **Step 1: Add failing auth dismissal assertions**

Create bounded source sections and add these assertions before the final output in `server/scripts/verifyUiV2.js`; update the reported case count from 33 to 36:

```js
const authControlsSection = appJs.slice(
  appJs.indexOf("function initAuthControls()"),
  appJs.indexOf("function workflowAssets")
);
const loginUserSection = appJs.slice(
  appJs.indexOf("async function loginUser"),
  appJs.indexOf("async function logoutUser")
);
expect(!authControlsSection.includes('document.querySelector("#authModal")'), "Auth controls should not bind backdrop dismissal");
expect(authControlsSection.includes('close?.addEventListener("click", hideAuthModal)'), "Auth close button should remain the manual dismissal control");
expect(loginUserSection.includes("hideAuthModal();"), "Successful login should still dismiss the auth modal");
```

- [ ] **Step 2: Run the UI verification and verify RED**

Run: `npm run verify:ui-v2`

Expected: FAIL with `Auth controls should not bind backdrop dismissal`.

- [ ] **Step 3: Delete only the backdrop listener**

In `initAuthControls`, remove:

```js
const modal = document.querySelector("#authModal");
```

and:

```js
modal?.addEventListener("click", (event) => {
  if (event.target === modal) hideAuthModal();
});
```

Keep this line unchanged:

```js
close?.addEventListener("click", hideAuthModal);
```

- [ ] **Step 4: Run focused checks and verify GREEN**

Run: `npm run verify:ui-v2`

Expected: PASS with JSON containing `"ok": true` and `"cases": 36`.

Run: `node --check app.js`

Expected: exit code `0` with no syntax errors.

- [ ] **Step 5: Commit the auth drag fix**

```powershell
git add -- app.js server/scripts/verifyUiV2.js
git commit -m "fix: keep auth modal open during drag selection"
```

### Task 3: Final Regression Verification

**Files:**
- Verify only; no production files added.

**Interfaces:**
- Consumes: the completed HTML and auth-controller changes.
- Produces: fresh verification evidence for branch completion.

- [ ] **Step 1: Run relevant regression checks**

Run:

```powershell
npm run encoding:check
npm run verify:ui-v2
npm run verify:generation-ui
npm run verify:http
```

Expected: every command exits `0`; UI V2 reports 36 passing cases, and the other verification scripts report `"ok": true`.

- [ ] **Step 2: Check syntax and diff scope**

Run:

```powershell
node --check app.js
git diff --check HEAD~2..HEAD
git status --short
```

Expected: no syntax or whitespace errors; only pre-existing unrelated untracked files remain.
