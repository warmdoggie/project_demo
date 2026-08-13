# Reference Library Thumbnail Height Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep reference-library thumbnails square and uncompressed when the modal contains many image rows.

**Architecture:** Add a focused static CSS contract check to the existing multi-image UI verification script, then make the smallest stylesheet change to size implicit grid rows from their content and align the grid at the top. Preserve the existing square `aspect-ratio` and `object-fit: cover` behavior.

**Tech Stack:** CSS Grid, Node.js assertion scripts, npm verification commands

## Global Constraints

- Thumbnails fill a square viewport and may crop a small amount at the edges.
- Overflow remains inside the reference-library grid.
- Selection, deletion, filenames, dialog sizing, and the mobile three-column layout remain unchanged.
- Do not touch unrelated working-tree changes.

---

### Task 1: Stabilize Reference-Library Grid Rows

**Files:**
- Modify: `server/scripts/verifyMultiImageUpload.js`
- Modify: `styles.css:6815-6822`

**Interfaces:**
- Consumes: the `.reference-library-grid` and `.reference-library-select img` CSS rules.
- Produces: a static UI contract requiring content-sized, top-aligned rows while preserving square cover thumbnails.

- [ ] **Step 1: Write the failing style contract test**

Add the following assertions after the stylesheet is loaded in `server/scripts/verifyMultiImageUpload.js`:

```js
const referenceLibraryGridCss = css.slice(
  css.indexOf(".reference-library-grid {"),
  css.indexOf(".reference-library-card {")
);
const referenceLibraryImageStart = css.indexOf(".reference-library-select img {");
const referenceLibraryImageCss = css.slice(
  referenceLibraryImageStart,
  css.indexOf("}", referenceLibraryImageStart) + 1
);
assert(
  /grid-auto-rows:\s*max-content/.test(referenceLibraryGridCss),
  "reference library rows should retain their content height"
);
assert(
  /align-content:\s*start/.test(referenceLibraryGridCss),
  "reference library rows should stay aligned to the top"
);
assert(/aspect-ratio:\s*1/.test(referenceLibraryImageCss), "reference library thumbnails should remain square");
assert(/object-fit:\s*cover/.test(referenceLibraryImageCss), "reference library thumbnails should fill their square viewport");
```

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npm run verify:multi-upload`

Expected: FAIL at `reference library rows should retain their content height` because `.reference-library-grid` has no `grid-auto-rows: max-content` declaration.

- [ ] **Step 3: Implement the minimal CSS fix**

Add only these declarations to `.reference-library-grid` in `styles.css`:

```css
  grid-auto-rows: max-content;
  align-content: start;
```

Keep the existing `overflow: auto`, image `aspect-ratio: 1`, and `object-fit: cover` declarations unchanged.

- [ ] **Step 4: Run focused verification and verify GREEN**

Run: `npm run verify:multi-upload`

Expected: PASS with the script's JSON success output.

- [ ] **Step 5: Run related UI and source checks**

Run: `npm run verify:ui-v2 && npm run encoding:check && git diff --check`

Expected: all commands exit with code 0 and no whitespace errors.

- [ ] **Step 6: Inspect the surgical diff**

Run: `git diff -- server/scripts/verifyMultiImageUpload.js styles.css`

Expected: the diff contains only the four CSS contract assertions plus the two grid declarations; every line maps directly to preventing compressed thumbnail rows.

- [ ] **Step 7: Commit the verified fix**

```bash
git add server/scripts/verifyMultiImageUpload.js styles.css
git commit -m "fix: preserve reference thumbnail height"
```
