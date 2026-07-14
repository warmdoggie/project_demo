# Suite Candidate Count and Assistant Card Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a suite request choose one to six candidate images, enforce that limit end-to-end, and visually align the generation-status card with the assistant controls.

**Architecture:** The suite form owns a `#suiteCandidateCount` select. Submission, task recovery, empty-state copy, button text, and assistant copy all derive from that value. The server rejects counts outside one through six, while the existing slot runner remains responsible for producing exactly one persisted result for each requested slot. The assistant status message becomes a rounded inner card using the same surface and typography scale as adjacent controls.

**Tech Stack:** Static HTML/CSS, browser JavaScript, Node.js service layer, existing Node verification scripts.

## Global Constraints

- Suite candidate count is an integer from 1 through 6; the default remains 6.
- Root UI files and `ui-redesign-liquid-glass/` promoted copies stay byte-identical.
- Existing single-image and revision jobs remain one image per job.
- Do not modify unrelated dirty-worktree files.

---

### Task 1: Prove and enforce the count boundary

**Files:**
- Modify: `server/scripts/verifyAsyncGeneration.js`
- Modify: `server/services/generationService.js`

- [x] Write a failing verification that a suite request for 7 candidates returns `VALIDATION_ERROR`.
- [x] Run it and confirm the current service accepts 7.
- [ ] Limit `requestedCount` validation to 1–6 and update its validation message.
- [ ] Re-run the asynchronous-generation verification.

### Task 2: Make the suite form count-driven

**Files:**
- Modify: `index.html`, `app.js`
- Modify: `ui-redesign-liquid-glass/index.html`, `ui-redesign-liquid-glass/app.js`
- Modify: `server/scripts/verifyGenerationUi.js`

- [x] Write failing assertions for the selector and removal of the hard-coded suite request count.
- [x] Run the assertions and confirm they fail.
- [ ] Add a 1–6 select beside the ratio field.
- [ ] Read it for submission, task re-opening, dynamic labels, and empty-state/assistant text.
- [ ] Verify root/mirror parity and static UI assertions.

### Task 3: Align the assistant status card

**Files:**
- Modify: `styles.css`, `ui-redesign-liquid-glass/styles.css`
- Modify: `server/scripts/verifyGenerationUi.js`

- [x] Write a failing assertion for explicit rounded assistant-status styling.
- [ ] Give `.assistant-message` a unified rounded inner surface, compact icon alignment, and title/body spacing.
- [ ] Re-run UI verification and visual browser acceptance.
