# Task 1 implementation report

## Scope

Created only `PROJECT_BEGINNER_TUTORIAL.md` and this report. No business source files were changed.

## Inspected baseline anchors

- `package.json`: `dev`, `verify`, `verify:phase3`, `verify:phase4`, `verify:async-generation`, `verify:http` plus the current verification scripts (`verify:config`, `verify:providers`, `verify:reference-library`, `verify:ui-v2`, `verify:multi-upload`, etc.).
- `server/index.js`: mounts `express.json`, session/current-user middleware, static `/uploads`, `/ui-v2`, `/ui-legacy`, API routes including `/api/revision-batches` and `/api` generation jobs, and the root/static handlers.
- `index.html`: current controls include `#approveSuite` and `#generateSingle`; no `data-view="suite"`/`data-view="single"` matches were found by the requested search.
- `app.js`: current symbols include `apiRequest`, `createBackendTask`, `createBackendAssets`, `createBackendGeneration`, generation polling, and `/api/generation-jobs` requests.

## No-cost verification baseline

Ran `npm run verify` (did not run `npm run smoke:provider-live`). The command exited with code 1.

Passed before the failure:

- `encoding:check`
- `verify:config` (3 cases)
- `verify:providers` (7 cases)
- `verify:reference-library` (5 cases)
- `verify:ui-v2` (29 cases)

Failed script:

- `verify:multi-upload`: `AssertionError [ERR_ASSERTION]: the promoted app should match its source mirror` in `server/scripts/verifyMultiImageUpload.js:59:8`. The diff shows the promoted `app.js` and source mirror differ (including `currentSingleGeneration` and upload persistence code).

Because the chained `verify` command stops at this failure, `verify:http`, `verify:phase3`, and `verify:phase4` were not executed by that run.

## Skeleton verification

Ran:

```powershell
$headings = Select-String -Path PROJECT_BEGINNER_TUTORIAL.md -Pattern '^## '
$headings.Count
```

Result: `16`.

## Notes and concerns

- The requested heading skeleton contains mojibake-looking Chinese text; it was preserved exactly as supplied so downstream checks can match it.
- The repository had pre-existing modified/deleted/untracked files before this task. They were left untouched.
- The tutorial explicitly warns learners to use the mock Provider and avoid paid live-provider smoke tests.
