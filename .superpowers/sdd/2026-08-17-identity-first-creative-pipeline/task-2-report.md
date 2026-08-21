# Task 2 report: configuration, version bundle, and rollback gates

## Outcome

Added safe prompt-pipeline configuration defaults, runtime validation for the two supported pipeline versions, and durable Generation Job contract metadata. Generation input now retains `modelConfig.resolution` and the version bundle `{ pipelineVersion, compilerVersion, identitySchemaVersion, providerContractVersion }`. New identity-version Generation Jobs are checked by the existing feature gate before persistence; stored historical records are not altered.

Legacy prompt text and compiler package output were not changed. Existing legacy compiled metadata is forwarded into new legacy Generation Jobs as `compilerVersion` and `providerContractVersion`.

## RED evidence

1. `npm.cmd run verify:prompt-suite-generation` before production changes failed at `server/scripts/verifyPromptSuiteGeneration.js:89`:

   ```text
   Error: Generation jobs preserve model resolution
   ```

   This proved `normalizeInput()` discarded `modelConfig.resolution`.

2. After adding only `resolution`, the same command failed at line 91:

   ```text
   Error: Generation jobs preserve the compiler version
   ```

   This proved the remaining version bundle was not persisted.

3. After the independent review, the rollback-gate regression failed at line 22:

   ```text
   Error: Disabled identity pipeline rejects new generation jobs: expected rejection
   ```

   This proved the public direct-job path bypassed the disabled identity-pipeline gate.

`npm` itself is blocked by the local PowerShell execution policy, so the equivalent Windows command `npm.cmd` was used for every verification run.

## GREEN evidence

Fresh final runs:

```text
> npm.cmd run verify:config
{ "ok": true, "cases": 38 }

> npm.cmd run verify:prompt-suite-generation
{ "ok": true, "cases": 65, "storageDir": "..." }

> npm.cmd run verify:prompt-optimization
{ "ok": true, "storageDir": "..." }
```

`git diff --check` completed with no whitespace errors.

## Files changed

- `.env.example`
- `server/config/validateRuntimeConfig.js`
- `server/services/generationService.js`
- `server/services/promptExecutionPackage.js`
- `server/services/promptOptimizationService.js`
- `server/scripts/verifyRuntimeConfig.js`
- `server/scripts/verifyPromptSuiteGeneration.js`
- `.superpowers/sdd/2026-08-17-identity-first-creative-pipeline/task-2-report.md`

## Self-review

An independent reviewer found the direct Generation Job route did not apply `assertPipelineCreationEnabled()` and could create a new disabled `identity_creative_v1` job. The code now checks immediately after normalization and before persistence; the suite verification covers both enabled persistence and disabled rejection. The reviewer reported no other Critical, Important, or Minor findings; the reported gate issue was fixed and the focused checks were rerun.

The legacy compiler's rendered Prompt and execution-package shape are unchanged. Only metadata already emitted by the legacy compiler is copied into the persisted job, preventing a compiler/provider behavior change.

## Concerns

- `identity_creative_v1` remains intentionally unregistered for compile/execute behavior; Task 2 only preserves and gates its selected contract. Its implementation belongs to later pipeline tasks.
- The Task 2 brief's sample combines a disabled identity flag with direct identity-job persistence. To uphold the binding rollback requirement, the regression explicitly enables the flag for that persistence assertion and then verifies the closed flag rejects a new identity job.

## Fix Round 1

### Root cause

The creation boundary used `assertPipelineCreationEnabled()`, which recognized only the disabled identity flag and allowed arbitrary explicit non-empty versions. Separately, `generationRunner.runSlot()` loaded persisted jobs and called the provider without reapplying any pipeline gate. A stored identity job could therefore execute after the switch closed.

### RED evidence

```text
> npm.cmd run verify:prompt-suite-generation
Error: Unsupported pipeline rejects direct generation job creation: expected rejection

> npm.cmd run verify:async-generation
Error: Disabled pipeline must not invoke the Provider

> npm.cmd run verify:async-generation
Error: Disabled pipeline retains a deterministic validation category
```

The first failure showed `pipelineVersion: "typo"` was persisted. The second proved a stored identity job reached the Provider after the switch closed. The third showed that the initial execution guard persisted a failure, but without the intended deterministic validation classification.

### GREEN evidence

```text
> npm.cmd run verify:async-generation
{ "ok": true, "cases": 70 }

> npm.cmd run verify:config
{ "ok": true, "cases": 38 }

> npm.cmd run verify:prompt-suite-generation
{ "ok": true, "cases": 67, "storageDir": "..." }

> npm.cmd run verify:prompt-optimization
{ "ok": true, "storageDir": "..." }
```

`git diff --check` completed with no whitespace errors.

### Change and review

`assertPipelineSupported()` now recognizes exactly `legacy_v5` and `identity_creative_v1`, using `UNSUPPORTED_PIPELINE` for all other versions. Creation and execution share this registry contract. The runner executes the assertion before revision handling, slot submission, polling, verification, or provider work. A closed identity switch now persists the terminal slot failure with zero submissions, `validation`, status `409`, and the stable gate message.

## Fix Round 1 follow-up

### RED evidence

```text
> npm.cmd run verify:async-generation
Error: Historical standalone generation jobs read as legacy_v5

> npm.cmd run verify:async-generation
Error: A closed switch between submission and Provider invocation blocks the Provider
```

The first failure proved the read projection only supplied `legacy_v5` for versionless Prompt-derived jobs, not standalone jobs. The second proved the first runner guard alone had a switch-change window after `markSlotSubmitting()` and before `generationProvider.generate()`.

### GREEN evidence

```text
> npm.cmd run verify:async-generation
{ "ok": true, "cases": 70 }
```

The runner verifier additionally covers restart recovery: an identity job persisted while enabled and recovered after the switch closes reaches no provider call and records `validation`, `409`, and `identity_creative_v1 is disabled`.

### Change

All versionless Generation Job reads now project `legacy_v5` without storage mutation. `runSlot()` also reasserts the shared pipeline execution gate immediately before provider invocation, closing the in-process switch-change window while keeping the first assertion before every slot-state operation.
