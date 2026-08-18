# Precision Concurrent Workspace Isolation Design

## Goal

Allow a precision generation started in workspace A to continue on the server while the artist opens or submits workspace B, without A reading B's state or changing B's visible projection.

## Scope

This repair covers the browser lifecycle for precision exact-edit submission, reference resolution, job polling, completion refresh, failure feedback, and busy-button cleanup. PostgreSQL task ownership, asset ownership, generation scheduling, and the single-visible-canvas product model remain unchanged.

## Chosen approach

Each precision edit captures an immutable operation context before its first asynchronous boundary:

- `taskId`
- `itemId`
- the current precision open token
- a dedicated `AbortController`

The operation context owns all request URLs, item filtering, polling, and completion refresh. A context may update shared state or DOM only while its token and task identity still match the active precision workspace and its signal is not aborted.

Opening, resetting, or starting another precision operation invalidates the previous context and aborts its browser polling. Aborting browser polling does not cancel the accepted server generation job; reopening the original task loads its persisted result.

## Alternatives considered

1. Add guards only around the final DOM writes. This is smaller, but reference resolution and the exact-edit request could still switch from A to B before submission, and stale polling would continue unnecessarily.
2. Keep a full controller and projection for every precision task. This would support multiple simultaneous visible editors, but conflicts with the current single-canvas UI and adds state management not required by this bug.
3. Capture one immutable operation context and abort stale browser work. This closes both pre-submission and post-submission races with the smallest change and matches the suite, single, and SKU lifecycle patterns. This is the selected approach.

## Data flow

1. The artist clicks execute in workspace A.
2. The workspace captures A's immutable context before resolving selected library assets.
3. Reference resolution and exact-edit submission use only IDs from that context.
4. Polling uses the context signal. Progress callbacks first check context ownership.
5. If the artist opens B, A's controller is aborted and the open token changes. A's server job remains persisted and running.
6. A stale A callback returns without changing B's state, feedback, preview, checklist, or button.
7. If A remains current, completion refreshes `/api/tasks/<A>/precision-workspace`, filters by A's item ID, and renders A's latest version.

## Error handling

- `AbortError` from an invalidated operation is silent.
- A non-abort error is shown only if the operation still owns the active precision projection.
- Busy-button cleanup runs only for the operation that still owns the active projection, so A cannot re-enable or relabel B's button.
- Missing task or item identity prevents submission before any task mutation request.

## Verification

Add behavior tests that reproduce the production race:

1. Start A, hold its polling result, open B, then resolve A. Assert A cannot fetch B's workspace or change B's status, feedback, preview, checklist, or button.
2. Hold A during reference resolution, open B, then release A. Assert no exact-edit request is submitted using B's item ID.
3. Start A and then B. Assert B owns visible progress and A polling receives an aborted signal while the accepted A server job remains untouched.

Run the focused precision UI verifier first, followed by workspace isolation, multi-task workspace UI, precision HTTP/domain checks, and encoding verification.

## Non-goals

- Showing multiple precision canvases simultaneously.
- Cancelling accepted Provider jobs when leaving a workspace.
- Changing generation concurrency limits or PostgreSQL schema.
- Refactoring unrelated precision upload, manual delivery, or source metadata behavior.
