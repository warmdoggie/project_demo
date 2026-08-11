# SKU task restoration design

## Problem

The shared generation task list includes `sku_image` server tasks, but its workspace router only distinguishes `suite` from every other workflow. As a result, selecting a SKU task opens the single-image workspace. The SKU workspace currently supports new generations only and cannot hydrate an existing server task.

## Desired behavior

- Keep SKU tasks in the existing shared generation task list; do not add a new navigation item or separate sidebar.
- Selecting a `sku_image` task opens the existing AI SKU image workspace.
- Restore the saved prompt, SKU facts, uploaded product references, generation progress, failures, and generated results.
- Reuse stored task assets for retry because browsers cannot programmatically restore a file input.
- Continue polling a non-terminal SKU generation after the task is opened.
- Preserve current routing and restoration behavior for `suite` and `single` tasks.

## Design

Make task routing explicit by workflow type in the shared workspace coordinator integration:

- `suite` renders the prompt-optimization workspace.
- `single` renders the single-image workspace.
- `sku_image` renders the SKU image workspace and passes the complete server-task detail plus cancellation context.

Extend the existing SKU controller with one server-task hydration operation. It derives state from the task detail returned by `GET /api/tasks/:taskId`:

- task identity and saved product assets;
- `task.brief.skuImagePrompt` and `task.brief.skuImageFacts`;
- the latest SKU generation job;
- generated versions and their referenced result assets.

The mounted SKU view renders stored product-reference URLs as previews independently of the local file input. A restored task is generation-ready when it has stored product assets and a non-empty prompt. Retry uses those stored asset IDs. If the latest job is non-terminal, the controller polls it using the existing generation lifecycle helper and applies updates only while the current open operation remains active.

Unsupported workflow types must not silently fall through to the single workspace; they should surface an explicit error.

## Error and cancellation behavior

- A missing or malformed SKU task detail produces a visible open-task error instead of opening the wrong workspace.
- Switching tasks aborts or invalidates polling from the previously active SKU task.
- Existing job failure messages remain visible and the task stays retryable when stored inputs are present.

## Verification

Add regression coverage that first fails against the current implementation and proves:

1. The shared router maps `sku_image` to the SKU workspace, while `suite` and `single` remain unchanged.
2. SKU hydration restores task identity, prompt, facts, stored inputs, job state, versions, and result assets.
3. A restored failed task can retry with stored asset IDs without selecting local files again.
4. A restored non-terminal task continues polling and ignores stale updates after another task is opened.

Run the focused workspace-coordinator and SKU UI verification scripts, followed by the relevant multi-task workspace UI checks.
