# Product Library Search Header Design

## Goal

Make product search the visual center of the product-library header, place the primary “新建商品” action immediately to its left, add a magnifying-glass cue, and clarify the archived-product filter.

## Approved Layout

Desktop order:

1. Product-library title and description.
2. “新建商品” primary button.
3. Centered product search field.
4. “已归档商品” filter on the right.

The search field includes a non-interactive magnifying-glass icon on its left and retains the placeholder “商品名、品牌或 SKU”. The header uses the existing product-library visual language and does not introduce a new component system.

On narrow screens, controls may wrap while preserving the action order: new product before search, archived filter after search. The search field remains full-width when wrapped.

## Archived Filter Behavior

Rename the visible label from “查看已归档” to “已归档商品”. Behavior remains unchanged:

- unchecked: show active products;
- checked: switch the list to archived products;
- switching clears the open detail and reloads the corresponding list;
- archived products remain read-only and unavailable for new workflow selection.

This is a presentation clarification only. No API, persistence, authorization, or lifecycle behavior changes are in scope.

## Implementation Boundaries

- Modify the product-library header markup in `index.html`.
- Modify only the scoped product-library header/search styles in `styles.css`.
- Reuse the existing `productCardSearch`, `productCardArchived`, and `newProductCard` element IDs so current JavaScript behavior remains intact.
- Use an inline SVG or CSS-safe decorative icon with accessible labeling supplied by the search input, not a new image dependency.
- Do not modify product-card services, routes, database records, or archive semantics.

## Verification

- Update the product-card UI verification to exercise the stable header contract rather than styling internals.
- Verify search input, new-product button, and archived filter IDs remain unique and wired.
- Verify the archived filter label is “已归档商品”.
- Verify the magnifying-glass decoration is hidden from assistive technology.
- Run `npm run verify:product-card-ui`, `npm run verify:ui-v2`, `npm run encoding:check`, and `git diff --check`.
- Visually inspect desktop and narrow layouts before completion.
