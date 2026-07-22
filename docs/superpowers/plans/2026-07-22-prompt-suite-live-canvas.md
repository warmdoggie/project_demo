# Prompt Suite Live Canvas Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Open the suite canvas immediately after Prompt jobs are created and stream all slot states into their stable artboards.

**Architecture:** Prompt submission navigates immediately using taskId. A task-level polling primitive repeatedly reads the persisted task projection, while the canvas converts promptSuite entries into a synthetic suite job and stops only when all slots are terminal.

**Tech Stack:** Browser JavaScript, task projection service, HTTP verification scripts

## Global Constraints

- Navigate after job creation, not after first success.
- Poll persisted task state, not Prompt-page memory.
- Cancel stale polling when tasks or views change.
- Render actual 1–6 slot count.

---

### Task 1: Task-level Prompt suite polling

**Files:** Modify generationLifecycle.js, server/scripts/verifyGenerationUi.js.

- [ ] Add failing tests for pollPromptSuiteTask updates, terminal detection, AbortSignal cancellation and no requests after terminal state.
- [ ] Run npm run verify:generation-ui and confirm failure.
- [ ] Implement pollPromptSuiteTask with fetchTask, onUpdate, intervalMs and signal. Treat succeeded, manual_review_required and failed entries as terminal.
- [ ] Export the function and run verify:generation-ui.
- [ ] Commit with message: feat: poll prompt suite tasks.

### Task 2: Immediate canvas handoff and live rendering

**Files:** Modify promptOptimizationWorkspace.js, app.js, server/scripts/verifyPromptOptimizationUi.js, server/scripts/verifyGenerationUi.js.

- [ ] Add failing assertions that openTask is called immediately after generate-suite returns and before Promise.allSettled; remove the successfulCount navigation condition.
- [ ] Add failing assertions that openTask starts task-level polling when promptSuite status is running.
- [ ] Run both UI verification scripts and confirm failure.
- [ ] Navigate immediately after the start response. In openTask, render the first promptSuite projection, start task polling, refetch GET /api/tasks/:id, rebuild promptSuiteDetail and render each update.
- [ ] Abort the prior task poll when another task opens and ignore stale open tokens.
- [ ] Run both UI verification scripts.
- [ ] Commit with message: feat: stream prompt suite progress in canvas.

### Task 3: Slot statuses, dynamic artboards and retry

**Files:** Modify app.js, styles.css, server/services/promptSuiteTaskView.js, server/scripts/verifyPromptSuiteGeneration.js, server/scripts/verifyGenerationUi.js.

- [ ] Add failing tests for 1, 4 and 6 entries, verifying status projection, Chinese stage labels, success/manual/failure counts and retry action on only the failed slot.
- [ ] Run verify:prompt-suite-generation and verify:generation-ui; confirm failure.
- [ ] Extend task projection with verificationStatus and latest attempt. Render only the required artboards, stable slot identity, stage overlays and failure retry button.
- [ ] Wire retry to the existing item regenerate endpoint and keep other artboards unchanged.
- [ ] Run focused tests and npm run verify:http.
- [ ] Commit with message: feat: add live prompt suite slot states.

### Task 4: Stage verification

- [ ] Run verify:generation-ui, verify:prompt-optimization-ui, verify:prompt-suite-generation and verify:http.
- [ ] Run npm run verify.
- [ ] Run git diff --check and confirm a clean worktree.

