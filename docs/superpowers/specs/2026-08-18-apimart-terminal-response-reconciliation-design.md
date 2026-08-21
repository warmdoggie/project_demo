# APIMart Terminal Response Reconciliation Design

## Problem

Two precision edits submitted close together were reported as failed even though the earlier workspace-isolation repair kept their task, item, job, and upstream identities separate. Production records showed distinct APIMart task IDs and overlapping execution windows, so the requests did not overwrite or cancel one another.

The Provider status responses exposed a different defect. APIMart can return a response shaped like:

```json
{
  "code": 200,
  "data": {
    "id": "task_...",
    "status": "completed",
    "progress": 100,
    "message": "...policy failure..."
  }
}
```

The current adapter reads structured `error.message` fields but not a terminal `data.message`. It therefore classifies this response as `invalid_response` with `completed without images`. Separately, a terminal-looking `completed` response without either an image or an explicit failure may be an eventually consistent intermediate response; failing it immediately can turn a delayed result into a false local failure.

## Goals

- Preserve independent concurrent precision executions and their existing upstream task identities.
- Recognize an explicit terminal message as the Provider failure reason.
- Classify content-policy responses as `content_policy` and show safe localized copy in precision UI.
- Continue polling a bounded, already-accepted task when `completed` contains neither an image nor an explicit error.
- Never create a replacement submission automatically for these cases.

## Non-goals

- Bypassing or weakening APIMart content policy.
- Automatically rewriting user instructions or images.
- Retrying a policy-rejected request as a new billable task.
- Changing concurrency limits, workspace ownership, or the precision edit request body.
- Repairing historical failed jobs or mutating existing upstream tasks.

## Chosen Design

### Provider terminal-message extraction

The OpenAI-compatible Provider adapter will retain its existing structured error extraction and add terminal-message extraction for the documented response containers. A plain `message` is considered a failure reason only when the response is no longer pending and no image payload is present. This prevents informational messages on pending responses from becoming false failures.

When the terminal message matches the existing content-policy classifier, the adapter emits the existing localized content-policy error and `content_policy` category. Raw upstream policy copy must not cross into persisted job diagnostics or UI.

### Empty-completion reconciliation

If APIMart reports `completed` without an image and without an explicit error or terminal message, the adapter keeps polling the same upstream task. It does not call the generation submission endpoint again. Polling remains bounded by the existing Provider poll-attempt configuration and the generation execution deadline.

The task resolves in one of three ways:

1. A later response contains an image, so the existing persistence path completes normally.
2. A later response contains an explicit failure, so the existing failure path records the classified diagnostic.
3. The existing deadline or poll budget expires, so the existing timeout path terminates the job.

### Precision UI feedback

`precisionWorkspace.js` will map `content_policy` to the same safe Chinese guidance already used by shared generation lifecycle UI. It will not display raw Provider wording and will not imply that one concurrent task interfered with another.

## Data Flow

1. Precision task A and task B each submit once and persist distinct Job and upstream task IDs.
2. Each runner polls only its persisted upstream task ID.
3. The Provider adapter checks images, status, structured errors, and terminal messages in that order.
4. Explicit policy failure becomes a sanitized `content_policy` diagnostic.
5. Empty completion without explicit failure remains a poll of the same task until bounded resolution.
6. Precision UI renders the persisted category as actionable localized feedback.

## Error and Billing Safety

- Content-policy failure is terminal and non-retryable.
- Empty completion reconciliation performs GET status checks only.
- Existing accepted-task recovery continues to prefer the persisted Provider and upstream task ID.
- No path introduced by this repair may issue a second generation POST.
- Provider payloads remain outside durable storage except for the existing redacted diagnostic fields.

## Verification

Test-driven regression coverage will prove:

- `submitted -> completed + data.message(policy)` fails as sanitized `content_policy`, not `invalid_response`.
- `submitted -> completed without image/error -> completed with image` succeeds with one submission and continued polling.
- A pending response carrying informational text does not become terminal.
- Precision UI renders localized content-policy guidance without raw Provider copy.
- Existing APIMart request-shape, async-generation, precision UI, and workspace-isolation suites remain green.

Focused verification commands:

```text
npm.cmd run verify:providers
npm.cmd run verify:async-generation
npm.cmd run verify:precision-ui
npm.cmd run verify:workspace-isolation
npm.cmd run verify:multi-task-workspace-ui
npm.cmd run encoding:check
git diff --check
```

## Success Criteria

- Concurrent precision requests keep distinct local and upstream identities.
- A terminal APIMart policy message is reported as a content-policy failure with safe Chinese copy.
- A temporarily empty completion can later succeed without a replacement submission.
- Tests demonstrate exactly one Provider submission in the reconciliation path.
