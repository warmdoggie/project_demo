# Square Single-Image Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the manual single-image result preview a centered responsive square up to 620px while preserving the complete image and allowing page-level vertical scrolling.

**Architecture:** Keep the existing single-image DOM and rendering flow unchanged. Update the static UI contract checks first, then add one page-scoped CSS override that releases the one-screen height constraint, gives the output states a shared `1 / 1` ratio, centers the output frame, and replaces the decorative generated-art gradient with a neutral surface.

**Tech Stack:** HTML/CSS, Node.js assertion-based verification scripts, npm scripts

## Global Constraints

- Only adjust the generated-result preview area in the manual single-image workflow.
- Do not change image generation, saving, version switching, or revision logic.
- Do not crop or stretch generated images; retain `object-fit: contain`.
- Do not refactor unrelated layout or styles.
- The desktop square must be responsive and capped at `620px` per side.
- The page may scroll vertically when the square preview and prompt exceed the viewport height.

---

### Task 1: Define and implement the square preview contract

**Files:**
- Modify: `server/scripts/verifyMultiImageUpload.js:65-85`
- Modify: `server/scripts/verifyUiV2.js:75-78`
- Modify: `styles.css:5723-5797` and append the page-scoped square preview override near the end of the file

**Interfaces:**
- Consumes: Existing `.single-creator-shell`, `.single-workspace`, `.single-canvas-area`, `.output-frame`, `.single-output-empty`, `.single-generated-art`, `.canvas-loading`, and `.generated-preview-image` selectors.
- Produces: A CSS-only layout contract in which every single-image output state is a centered responsive square with `max-width: 620px`, `aspect-ratio: 1 / 1`, neutral background, and full-image containment.

- [ ] **Step 1: Replace the old fitted-height assertions with failing square-preview assertions**

In `server/scripts/verifyMultiImageUpload.js`, replace the assertions that require `grid-template-rows: auto minmax(0, 1fr)` and remaining-height consumption with these checks:

```js
assert(/grid-template-rows:\s*auto auto/.test(fittedSingleCanvasCss), "single output should size from its square content");
assert(/gap:\s*12px/.test(fittedSingleCanvasCss), "single canvas sections should use compact spacing");
assert(/padding:\s*10px 14px 14px/.test(fittedSingleCanvasCss), "single materials should align with precision padding");

const squarePreviewCss = css.slice(css.indexOf("/* Single-image square preview */"));
assert(/\.output-frame\s*\{[\s\S]*?width:\s*min\(100%,\s*620px\)/.test(squarePreviewCss), "single output frame should be responsive and capped at 620 pixels");
assert(/justify-self:\s*center/.test(squarePreviewCss), "single output frame should be horizontally centered");
assert(/:is\(\.single-output-empty,\s*\.single-generated-art,\s*\.output-frame\s*>\s*\.canvas-loading\)[\s\S]*?aspect-ratio:\s*1\s*\/\s*1/.test(squarePreviewCss), "all single output states should remain square");
assert(/\.single-generated-art[\s\S]*?background-image:\s*none/.test(squarePreviewCss), "single generated art should use a neutral background without decorative side fills");
```

In `server/scripts/verifyUiV2.js`, replace the final bounded-shell expectation with:

```js
expect(
  /body\[data-view="single"\]\s*\{[^}]*overflow-y:\s*auto;[^}]*\}[\s\S]*?body\[data-view="single"\]\s+\.main\s*\{[^}]*height:\s*auto;[^}]*overflow:\s*visible;[^}]*\}[\s\S]*?body\[data-view="single"\]\s+#singleView\s*\{[^}]*height:\s*auto;[^}]*overflow:\s*visible;[^}]*\}[\s\S]*?body\[data-view="single"\]\s+\.single-creator-shell,[\s\S]*?height:\s*auto;/.test(css),
  "Single-image workspace should allow the square preview to extend the page and scroll vertically"
);
```

- [ ] **Step 2: Run the focused tests and verify RED**

Run:

```powershell
npm run verify:multi-upload
npm run verify:ui-v2
```

Expected: both commands fail on the new square-preview expectations because the current layout still consumes remaining viewport height and uses `aspect-ratio: auto`.

- [ ] **Step 3: Add the minimal page-scoped square preview styles**

Change the existing single-page rules so the shell and workspace size from their contents:

```css
body[data-view="single"] .single-creator-shell,
body[data-view="single"] .single-creator-shell.revision-open {
  height: auto;
  min-height: 680px;
  grid-template-columns: var(--creator-left-column) minmax(0, 1fr) var(--creator-right-column);
}

body[data-view="single"] .single-workspace {
  height: auto;
  min-height: 0;
  grid-template-rows: 56px auto auto;
}

body[data-view="single"] .single-canvas-area,
body[data-view="single"] #singleView .single-canvas-area {
  min-height: 0;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto auto;
  gap: 12px;
  padding: 10px 14px 14px;
  overflow: visible;
}
```

Append this final override after the active UI V2 and sidebar layers so legacy high-specificity day styles cannot restore the decorative gradient:

```css
/* Single-image square preview */
body[data-view="single"] .output-frame {
  width: min(100%, 620px);
  min-height: 0;
  justify-self: center;
  justify-content: stretch;
}

body[data-view="single"] :is(
  .single-output-empty,
  .single-generated-art,
  .output-frame > .canvas-loading
) {
  width: 100%;
  height: auto;
  min-height: 0;
  max-height: none;
  aspect-ratio: 1 / 1;
}

html[data-theme="day"] body[data-view="single"] .single-generated-art {
  background: var(--surface-soft);
  background-image: none;
}
```

- [ ] **Step 4: Run the focused tests and verify GREEN**

Run:

```powershell
npm run verify:multi-upload
npm run verify:ui-v2
```

Expected: both commands exit successfully; `verify:multi-upload` reports all cases passing and `verify:ui-v2` reports all cases passing.

- [ ] **Step 5: Run adjacent regression checks**

Run:

```powershell
npm run verify:generation-ui
npm run verify:single-prompt-draft
npm run encoding:check
```

Expected: all three commands exit successfully with no encoding errors.

- [ ] **Step 6: Verify the result visually at desktop and narrow widths**

Start the app with `npm start`, open the manual single-image workflow with a saved generated image, and inspect at approximately `1600 × 900` and `900 × 900` viewport sizes.

Verify:

- The preview frame is square and centered.
- Its desktop edge does not exceed 620px.
- The generated image is complete and undistorted.
- No pink or wine-colored side fill remains.
- The prompt and actions remain reachable by normal page scrolling.
- The left inspector and right assistant content remain usable.

- [ ] **Step 7: Review the diff and commit only the scoped files**

Run:

```powershell
git diff --check
git diff -- server/scripts/verifyMultiImageUpload.js server/scripts/verifyUiV2.js styles.css
git status --short
git add -- server/scripts/verifyMultiImageUpload.js server/scripts/verifyUiV2.js styles.css
git commit -m "fix: center square single-image preview"
```

Expected: every changed line traces to the square preview requirement; unrelated untracked runtime directories remain unstaged.

