const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const controller = require(path.join(root, "templateApply.js"));
const controllerSource = fs.readFileSync(path.join(root, "templateApply.js"), "utf8");
const appSource = fs.readFileSync(path.join(root, "app.js"), "utf8");

for (const required of [
  'id="templateApplyShadeInput"',
  'id="templateApplyAddShade"',
  'id="templateApplyShadeList"',
  'id="templateApplyWorkflowSubmit"',
  'id="templateApplyWorkflowStatus"',
  'id="templateApplyProductPaste"',
  'id="templateApplyPagePreview"',
  'id="templateApplyPagePreviewImage"',
  'id="templateApplyPageProductPaste"',
  'id="templateApplySingleGenerate"',
  'id="templateApplyBatchGenerate"',
  'id="templateApplySelectedCount"',
  'id="templateApplyOutputResults"',
  'id="templateApplyLipColorMode"',
  'id="templateApplyLipColorInput"',
  'id="templateApplyLipPanelOptions"',
  'id="templateApplyTextMode"',
  'id="templateApplyTextInput"',
  'id="templateApplySetWorkspace"',
  'id="templateApplySetCanvas"',
  'id="templateApplySetLayerLibrary"',
  'id="templateApplySetLayerList"'
  ,'id="templateApplySetLayerEditor"'
]) {
  assert.equal(html.includes(required), true, `workflow UI must include ${required}`);
}
assert.match(controllerSource, /templateApplyShell\.hidden = true/,
  "set editing must not be opened as a temporary modal");

const workflow = controller.createTemplateWorkflow("lip-gloss");
assert.deepEqual(workflow.replace, ["主产品图", "色号信息", "唇色展示"],
  "lip gloss workflow must declare the replaceable product fields");
assert.deepEqual(workflow.preserve, ["原模板排版", "页面顺序", "场景与构图", "文案结构"],
  "lip gloss workflow must declare the preserved template fields");

const setWorkspace = controller.renderTemplateSetWorkspace({
  title: "Test set",
  pages: ["/page-1.jpg", "/page-2.jpg"]
}, 1);
assert.equal(setWorkspace.index, 1, "set workspace must select the requested page");
assert.equal(setWorkspace.pageCount, 2, "set workspace must expose the full set page count");
assert.match(setWorkspace.pageRail, /data-set-page-index="1"/,
  "set workspace page rail must render every page switch target");
const canvasWorkspace = controller.renderTemplateSetWorkspace({
  title: "Canvas set",
  pages: ["/page-1.jpg"],
  materials: [{ url: "/material-1.png" }]
}, 0, [
  { id: "canvas-background", name: "白色背景", type: "background", locked: true, editable: false, visible: true, x: 0, y: 0, width: 100, height: 100 },
  { id: "material-1", name: "素材 01", assetUrl: "/material-1.png", locked: false, editable: true, visible: true, x: 10, y: 10, width: 40, height: 40 }
], "material-1");
assert.match(canvasWorkspace.canvas, /data-canvas-layer-id="material-1"/,
  "canvas should render a clicked material as a layer");
assert.match(canvasWorkspace.layers, />图层 02</,
  "layer panel should assign the clicked material a simple sequential label");
assert.equal(canvasWorkspace.layers.includes("素材 01"), false,
  "layer panel should not expose the material source name");
assert.equal(setWorkspace.elements.includes("待接入"), true,
  "set workspace must show fixed element placeholders before assets are connected");

let shades = [];
shades = controller.addTemplateShade(shades, " 01 Cherry ");
shades = controller.addTemplateShade(shades, "02 Rose");
shades = controller.addTemplateShade(shades, "01 Cherry");
assert.deepEqual(shades, ["01 Cherry", "02 Rose"], "shade codes must be normalized and deduplicated");
assert.deepEqual(controller.removeTemplateShade(shades, "01 Cherry"), ["02 Rose"],
  "a shade code must be removable without changing other codes");
assert.match(controller.renderShadeList(shades), /01 Cherry/);
assert.match(controller.renderShadeList(shades), /02 Rose/);
assert.match(controllerSource, /addEventListener\("paste"/,
  "the product area must accept pasted images");
assert.match(controllerSource, /renderTemplatePagePreview/,
  "the workflow must support opening one template page for preview");
assert.equal(html.includes('id="templateApplyLayerList"'), false,
  "the preview must not expose the technical layer list");
assert.equal(html.includes('id="templateApplyLayerObjects"'), false,
  "the preview must not expose movable layer boxes");
assert.match(controllerSource, /buildTemplatePrompt/,
  "replacement choices must be compiled into the fixed template prompt");
assert.match(controllerSource, /generationApi\?\.createTask/,
  "single page generation must create a backend task through the injected API");
assert.match(controllerSource, /generationApi\?\.createAssets/,
  "single page generation must upload the product image as a task asset");
assert.match(controllerSource, /reference_layout/,
  "single page generation must upload the original template as a layout reference");
assert.match(controllerSource, /fetch\(templateReferenceUrl\)/,
  "single page generation must load the selected template page as a reference image");
assert.match(controllerSource, /templateApplyAnnotationCanvas/,
  "single page preview must provide an annotation canvas");
assert.match(controllerSource, /templateApplyAnnotationTextLayer/,
  "single page preview must provide a text annotation layer");
assert.match(controllerSource, /pageTextAnnotations/,
  "text annotations must be retained for the selected template page");
assert.match(controllerSource, /annotationMode === "text"/,
  "the text tool must create a text box at the clicked image position");
assert.match(controllerSource, /annotationBrushColor/,
  "the brush color must be configurable");
assert.match(controllerSource, /annotationTextColor/,
  "the text annotation color must be configurable");
assert.match(controllerSource, /context\.strokeStyle = annotationBrushColor/,
  "new brush strokes must use the selected brush color");
assert.match(controllerSource, /box\.style\.color = annotationTextColor/,
  "text annotations must use the selected text color");
assert.match(controllerSource, /annotationCommentToggle\.addEventListener\("click", \(event\) => \{\s*event\.preventDefault\(\);\s*annotationMode = "text";/,
  "clicking the text tool must explicitly enter text mode instead of toggling back to drawing");
assert.match(controllerSource, /if \(annotationMode === "text"\) \{\s*event\.preventDefault\(\);/,
  "text mode must prevent the canvas drawing path from handling the click");
assert.match(controllerSource, /is-editing/,
  "text annotations must distinguish editing state from the clean display state");
assert.match(controllerSource, /template-apply-annotation-text-drag/,
  "text annotations must provide a drag handle for repositioning");
assert.match(controllerSource, /templateApplyAnnotationRemoveBackground/,
  "single page preview must provide a background removal control");
assert.match(controllerSource, /templateApplyAnnotationBrushSize/,
  "single page preview must provide a brush size control");
assert.match(controllerSource, /pageAnnotations/,
  "page annotations must be retained for the selected template page");
assert.match(controllerSource, /pageEdits/,
  "annotation comments and background edits must be retained per template page");
assert.match(controllerSource, /removeBackground/,
  "background removal must be included in the page edit instructions");
assert.match(controllerSource, /localFile: annotatedTemplateFile,[\s\S]*?type: "reference_layout"/,
  "the annotated image must use the ordinary template reference asset type");
assert.doesNotMatch(controllerSource, /localFile: annotatedTemplateFile,[\s\S]*?type: "style_reference"/,
  "template generation must not upload a precision-only style reference asset");
assert.match(controllerSource, /annotated reference image/,
  "the prompt must explain that annotations are edit instructions");
assert.match(controllerSource, /canvas\.toBlob/,
  "AVIF template references must be converted to an uploadable image format");
assert.match(controllerSource, /template-\$\{current\.selectedTemplateId\}-\$\{pageIndex \+ 1\}\.png/,
  "template references must be uploaded with a supported file extension");
assert.match(controllerSource, /generationApi\?\.createGeneration/,
  "single page generation must submit the fixed prompt and reference asset");
assert.match(controllerSource, /generationApi\?\.pollJob/,
  "single page generation must follow the backend job to completion");
assert.match(controllerSource, /if \(!completed\?\.job\)/,
  "single page generation must reject missing backend results");
assert.match(controllerSource, /completed\.job\.status !== "succeeded"/,
  "single page generation must reject failed backend jobs");
assert.match(controllerSource, /if \(!imageUrl\)/,
  "single page generation must reject a completed job without an image");
assert.match(controllerSource, /throw error;/,
  "generation errors must reach the selected-page workflow");
assert.match(controllerSource, /if \(!version\?\.assetId\)/,
  "generated output must not fall back to an input asset");
assert.match(controllerSource, /pageDrafts/,
  "each template page must save its own replacement settings");
assert.match(controllerSource, /generateSelectedPages/,
  "the workflow must generate only the selected template pages");
assert.match(controllerSource, /for \(const pageIndex of selectedPageIndexes\)/,
  "batch generation must iterate over selected page indexes only");
assert.match(controllerSource, /generatedPages/,
  "completed template results must be retained after the single preview closes");
assert.match(controllerSource, /renderGeneratedResults/,
  "completed template results must be rendered in the template modal");
assert.match(appSource, /generationApi:\s*\{/,
  "the application must inject the existing backend generation chain");
assert.match(appSource, /imageModelSelection,\s*generationApi:/,
  "the template workspace must receive the shared provider and model selector");
assert.match(appSource, /input\.modelConfig\?\.model[\s\S]*input\.modelConfig[\s\S]*selectedImageModelConfig/,
  "layer generation must submit the provider and model chosen for that layer");
assert.equal(html.includes('id="templateApplyReplaceProduct"'), false,
  "product replacement is mandatory and must not be shown as a checkbox");
const fixedPrompt = controller.buildTemplatePrompt({
  lipColorMode: "custom",
  lipColorValue: "03 Peach Blossom",
  lipPanels: [
    { mode: "keep" },
    { mode: "custom", value: "05 Rose" },
    { mode: "keep" },
    { mode: "custom", value: "07 Cherry" }
  ],
  textMode: "keep"
});
assert.match(fixedPrompt, /03 Peach Blossom/);
assert.match(fixedPrompt, /right-side lip panel 2.*05 Rose/i);
assert.match(fixedPrompt, /right-side lip panel 4.*07 Cherry/i);
assert.doesNotMatch(fixedPrompt, /Replace the template text/);
const textEditPrompt = controller.buildTemplatePrompt({
  selectedTemplateId: "lip-gloss",
  currentPageIndex: 0,
  pageTextAnnotations: {
    "lip-gloss:0": [{ text: "改成 YOYCY BEAUTY", x: 62, y: 10 }]
  }
});
assert.match(textEditPrompt, /replace the original text/i,
  "annotated text instructions must replace the marked original text");
assert.match(textEditPrompt, /original font/i,
  "replacement text must preserve the original font styling");
assert.match(textEditPrompt, /do not add.*subtitle/i,
  "replacement text must not be interpreted as an added subtitle");
const styles = fs.readFileSync(path.join(root, "styles.css"), "utf8");
assert.match(styles, /width: min\(1280px, calc\(100vw - 32px\)\)/,
  "single page preview must use the larger viewport width");
assert.match(styles, /height: min\(900px, calc\(100vh - 32px\)\)/,
  "single page preview must use the larger viewport height");
assert.match(styles, /grid-template-columns: minmax\(0, 1fr\) 300px/,
  "single page preview must give the settings panel readable width");
assert.match(styles, /\.template-apply-page-preview-actions h3[^\n]*font-size: 24px/,
  "single page preview heading must be larger");
assert.match(styles, /\.template-apply-option-row,\n\.template-apply-lip-panel-row[^\n]*\n  display: grid;/,
  "single page replacement controls must remain structured");
assert.match(styles, /\.template-apply-option-row,\n\.template-apply-lip-panel-row[\s\S]*?font-size: 13px/,
  "single page replacement labels must be readable");
assert.match(styles, /\.template-apply-page-preview-image-wrap[\s\S]*?overflow: auto;/,
  "single page preview image area must allow the full image to be viewed");
assert.match(styles, /@media \(max-width: 1050px\)/,
  "single page preview must have a narrow viewport layout");
assert.match(styles, /object-fit: contain;/,
  "single page image must fit without cropping");
assert.match(fs.readFileSync(path.join(root, "styles.css"), "utf8"), /width: min\(1440px, 96vw\);/,
  "the template preview dialog must use the larger layout");
assert.match(fs.readFileSync(path.join(root, "styles.css"), "utf8"), /minmax\(190px, 1fr\)/,
  "template pages must be visually larger in the set preview");

console.log(JSON.stringify({ ok: true, cases: 3 }, null, 2));
