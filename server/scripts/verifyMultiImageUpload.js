const assert = require("assert");
const fs = require("fs");
const path = require("path");
const {
  fileIdentity,
  filesPendingLibrarySave,
  mergeImageFiles,
  removeImageFile
} = require("../../uploadFileCollection");

const file = (name, size, lastModified) => ({ name, size, lastModified });
const a = file("a.png", 10, 1);
const b = file("b.png", 20, 2);

assert.deepStrictEqual(mergeImageFiles([a], [b]).files, [a, b], "a later selection should append");
assert.strictEqual(mergeImageFiles([a], [a]).duplicateCount, 1, "duplicate files should be counted and ignored");
assert.strictEqual(
  mergeImageFiles([], Array.from({ length: 9 }, (_, index) => file(`${index}.png`, index, index))).files.length,
  8,
  "the collection should retain no more than eight files"
);
assert.deepStrictEqual(removeImageFile([a, b], fileIdentity(a)), [b], "removal should preserve the other files");
assert.deepStrictEqual(
  filesPendingLibrarySave([a, b], new Set([fileIdentity(a)])),
  [b],
  "files saved in this session should not be submitted twice"
);

const projectRoot = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(projectRoot, "index.html"), "utf8");
const app = fs.readFileSync(path.join(projectRoot, "app.js"), "utf8");
const css = fs.readFileSync(path.join(projectRoot, "styles.css"), "utf8");
const helper = fs.readFileSync(path.join(projectRoot, "uploadFileCollection.js"), "utf8");

const referenceLibraryDialogStart = css.indexOf(".reference-library-dialog {");
const referenceLibraryDialogCss = css.slice(
  referenceLibraryDialogStart,
  css.indexOf("}", referenceLibraryDialogStart) + 1
);
assert(
  /grid-template-rows:\s*auto\s+auto\s+auto\s+auto\s+auto\s+minmax\(160px,\s*1fr\)\s+auto/.test(
    referenceLibraryDialogCss
  ),
  "reference library upload feedback should not consume the asset grid's flexible row"
);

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

assert(html.includes('<script src="uploadFileCollection.js"></script>'), "the helper should load before the app");
assert(html.includes('<script src="assetLibrarySelection.js"></script>'), "the asset library selection helper should load before the app");
assert(/const selectedUploadFiles = new Map\(\)/.test(app), "the app should retain per-input file collections");
assert(/mergeImageFiles\(current, incoming, 8\)/.test(app), "new selections should merge with current files");
assert(/dataset\.uploadRemove/.test(app), "previews should expose per-file remove identities");
assert(/input\.value\s*=\s*""/.test(app), "the native input should reset after each selection");
assert(/\.upload-preview-remove/.test(css), "thumbnail remove buttons should be styled");
assert(/\.upload-preview-grid\s*\{[\s\S]*?display:\s*flex;/.test(css), "previews should use a one-row flex rail");
assert(/overflow-x:\s*auto/.test(css), "the preview rail should scroll horizontally");
assert(/flex:\s*0\s+0\s+66px/.test(css), "preview items should stay 66 pixels wide");
assert(/\.mini-upload\s*>\s*\.upload-copy/.test(css), "upload header styles should not match the preview rail");
const singleInspector = html.slice(
  html.indexOf('<aside class="brief-inspector single-inspector">'),
  html.indexOf('<section class="canvas-workspace single-workspace">')
);
const singleWorkspace = html.slice(
  html.indexOf('<section class="canvas-workspace single-workspace">'),
  html.indexOf('<aside class="ai-assistant single-assistant">')
);
assert(!singleInspector.includes('id="singleProductFile"'), "single product selection should leave the inspector");
assert(singleWorkspace.includes('class="single-material-pickers"'), "single canvas should expose a compact material picker row");
for (const inputId of ["singleProductFile", "singleReferenceFile"]) {
  assert(singleWorkspace.includes(`id="${inputId}"`), `${inputId} should remain a canvas-scoped library anchor`);
  assert(singleWorkspace.includes(`data-reference-library-target="${inputId}"`), `${inputId} should open the library from the canvas`);
  assert(
    singleWorkspace.includes(`data-single-material-list="${inputId}"`),
    `${inputId} should render selected thumbnails inside its picker`
  );
}
assert(app.includes("function renderSingleMaterialSelection(inputId)"), "single materials should share one renderer");
assert(app.includes("FrameAssetLibrary.remove(inputId, asset.id)"), "single thumbnail removal should target its own input");
assert(!app.includes('className = "single-material-selection-name"'), "single thumbnails should not render visible names");
assert(!singleWorkspace.includes('data-save-upload="singleProductFile"'), "single product selection should not expose a save row");
assert(!singleWorkspace.includes('data-save-upload="singleReferenceFile"'), "single reference selection should not expose a save row");
assert.strictEqual((html.match(/data-save-upload=/g) || []).length, 3, "only non-single direct uploads should keep manual library saving");
const fittedSingleCanvasCss = css.slice(
  css.indexOf('body[data-view="single"] .single-canvas-area'),
  css.indexOf('body[data-view="single"] .reference-visual')
);
assert(/grid-template-rows:\s*auto auto/.test(fittedSingleCanvasCss), "single output should size from its square content");
assert(/gap:\s*12px/.test(fittedSingleCanvasCss), "single canvas sections should use compact spacing");
assert(/padding:\s*10px 14px 14px/.test(fittedSingleCanvasCss), "single materials should align with precision padding");
const squarePreviewCss = css.slice(css.indexOf("/* Single-image square preview */"));
assert(/\.output-frame\s*\{[\s\S]*?width:\s*min\(100%,\s*620px\)/.test(squarePreviewCss), "single output frame should be responsive and capped at 620 pixels");
assert(/justify-self:\s*center/.test(squarePreviewCss), "single output frame should be horizontally centered");
assert(/:is\(\.single-output-empty,\s*\.single-generated-art,\s*\.output-frame\s*>\s*\.canvas-loading\)[\s\S]*?aspect-ratio:\s*1\s*\/\s*1/.test(squarePreviewCss), "all single output states should remain square");
assert(/\.single-generated-art[\s\S]*?background-image:\s*none/.test(squarePreviewCss), "single generated art should use a neutral background without decorative side fills");
const singleMaterialCss = css.slice(css.indexOf(".single-materials-frame"), css.indexOf(".reference-thumb-stack"));
assert(/\.single-material-picker\s*\{[\s\S]*?min-height:\s*66px/.test(singleMaterialCss), "single pickers should match precision height");
assert(/\.single-material-selection-list\s*\{[\s\S]*?grid-auto-flow:\s*column/.test(singleMaterialCss), "single thumbnails should stay in one row");
assert(/\.single-material-selection-list\s*\{[\s\S]*?overflow-x:\s*auto/.test(singleMaterialCss), "single thumbnails should scroll horizontally");
assert(!/body\[data-view="single"\][\s\S]{0,1800}max-height:\s*58vh/.test(css), "single output should not keep the old preview cap");
const singleGeneratedImageStart = css.indexOf(".single-generated-art .generated-preview-image");
const singleGeneratedImageCss = css.slice(singleGeneratedImageStart, css.indexOf("}", singleGeneratedImageStart) + 1);
assert(/object-fit:\s*contain/.test(singleGeneratedImageCss), "single generated images should remain fully visible");
assert(/\.single-material-picker-wrap\s*\{[\s\S]*?display:\s*flex;/.test(css), "single material cards should stretch to equal height");
assert(/const savedLibraryFileIdentities = new Map\(\)/.test(app), "the app should track files saved in this session");
assert(/filesPendingLibrarySave/.test(app), "library saves should exclude files already saved in this session");
assert(/apiRequest\("\/api\/reference-assets\/upload"/.test(app), "manual save should use the reference library upload API");
assert(/\.upload-library-save/.test(css), "manual library save buttons should be styled");
for (const inputId of ["referenceFile", "suiteProductFile", "suiteReferenceFile", "singleProductFile", "singleReferenceFile"]) {
  assert(new RegExp(`id="${inputId}"[^>]*multiple`).test(html), `${inputId} should allow native multi-selection`);
}
const reusableInputIds = [
  "referenceFile", "temuProductIdentityFiles", "temuCreativeReferenceFiles",
  "suiteProductFile", "suiteReferenceFile", "singleProductFile", "singleReferenceFile",
  "precisionSourceFile", "precisionReplacementFile", "precisionAngleFile", "precisionLayoutFile"
];
assert.strictEqual(new Set(reusableInputIds).size, 11, "the reusable business upload inventory should contain eleven unique entries");
for (const inputId of reusableInputIds) {
  assert(html.includes(`data-reference-library-target="${inputId}"`), `${inputId} should reuse library assets`);
}
assert(!html.includes('data-reference-library-target="precisionManualFile"'), "manual precision delivery should remain upload-only");
assert(/id="referenceLibraryUpload"[^>]*multiple/.test(html), "asset library should accept multiple image uploads");
assert(html.includes("上传图片"), "asset library should expose a concise upload action");
assert(html.includes('id="referenceLibraryUploadFeedback"'), "asset library should expose upload feedback");
assert(app.includes('document.querySelector("#referenceLibraryUploadFeedback")'), "library uploads should update modal-local feedback");
const libraryUploadHandler = app.slice(
  app.indexOf('document.querySelector("#referenceLibraryUpload").addEventListener'),
  app.indexOf("window.FrameAssetLibrary")
);
assert(
  libraryUploadHandler.indexOf('event.target.value = "";') < libraryUploadHandler.indexOf("try {"),
  "library upload input should reset before the request so the same file can be retried"
);
console.log(JSON.stringify({ ok: true, cases: 53 }, null, 2));
