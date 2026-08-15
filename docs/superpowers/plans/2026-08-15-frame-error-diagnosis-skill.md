# FRAME Error Diagnosis Skill Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the workspace activation `context.isCurrent` regression and add a project-level Skill that records only evidence-backed FRAME error fixes.

**Architecture:** Restore the missing lifecycle callback at its producer and protect the contract with a coordinator regression test. Keep the Skill entry point small; route detailed, searchable incidents to an error catalog and route catalog updates to a separate maintenance workflow.

**Tech Stack:** Node.js 22, CommonJS verification scripts, Markdown Agent Skills, YAML UI metadata, Python Skill validation tools.

## Global Constraints

- Create the Skill at `.agents/skills/diagnosing-frame-errors/`.
- Do not modify unrelated existing working-tree changes.
- Do not use optional chaining to hide the missing `isCurrent` contract.
- Add only incidents supported by production diffs plus regression tests or verification scripts.
- Do not add executable Skill scripts in the first version.
- Do not claim an unexecuted verification passed.

---

### Task 1: Protect and restore the workspace lifecycle context contract

**Files:**
- Modify: `server/scripts/verifyWorkspaceCoordinator.js`
- Modify: `workspaceCoordinator.js:162-164`

**Interfaces:**
- Consumes: `createWorkspaceCoordinator(options)` and `renderWorkspace(workspace, context)`.
- Produces: activation render contexts with `isCurrent(): boolean`, matching the existing refresh context contract.

- [ ] **Step 1: Add the failing activation-context test**

Insert this test before `main()` in `server/scripts/verifyWorkspaceCoordinator.js`:

```js
async function verifyActivationRenderContextTracksCurrentWorkspace() {
  const contexts = [];
  const coordinator = createWorkspaceCoordinator({
    currentUserId: "user_a",
    draftStore: {
      get: async (_userId, id) => ({ id, userId: "user_a", workflowType: "suite" }),
      put: async () => {},
      delete: async () => {}
    },
    loadServerTask: async () => { throw new Error("No server task expected"); },
    saveActiveView: async () => {},
    renderWorkspace: async (_workspace, context) => contexts.push(context)
  });

  await coordinator.activate({ source: "local-draft", id: "draft_context_a", workflowType: "suite" });
  assert.equal(typeof contexts[0].isCurrent, "function");
  assert.equal(contexts[0].isCurrent(), true);

  await coordinator.activate({ source: "local-draft", id: "draft_context_b", workflowType: "suite" });
  assert.equal(contexts[0].isCurrent(), false);
  assert.equal(contexts[1].isCurrent(), true);
  coordinator.dispose();
}
```

Call it in `main()` and change the reported case count from `98` to `99`.

- [ ] **Step 2: Run the focused verification and confirm RED**

Run:

```powershell
npm run verify:workspace-coordinator
```

Expected: FAIL at `typeof contexts[0].isCurrent` because the activation path currently omits the callback.

- [ ] **Step 3: Restore the callback at the context producer**

Change the activation render call in `workspaceCoordinator.js` to:

```js
await renderWorkspace(workspace, {
  workspaceRef: nextRef,
  token,
  signal: controller.signal,
  isCurrent: () => !disposed && token === activeToken && !controller.signal.aborted
});
```

Do not modify the existing `app.js` consumer.

- [ ] **Step 4: Run focused and UI contract verification and confirm GREEN**

Run:

```powershell
npm run verify:workspace-coordinator
npm run verify:multi-task-workspace-ui
npm run encoding:check
```

Expected: all commands exit `0`; the coordinator reports `{ "ok": true, "cases": 99 }`.

- [ ] **Step 5: Inspect the surgical diff and commit**

Run:

```powershell
git diff --check -- workspaceCoordinator.js server/scripts/verifyWorkspaceCoordinator.js
git diff -- workspaceCoordinator.js server/scripts/verifyWorkspaceCoordinator.js
git add -- workspaceCoordinator.js server/scripts/verifyWorkspaceCoordinator.js
git commit -m "fix: restore workspace activation currency contract"
```

Expected: only the regression test, case count, and missing context callback are changed.

---

### Task 2: Scaffold and author the project error-diagnosis Skill

**Files:**
- Create: `.agents/skills/diagnosing-frame-errors/SKILL.md`
- Create: `.agents/skills/diagnosing-frame-errors/agents/openai.yaml`
- Create: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`
- Create: `.agents/skills/diagnosing-frame-errors/references/maintenance-workflow.md`

**Interfaces:**
- Consumes: FRAME error text, affected workflow/module, reproduction evidence, Git history, and verification output.
- Produces: a diagnosis route and a fixed-field catalog entry only after a verified repair.

- [ ] **Step 1: Record the pre-Skill failure evidence**

Use the Task 1 RED result and commits `f1b005b7` and `eb3c79e` as the baseline evidence: the producer contract was added, later silently dropped during a lifecycle rewrite, and the consumer error was mislabeled as a draft-save failure. Also record these observable failure patterns that the Skill must prevent:

```text
- treating UI wrapper text as the root cause;
- patching a consumer with optional chaining instead of restoring a producer contract;
- recording a repair before a regression test and verification exist;
- copying every fix commit into a catalog without reusable diagnostic value.
```

- [ ] **Step 2: Scaffold the Skill with the official generator**

Run:

```powershell
python 'C:\Users\EDY\.codex\skills\.system\skill-creator\scripts\init_skill.py' diagnosing-frame-errors --path '.agents\skills' --resources references --interface 'display_name=FRAME 报错诊断与修复' --interface 'short_description=定位 FRAME 报错根因并沉淀已验证修复' --interface 'default_prompt=Use $diagnosing-frame-errors to diagnose this FRAME error and record the fix after verification.'
```

Expected: the Skill directory, `SKILL.md`, `agents/openai.yaml`, and `references/` directory are created; no example files or assets are created.

- [ ] **Step 3: Replace the generated `SKILL.md` with the minimal routing contract**

The final file must use this frontmatter and section contract:

```markdown
---
name: diagnosing-frame-errors
description: Use when FRAME shows a page error, server exception, failed verification, stale workspace state, misleading error copy, or when a verified FRAME repair must be added to the project error catalog.
---

# Diagnosing FRAME Errors

## Overview

Treat displayed copy as a symptom, trace the failing value or state to its producer, and add knowledge to the catalog only after a regression test proves the repair.

**REQUIRED SUB-SKILL:** Use systematic-debugging for root-cause investigation.
**REQUIRED SUB-SKILL:** Use test-driven-development before production changes.
**REQUIRED SUB-SKILL:** Use verification-before-completion before reporting success.

## Route the Request

| Need | Read |
| --- | --- |
| Match a known error, module, status code, or symptom | `references/error-catalog.md` |
| Add, merge, replace, or retire a catalog entry | `references/maintenance-workflow.md` |

## Required Workflow

1. Capture the full error and reliable reproduction. Separate displayed wrapper copy from the underlying exception.
2. Trace the bad value or stale state backward across component boundaries and compare the failing path with a working sibling path.
3. State one root-cause hypothesis and test it with the smallest relevant observation.
4. Write a regression test that fails for the identified cause, then implement the smallest producer-side repair.
5. Run focused verification and risk-matched regression checks.
6. After verification passes, search the catalog and update it using the maintenance workflow.

## Evidence Gate

A catalog entry requires all three: a reproducible symptom, a demonstrated root cause, and a regression check that fails before the fix and passes after it. Otherwise report the investigation without adding an entry.

## Common Mistakes

| Mistake | Correction |
| --- | --- |
| Treating UI copy as the root cause | Preserve the underlying exception and trace its origin. |
| Adding optional chaining around a missing required callback | Restore the producer contract and test it. |
| Cataloging every `fix:` commit | Keep only reusable, evidence-backed diagnoses. |
| Writing a debugging diary | Store searchable symptoms, causes, repairs, and verification. |
```

Keep `SKILL.md` under 500 words and use relative Markdown links for both reference files in the actual routing table.

- [ ] **Step 4: Author the maintenance workflow with an exact entry schema**

`references/maintenance-workflow.md` must require this schema for every incident:

```markdown
## `<searchable error or symptom>`

- Module:
- Trigger:
- Error signature:
- Misleading wrapper:
- Root cause:
- Fix:
- Regression test:
- Verification:
- Evidence:
- Confirmed:
- Supersedes:
```

Define `Supersedes` as `None` when no older entry is replaced. Require maintainers to search before appending, merge identical causes, split identical messages with different causes, and remove or mark outdated verification commands.

- [ ] **Step 5: Populate four evidence-backed initial catalog entries**

Create concise entries for exactly these verified patterns:

1. `草稿未保存：context.isCurrent is not a function`
   - Modules: `app.js`, `workspaceCoordinator.js`.
   - Evidence: commits `f1b005b7`, `eb3c79e`, and the Task 1 repair commit.
   - Tests: `npm run verify:workspace-coordinator`, `npm run verify:multi-task-workspace-ui`.
2. Selected history images produce only one browser download or compete for navigation.
   - Modules: `app.js`, `historySelection.js`.
   - Evidence: commits `b701636`, `9021d12`.
   - Tests: `npm run verify:history-selection`, `npm run verify:history-ui`.
3. Adoption metrics from an older refresh or previous identity overwrite the current workspace.
   - Modules: `workspaceRefreshCoordinator.js`, `app.js`.
   - Evidence: commit `656a2c9`.
   - Tests: `npm run verify:generation-adoption-metrics-ui`, `npm run verify:workspace-ui`.
4. A target render failure leaves the coordinator attached to the failed target instead of the retained previous draft.
   - Module: `workspaceCoordinator.js`.
   - Evidence: commit `8031caa`.
   - Test: `npm run verify:workspace-coordinator`.

For fields not applicable, write `None`; do not invent runtime wording absent from the evidence.

- [ ] **Step 6: Regenerate UI metadata from final Skill content**

Run:

```powershell
python 'C:\Users\EDY\.codex\skills\.system\skill-creator\scripts\generate_openai_yaml.py' '.agents\skills\diagnosing-frame-errors' --interface 'display_name=FRAME 报错诊断与修复' --interface 'short_description=定位 FRAME 报错根因并沉淀已验证修复' --interface 'default_prompt=Use $diagnosing-frame-errors to diagnose this FRAME error and record the fix after verification.'
```

Expected: `agents/openai.yaml` contains quoted strings and the default prompt explicitly names `$diagnosing-frame-errors`.

---

### Task 3: Validate catalog retrieval, Skill structure, and repository integration

**Files:**
- Verify: `.agents/skills/diagnosing-frame-errors/SKILL.md`
- Verify: `.agents/skills/diagnosing-frame-errors/agents/openai.yaml`
- Verify: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`
- Verify: `.agents/skills/diagnosing-frame-errors/references/maintenance-workflow.md`

**Interfaces:**
- Consumes: the completed Skill directory and repaired production code.
- Produces: evidence that the Skill is valid, searchable, internally linked, and aligned with verified project behavior.

- [ ] **Step 1: Run official structural validation**

Run:

```powershell
python 'C:\Users\EDY\.codex\skills\.system\skill-creator\scripts\quick_validate.py' '.agents\skills\diagnosing-frame-errors'
```

Expected: `Skill is valid!` and exit code `0`.

- [ ] **Step 2: Exercise three retrieval scenarios**

Run:

```powershell
rg -n 'context\.isCurrent|草稿未保存' '.agents\skills\diagnosing-frame-errors'
rg -n 'history|download|下载|navigation' '.agents\skills\diagnosing-frame-errors'
rg -n 'metrics|identity|stale|指标|身份' '.agents\skills\diagnosing-frame-errors'
```

Expected: each query finds the catalog entry and its root-cause, fix, test, and evidence fields; the `context.isCurrent` entry directs repair to the producer contract rather than optional chaining.

- [ ] **Step 3: Check links, placeholders, encoding, and diff hygiene**

Run:

```powershell
rg -n 'T[B]D|T[O]DO|fill in|待定|稍后补充' '.agents\skills\diagnosing-frame-errors'
rg -n 'references/error-catalog\.md|references/maintenance-workflow\.md' '.agents\skills\diagnosing-frame-errors\SKILL.md'
npm run encoding:check
git diff --check -- '.agents/skills/diagnosing-frame-errors'
```

Expected: the placeholder search returns no matches; both references are linked; encoding and diff checks pass.

- [ ] **Step 4: Re-run the repair verification at completion time**

Run:

```powershell
npm run verify:workspace-coordinator
npm run verify:multi-task-workspace-ui
npm run verify:history-selection
npm run verify:history-ui
npm run verify:generation-adoption-metrics-ui
npm run verify:workspace-ui
```

Expected: every command exits `0` with no unhandled rejection or warning.

- [ ] **Step 5: Review and commit only the Skill files**

Run:

```powershell
git diff -- '.agents/skills/diagnosing-frame-errors'
git add -- '.agents/skills/diagnosing-frame-errors'
git commit -m "docs: add FRAME error diagnosis skill"
```

Expected: the commit contains only `SKILL.md`, `agents/openai.yaml`, and the two reference documents.

- [ ] **Step 6: Report completion evidence**

Report the two implementation commit SHAs, the exact verification commands run, the four initial catalog entries, and any unrelated pre-existing dirty files that were deliberately left untouched.
