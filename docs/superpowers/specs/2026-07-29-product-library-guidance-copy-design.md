# Product Library Guidance Copy Design

## Goal

Make the disabled SKU and image controls understandable before a new product has been saved, and explain how to select multiple image files.

## Scope

- Add persistent guidance to the SKU section: `新建商品请先保存商品，保存后才能添加 SKU 和图片。`
- Extend the product-image guidance with: `按住 Ctrl 可选择多张图片，单次最多 8 张。`
- Keep all existing control IDs, disabled-state behavior, upload limits, and JavaScript wiring unchanged.
- Do not modify product-card persistence, archive behavior, SKU creation, or image upload logic.

## Placement

The save-first guidance appears in the existing SKU section description next to the disabled “添加 SKU” control. The multi-select guidance appears in the existing product-image section description above the file picker.

## Verification

Extend the existing product-card UI contract check so it fails when either guidance sentence is absent. Run the focused product-card UI verification and the encoding check.
