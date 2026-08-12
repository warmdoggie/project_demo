# Precision Request Client Injection Fix

## Problem

Production version `02e931080887912f89d0ac7fee15670320cd4a4f` loads `precisionWorkspace.js` after `app.js`. The precision workspace reads `apiRequest` as an implicit cross-script global, but the request client is scoped inside `app.js`. Starting a precision workflow therefore stops with `apiRequest is not defined` before the API request is sent.

The existing precision UI harness injects a global named `apiRequest`, so it does not reproduce the real browser script boundary.

## Design

Follow the explicit dependency-injection pattern already used by the prompt and SKU workspaces:

- Load `precisionWorkspace.js` before `app.js`.
- Expose a precision workspace `mount({ request })` entry point.
- Store the injected request function in the precision module closure and use it for every precision API request.
- Have `app.js` mount the precision workspace with `{ request: apiRequest }` during application initialization.
- Reject mounting without a callable request client so initialization fails closed.

Do not expose `window.apiRequest`, change API contracts, alter provider behavior, reorder unrelated scripts, or modify production configuration.

## Verification

Extend the runtime-oriented precision UI verification so it loads the workspace with no implicit `apiRequest` global, mounts it with an injected request function, and exercises the real precision initialization boundary. The test must fail against the current code because `mount` is missing or the injected function is not used, then pass after the minimal change.

Run the targeted precision UI verification, JavaScript syntax checks for changed scripts, the encoding check, and the complete repository verifier. No live or paid provider request is part of verification.

## Release Boundary

This work produces a local candidate commit only. Git push and an exact-SHA production release each require separate explicit authorization identifying the remote or target, immutable commit SHA, and requested action.
