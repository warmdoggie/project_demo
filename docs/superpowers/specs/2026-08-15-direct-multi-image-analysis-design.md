# Direct Multi-Image Visual Analysis

Date: 2026-08-15
Status: approved approach, pending written-spec review

## Purpose

Let one person select 1–12 already curated finished images, make one multimodal model call, and receive a clear Chinese report about composition, layout, visual elements, color, lighting, copy placement, repeated patterns, and per-image differences.

This replaces the owner-facing research workflow as the default experience. It does not require human annotation, ontology-field confirmation, rule-card decisions, signed publication, constraint compilation, multi-instance recovery, or administrator operations.

## Product flow

The default page has three parts:

1. **输入图片** — drag, upload, or select 1–12 finished images; show thumbnails and allow removal/reordering.
2. **分析要求** — optional question, defaulting to “分析这些图片的构图、排版、视觉元素和可复用规律”.
3. **分析结果** — one Chinese report plus concise per-image notes.

The main action is **分析这些图片**. Before a real provider request, the page displays provider, model, image count, exactly one model call, and the configured maximum estimated cost. The user confirms once. No additional synthesis call occurs.

## Input

- 1–12 images.
- Supported formats reuse the application's existing safe image types and size limits.
- Images remain ordered; the report refers to them as 图 1, 图 2, and so on.
- The optional research question is plain text with the existing safe length/private-data validation.
- Image upload/selection reuses existing reference-asset storage and authorization. The default flow does not require creating or preparing a visual-annotation project.

## One-call model request

One multimodal request contains:

- one safe system instruction;
- the user question;
- the ordered image blocks;
- a compact JSON output contract.

The instruction asks for direct visual evidence only. It prohibits claims about CTR, conversion, sales, GMV, or business causality. It does not request the 120-field ontology or any per-field state.

The response contract contains:

```json
{
  "summary": "overall visual conclusion",
  "composition": ["recurring composition observations"],
  "layout": ["hierarchy, alignment, spacing, copy-zone observations"],
  "visualElements": ["product, person, prop, background observations"],
  "colorAndLighting": ["palette, contrast, lighting observations"],
  "copyAndTypography": ["visible copy placement and typographic relationships"],
  "reusablePatterns": [
    {
      "pattern": "plain-language reusable pattern",
      "imageIndexes": [1, 3],
      "confidence": 0.82
    }
  ],
  "differences": ["important variations or outliers"],
  "perImage": [
    {
      "imageIndex": 1,
      "note": "concise image-specific observation"
    }
  ]
}
```

Validation requires exact root sections, valid image indexes, confidence in `0..1`, at least one per-image item for each input image, and safe text. Invalid structured output receives at most one local JSON parse/extraction attempt; it does not make a second model call. If still invalid, the request fails with a retry button.

## Report UI

The report is rendered as readable Chinese sections rather than editable annotation fields:

- 总体结论
- 构图规律
- 排版与信息层级
- 视觉元素
- 色彩与光线
- 文案与字体关系
- 可复用规律
- 差异与例外
- 逐图简评

Reusable patterns show the supporting thumbnail numbers and confidence. The user may copy the report or start a new analysis. There are no accept/edit/reject/uncertain controls in this default path.

## Failure behavior

- Upload validation fails before the model call.
- A provider/network failure leaves the selected images and question intact and offers one retry.
- An invalid response shows a concise safe error; raw provider output is not displayed or persisted.
- Retry is a new explicitly confirmed one-call analysis.
- The default page has no background runner, lease, recovery loop, publication step, or generation action.

## Reuse and isolation

Reuse:

- authentication and owner workspace checks;
- reference-asset upload/storage;
- configured visual-analyzer provider/model;
- safe provider transport and usage metadata;
- existing page styling primitives.

Add a separate direct-analysis service, route, response schema, and lightweight UI controller. Do not route the request through `visualResearchService`, its quotes, ontology observations, synthesis state machine, knowledge snapshots, or constraint packs. Existing advanced/strict research code remains available but is not the default entry.

## Verification

All automated tests use fake/injected transports. Real provider and generation calls remain zero.

Required cases:

1. 1 and 12 images are accepted; 0 and 13 are rejected before transport.
2. Unsupported/private image data is rejected.
3. The request contains exactly one multimodal provider call and all ordered images.
4. The request does not contain ontology fields, annotation states, private URLs, storage keys, or credentials.
5. Valid output renders all report sections and every input thumbnail.
6. Invalid/missing/duplicate image indexes fail validation.
7. Commercial-causality wording fails validation.
8. Invalid response causes no automatic second model call.
9. Provider failure preserves the selected input and offers retry.
10. The confirmation displays provider, model, image count, one call, and configured maximum estimated cost.
11. The default navigation opens the simplified direct-analysis page.
12. Existing advanced visual-research and strict-annotation regressions remain green.
13. Browser acceptance covers desktop and mobile upload/report layouts.

## Non-goals

- No manual ontology annotation or field inspector.
- No per-image model call or second synthesis call.
- No rule approval, editing, publication, signing, or constraint compilation.
- No generation, A/B comparison, or prompt optimization.
- No PostgreSQL multi-process analysis runner or restart recovery.
- No migration or deletion of existing advanced research data.
- No real provider call during implementation or automated verification.
