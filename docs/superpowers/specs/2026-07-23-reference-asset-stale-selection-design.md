# Reference Asset Stale Selection Fix

## Problem

When a user deletes a duplicate reference asset, the reference-library modal removes it from the server and its local modal selection, but previously confirmed selections in `assetLibrarySelection` can still retain the deleted asset. A later generation request reuses that stale ID and the backend rejects the request with `Reference asset was not found`.

## Design

Use two layers of protection:

1. After a reference asset is deleted, remove its ID from every confirmed library selection and rerender the affected selection summaries.
2. Before task assets are created from library selections, reconcile the requested IDs with the current reference-library list. Remove unavailable assets from local selection state and stop with a clear user-facing message when no valid selected asset remains for that input.

The backend remains strict: unknown reference asset IDs continue to return `404 NOT_FOUND`. This preserves data integrity and exposes stale or invalid callers instead of silently producing a generation with missing references.

## Components

- `assetLibrarySelection.js`: add a small operation for removing one asset ID from all input selections and notifying subscribers.
- `app.js`: invoke that operation after deletion, rerender summaries, and reconcile selected IDs immediately before reuse.
- Verification script: reproduce a selected asset being deleted and assert that stale selections cannot be submitted.

## Error Handling

- A deletion that has already completed elsewhere may still return 404; the client refreshes the library and clears the stale local selection.
- A generation attempt with an unavailable selected asset does not call the reuse endpoint with that ID. The UI reports that the material was deleted and asks the user to select again.
- Other API failures remain visible and are not converted into stale-selection errors.

## Testing

- Selection-store test: removing an asset ID clears it across all configured inputs without disturbing other selections.
- UI verification: deletion triggers global selection cleanup.
- Reuse verification: unavailable IDs are filtered before the task reuse request and cannot reach the backend.
- Run the focused verification scripts followed by the relevant existing reference-library and asset-selection checks.

## Scope

This fix does not change upload deduplication, backend deletion semantics, or generation-provider behavior.
