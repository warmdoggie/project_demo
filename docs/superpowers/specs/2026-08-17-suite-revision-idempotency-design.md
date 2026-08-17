# Suite Revision Idempotency Design

## Problem

Workspace-created suite tasks persist a `clientSubmissionId`, so every generation job created for them must include an `idempotencyKey`. The revision-batch service creates one generation job per selected version without supplying that key. The first suite generation succeeds because its caller supplies a key, but a later suite revision is rejected with `idempotencyKey is required for a workspace task submission` before any Provider request starts.

The existing revision-batch verification creates a legacy task without `clientSubmissionId`, so it does not exercise the workspace invariant and passes despite the defect.

## Selected Design

`revisionBatchService.createRevisionBatch` remains the producer responsible for the child generation jobs. After creating the batch ID, it supplies each child job with this server-owned key:

```text
revision-batch:<batchId>:version:<originalVersionId>
```

The batch ID makes separate user revision actions distinct. The original version ID makes every selected image within one batch distinct. The key is persisted by the existing generation-job service and continues to enforce the workspace submission contract without weakening validation.

The public revision-batch API and browser request body do not change. The browser should not construct child-job keys because one batch request may fan out into multiple jobs and the server owns that fan-out.

## Data Flow

1. The browser posts selected generated-version IDs and one revision instruction to `/api/revision-batches`.
2. The revision service creates one `batchId` for that logical user action.
3. For each selected original version, the service creates a generation job with the derived per-item idempotency key.
4. The generation service applies its existing workspace validation and persists the key.
5. A later revision of the generated V2 creates a new batch and therefore a different key, allowing V3 while preserving duplicate-submission protection within each job identity.

## Error Handling and Safety

- Keep the backend rule requiring idempotency keys for workspace tasks.
- Do not retry a rejected request or add any Provider submission behavior.
- Do not change revision timeout, polling, Provider selection, or batch completion semantics.
- The repair occurs before Provider execution and does not require a paid generation test.

## Verification

Update `server/scripts/verifyRevisionBatches.js` so the suite fixture is a real workspace task with `clientSubmissionId` and its initial generation has an explicit key. The regression must first fail at revision creation on the unmodified service.

After the repair, verify:

- every child revision job has the expected batch/version-derived key;
- a multi-image revision produces unique keys;
- a follow-up revision of V2 creates V3 with a different key;
- original versions and revision-batch completion behavior remain intact;
- focused revision-batch, HTTP, generation UI, async-generation, task-submission idempotency, encoding, and risk-matched broader checks pass.

## Out of Scope

- Making the revision-batch HTTP request itself idempotent across separate network retries.
- Relaxing workspace task submission validation.
- Changing APIMart request shape, paid Provider behavior, or production deployment state.
