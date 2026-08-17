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
