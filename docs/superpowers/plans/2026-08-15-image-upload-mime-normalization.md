# Image Upload MIME Normalization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Allow valid supported images to enter Prompt generation when browser-declared MIME and filename extension disagree, while preserving byte-based image validation.

**Architecture:** Keep `validateImageFile` as the single boundary for in-memory task and reference uploads. Require a supported filename extension, detect the actual file type from bytes, and return the detected MIME/extension as authoritative instead of rejecting a disagreement before detection.

**Tech Stack:** Node.js CommonJS, `file-type`, `sharp`, repository verification scripts.

## Global Constraints

- Supported filename extensions remain `.jpg`, `.jpeg`, `.png`, `.webp`, and `.gif`.
- Detected content must remain JPEG, PNG, WebP, or GIF.
- `.txt`, HEIC, corrupt, oversized, and over-pixel-limit inputs remain rejected.
- No frontend, provider, object-storage permission, deployment configuration, or unrelated upload-flow changes.
- A local repair does not authorize a production release.

---

### Task 1: Normalize Supported Image MIME Mismatches

**Files:**
- Modify: `server/scripts/verifyStoredImageUpload.js:54-93`
- Modify: `server/middleware/validateImageUpload.js:18-65`
- Modify after verification: `.agents/skills/diagnosing-frame-errors/references/error-catalog.md`

**Interfaces:**
- Consumes: `validateImageFile(file, limits)` where `file` contains `originalname`, `mimetype`, and `buffer`.
- Produces: `{ extension, mimeType, width, height, sha256 }` with `extension` and `mimeType` derived from detected bytes.

- [x] **Step 1: Write the failing regression test**

Add these assertions to `validationCases()` after the valid PNG baseline:

```js
assert.deepEqual(await validateImageFile(imageFile({
  originalname: "pixel.jpg",
  mimetype: "image/png"
})), {
  extension: "png",
  mimeType: "image/png",
  width: 1,
  height: 1,
  sha256: "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460"
});
assert.deepEqual(await validateImageFile(imageFile({
  originalname: "pixel.jpg",
  mimetype: "image/jpeg"
})), {
  extension: "png",
  mimeType: "image/png",
  width: 1,
  height: 1,
  sha256: "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460"
});
```

These tests catch reintroducing either the pre-detection extension/MIME equality rejection or a post-detection equality check against browser MIME.

- [x] **Step 2: Run the focused verifier and confirm RED**

Run: `npm.cmd run verify:stored-image-upload`

Expected: FAIL with `Image file extension and declared MIME type do not agree` from the new mismatch case.

- [x] **Step 3: Implement the minimal producer-side repair**

In `validateImageFile`:

```js
const declaredExtension = path.extname(String(file.originalname || "")).slice(1).toLowerCase();
if (!ALLOWED_TYPES.has(declaredExtension)) {
  throw validationError("Image file extension is not supported");
}
```

Remove the pre-detection equality comparison. After `fileTypeFromBuffer`, accept only a detected extension present in `ALLOWED_TYPES`; continue returning `detected.mime` and the normalized detected extension. Do not use `file.mimetype` as an authority.

- [x] **Step 4: Run focused and adjacent verification**

Run:

```powershell
npm.cmd run verify:stored-image-upload
npm.cmd run verify:multi-upload
npm.cmd run verify:prompt-optimization-ui
npm.cmd run encoding:check
```

Expected: all commands exit `0`; the stored-image verifier reports two additional cases after its case count is incremented from `21` to `23`.

- [x] **Step 5: Update the FRAME error catalog after proof**

Follow the catalog maintenance workflow. Add a concise entry searchable by `Image file extension and declared MIME type do not agree`, naming the Prompt workspace upload trigger, the premature browser-metadata equality check, the byte-authoritative repair, the regression verifier, and the eventual implementation commit evidence.

- [x] **Step 6: Review and commit the repair**

Run `git diff --check` and inspect only the three task files. Stage only those files, then commit with:

```powershell
git commit -m "fix: normalize uploaded image MIME metadata"
```
