# Default Sidebar Collapse and Auth Drag Safety

## Goals

1. Render the desktop sidebar collapsed on every page load while keeping the existing manual expand/collapse control.
2. Prevent password text selection that ends outside the password field or dialog from dismissing the login modal.

## Root Cause

The sidebar has collapsed styles and a toggle handler, but the initial HTML state is expanded.

The login modal closes whenever a click is reported on the backdrop. Some browsers report the click target as the backdrop when a selection drag begins inside the password field and ends outside the dialog, so the existing backdrop handler mistakes a selection gesture for an intentional dismissal.

## Design

### Sidebar Initial State

- Add `sidebar-collapsed` to the initial `.app-shell` class list.
- Set the sidebar toggle's initial `aria-expanded` value to `false`.
- Keep the existing toggle behavior unchanged. An expanded sidebar lasts only for the current page lifetime; refreshing always restores the collapsed initial state.
- Put the state in HTML rather than applying it after JavaScript starts, preventing a visible expanded-to-collapsed flash during initial rendering.

### Login Modal Dismissal

- Remove backdrop-click dismissal entirely.
- Keep the visible close button as the only manual dismissal control.
- Keep successful login as the only automatic dismissal path.
- Do not stop propagation from the password field or disable text selection.

Keyboard behavior and login submission remain unchanged.

## Testing

- Verify the initial HTML contains `app-shell sidebar-collapsed` and `aria-expanded="false"`.
- Verify the existing click handler still toggles `sidebar-collapsed` and updates `aria-expanded`.
- Verify the auth controller no longer registers a click handler that hides the modal from the backdrop.
- Verify the close button still calls `hideAuthModal` and successful login still hides the modal.
- Run the existing UI V2, generation UI, encoding, and HTTP-related UI checks.

## Scope

This change does not persist sidebar state, change mobile navigation, alter authentication APIs, or modify password values.
