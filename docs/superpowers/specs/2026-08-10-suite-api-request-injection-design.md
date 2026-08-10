# Suite Prompt Request Injection Fix

## Problem

The production prompt-suite workspace reads `apiRequest` as an implicit cross-script global. In the affected browser path that binding is unavailable, so plan creation stops with `apiRequest is not defined` before any API request is sent.

## Design

Follow the repository's existing workspace composition pattern: `app.js` owns the authenticated request client and explicitly mounts the prompt-suite workspace with `{ request: apiRequest }`. `promptOptimizationWorkspace.js` stores that dependency in its closure and uses it for every request. It must fail closed during mounting when `request` is absent.

Do not expose a new `window.apiRequest` global, change API contracts, alter provider behavior, or touch production configuration.

## Verification

Add a runtime-oriented regression test that loads the workspace without an implicit `apiRequest` global, injects a request function through the mount API, triggers prompt-plan creation, and proves the injected function reaches the orchestration seam. The test must fail against the current production code, then pass after the minimal change. Run prompt-optimization UI, product-card UI, generation UI, encoding, and the complete repository verifier before producing the candidate SHA.

## Release Boundary

This change only creates a local candidate commit. GitLab push, operations snapshot installation, PostgreSQL backup, exact-SHA release, and public acceptance remain separately authorized production actions.
