const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const css = fs.readFileSync(path.join(root, "styles.css"), "utf8");
const controller = fs.readFileSync(path.join(root, "templateApply.js"), "utf8");
const server = fs.readFileSync(path.join(root, "server", "index.js"), "utf8");
const importedAssetRoot = path.join(root, "assets", "template-apply");

for (const required of [
  'data-view="templateApply"',
  'id="templateApplyView"',
  'class="template-apply-categories"',
  'id="templateApplyGallery"',
  'id="templateApplyModal"',
  'id="templateApplyModalGallery"',
  'id="templateApplySetWorkspace"',
  'id="templateApplySetWorkspaceTitle"',
  'id="templateApplySetPageRail"',
  'id="templateApplySetMaterialLibrary"',
  'id="templateApplySetMaterials"',
  'id="templateApplySetCanvas"',
  'id="templateApplySetExport"',
  'id="templateApplySetLayerLibrary"',
  'id="templateApplySetLayerList"',
  'id="templateApplyProductInput"',
  'id="templateApplyAnnotationBrushColor"',
  'id="templateApplyAnnotationTextColor"',
  'id="templateApplyRefresh"',
  'id="templateApplyRefreshStatus"',
  '<script src="templateApply.js"></script>'
]) {
  assert.equal(html.includes(required), true, `template apply UI must include ${required}`);
}

for (const required of [
  ".template-apply-view",
  ".template-apply-categories",
  ".template-apply-gallery",
  ".template-apply-gallery-item",
  ".template-apply-modal",
  ".template-apply-modal-gallery",
  ".template-apply-modal-upload",
  ".template-apply-set-workspace",
  ".template-apply-set-canvas",
  ".template-apply-layer-editor",
  ".template-apply-set-layer-library",
  ".template-apply-set-page-rail",
  ".template-apply-set-material-library"
]) {
  assert.equal(css.includes(required), true, `template apply CSS must include ${required}`);
}
assert.match(css, /\.template-apply-view\.is-set-workspace/,
  "set workspace must become an in-module page instead of a modal overlay");
assert.match(css, /\.template-apply-set-view/,
  "set workspace must have a dedicated in-module view layout");
assert.match(css, /\.template-apply-view\.is-set-workspace[\s\S]*?height: calc\(100vh - 36px\);/,
  "set workspace view must fill the available application height");
assert.match(css, /\.template-apply-set-workspace[\s\S]*?height: 100%;/,
  "set workspace must stretch to the full view height");
assert.equal(css.includes(".template-apply-view.active {\n  background: transparent;\n}"), true,
  "template apply must use a transparent canvas");
assert.match(css, /\.template-apply-content \{[\s\S]*background: transparent;/,
  "template apply content must not add a colored panel behind the images");
assert.equal(css.includes("grid-template-columns: repeat(4, minmax(0, 1fr));"), true,
  "template gallery must use four columns so each cover is larger");
assert.equal(css.includes(".template-apply-gallery {\n  display: grid;\n  grid-template-columns: repeat(5, minmax(0, 1fr));"), false,
  "template gallery must not keep the smaller five-column desktop layout");
assert.match(css, /\.template-apply-set-page-panel[\s\S]*?overflow-y: auto;/,
  "set page rail must be vertically scrollable");
assert.match(css, /\.template-apply-set-page-panel::\-webkit-scrollbar[\s\S]*?width: 7px;/,
  "set page rail must expose a visible scrollbar");
assert.equal(css.includes(".template-apply-set-canvas img {"), false,
  "canvas preview styling must not leak shadows or size limits onto material layer images");
assert.equal(css.includes(".template-apply-set-canvas > img {"), true,
  "canvas preview styling must target only the direct preview image");
assert.match(css, /\.template-apply-set-canvas \{[\s\S]*?aspect-ratio: 1 \/ 1;/,
  "the editable canvas must remain square so direct manipulation matches the exported image");
assert.equal(css.includes("width: min(78%, 980px);"), false,
  "single conversation composer must keep its original horizontal length");
assert.equal(css.includes(".single-conversation-composer textarea {\n  padding: 10px 12px;"), true,
  "single conversation prompt input height must remain unchanged");
assert.equal(css.includes(".single-conversation-composer > .single-conversation-composer-actions {\n  gap: 6px;\n  padding: 5px 0 0;"), true,
  "single conversation composer vertical spacing must remain unchanged");

for (const required of [
  "FrameTemplateApply",
  "renderTemplateGallery",
  "renderTemplatePages",
  "renderTemplateSetWorkspace",
  "buildTemplateCanvasExportPlan",
  "openTemplateWorkspace",
  "openTemplate",
  "createTemplateApplyState",
  "mergeTemplateLibraries"
]) {
  assert.equal(controller.includes(required), true, `template apply controller must expose ${required}`);
}
assert.equal(controller.includes("libraryApi"), true, "template apply should support loading an updated library");
assert.equal(controller.includes("refreshImportedLibrary"), true, "template apply should expose the refresh action");
assert.match(controller, /allTemplates = mergeTemplateLibraries\(IMPORTED_TEMPLATES, result\?\.templates\)/,
  "refreshing the imported library should reconcile stale dynamic template cards");
assert.equal(server.includes('app.use("/api/template-apply", templateApplyLibraryRoutes)'), true,
  "the server should mount the incremental template library routes");
assert.equal(controller.includes("/assets/templates/"), false,
  "template apply must not preload the existing single-image source assets");
for (const forbidden of [
  'id="templateApplyWorkspace"',
  'id="templateApplyTemplateCount"',
  'class="template-apply-head"',
  'class="template-apply-card-copy"',
  'class="template-apply-preview"'
]) {
  assert.equal(html.includes(forbidden), false, `template apply must not include ${forbidden}`);
}
assert.equal(controller.includes("renderTemplateCards"), false,
  "template apply must render an image gallery instead of information cards");
assert.match(controller, /templateApplyFixedElements/,
  "set workspace must declare one fixed element library shared by the whole set");
assert.match(controller, /data-set-page-index/,
  "set workspace must support switching pages inside one template set");
assert.match(controller, /setCanvasImage\.hidden = true/,
  "set workspace canvas must start blank instead of showing the source page");
assert.match(controller, /setCanvasLayers\.addEventListener\("pointerdown"/,
  "canvas material layers must start a pointer drag");
assert.match(controller, /moveTemplateCanvasLayer\(drag\.startLayers/,
  "canvas dragging must persist movement in canvas coordinates");
assert.match(controller, /setLayerEditor\.addEventListener\("input"/,
  "selected layer editing must persist scale and prompt changes");
assert.match(controller, /setLayerList\.addEventListener\("click"/,
  "the layer panel must select, reorder, hide and lock canvas layers");
assert.match(controller, /generateCanvasLayer/,
  "a selected canvas layer must be independently generatable");
assert.equal(controller.includes('<span>${escapeHtml(layer.name)}</span>'), false,
  "canvas layers must not render overlay labels on top of materials");
assert.equal(css.includes('.template-apply-set-canvas .template-apply-layer-object.is-selected'), true,
  "canvas selection must not add a visible overlay to the material");
assert.equal(html.includes('id="templateApplySetElementLibrary"'), false,
  "set workspace right rail must no longer be the fixed element library");
assert.match(controller, /template\.materials/,
  "set workspace must render materials belonging to the selected template");
assert.match(controller, /templateApplyShell\.hidden = true/,
  "opening a set must move from the template gallery to the next in-module step");
assert.match(controller, /templateApplyShell\.hidden = false/,
  "returning from a set must restore the template gallery step");
assert.equal(controller.includes("URL.createObjectURL"), true,
  "template apply must preview the uploaded product locally");
assert.equal(css.includes('body[data-view="templateApply"] .template-apply-view.active {\n  animation: none;\n}'), true,
  "template modal backdrop must not be constrained by the view entrance transform");
assert.equal(controller.includes("flatMap"), false,
  "template apply must show only one cover image for each template");
assert.match(controller, /templates\.map\(\(template\)/,
  "template apply gallery must render one tile per template");
assert.equal(html.includes('class="template-apply-toolbar"'), false,
  "template categories must be separated from the gallery instead of floating as a toolbar");
for (const forbidden of [
  'id="templateApplyColor"',
  'id="templateApplyCopy"',
  'id="templateApplySellingPoint"',
  'id="templateApplyGenerate"',
  'class="template-apply-settings"'
]) {
  assert.equal(html.includes(forbidden), false, `template apply must not include ${forbidden}`);
}
for (const forbidden of [
  "templateApplyColor",
  "templateApplyCopy",
  "templateApplySellingPoint",
  "templateApplyGenerate"
]) {
  assert.equal(controller.includes(forbidden), false, `template apply controller must not include ${forbidden}`);
}
assert.match(controller, /renderTemplateGallery\(templates/,
  "template apply must render every template page into the image wall");
for (const [folder, expectedCount] of [
  ["eyebrow-pencil", 14],
  ["eyeshadow", 7],
  ["lip-liner", 13],
  ["lip-gloss", 15],
  ["blush", 14]
]) {
  const folderPath = path.join(importedAssetRoot, folder);
  assert.equal(fs.existsSync(folderPath), true, `${folder} template assets must be imported`);
  const imageCount = fs.readdirSync(folderPath).filter((file) => /\.(avif|jpe?g|png|webp)$/i.test(file)).length;
  assert.equal(imageCount, expectedCount, `${folder} must keep all ${expectedCount} imported pages`);
  assert.equal(controller.includes(`/assets/template-apply/${folder}/`), true,
    `${folder} must be wired into the template library`);
}
assert.match(server, /"\/templateApply\.js"/, "the local server must serve the template apply controller");
for (const label of ["眼部", "唇部", "腮红"]) {
  assert.equal(html.includes(`data-template-filter="${label === "眼部" ? "eye" : label === "唇部" ? "lip" : "blush"}"`), true,
    `${label} must be available as a template category filter`);
}

console.log(JSON.stringify({ ok: true, cases: 4 }, null, 2));
