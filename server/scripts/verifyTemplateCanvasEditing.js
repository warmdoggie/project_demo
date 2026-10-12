const assert = require("node:assert/strict");
const controller = require("../../templateApply.js");

const original = [
  { id: "background", type: "background", name: "白色背景", x: 0, y: 0, width: 100, height: 100, locked: true },
  { id: "material-1", type: "material", name: "素材 01", x: 10, y: 12, width: 40, height: 40, locked: false },
  { id: "material-2", type: "material", name: "素材 02", x: 30, y: 20, width: 30, height: 30, locked: false }
];

const scaled = controller.scaleTemplateCanvasLayer(original, "material-1", 150);
assert.deepEqual(
  scaled.find((layer) => layer.id === "material-1"),
  { id: "material-1", type: "material", name: "素材 01", x: 0, y: 2, width: 60, height: 60, locked: false },
  "scaling a material must preserve its center and aspect ratio while remaining inside the canvas"
);
assert.deepEqual(original[1],
  { id: "material-1", type: "material", name: "素材 01", x: 10, y: 12, width: 40, height: 40, locked: false },
  "scaling must not mutate the stored layer snapshot");

const resized = controller.resizeTemplateCanvasLayer([
  { id: "material", type: "material", x: 10, y: 20, width: 40, height: 20, scalePercent: 100, locked: false }
], "material", "se", 10, 5);
assert.deepEqual(resized[0], {
  id: "material", type: "material", x: 10, y: 20, width: 50, height: 25, scalePercent: 125, locked: false
}, "dragging the southeast handle must resize proportionally around the opposite corner");
const resizedFromTopLeft = controller.resizeTemplateCanvasLayer([
  { id: "material", type: "material", x: 10, y: 20, width: 40, height: 20, scalePercent: 100, locked: false }
], "material", "nw", 10, 5);
assert.deepEqual(resizedFromTopLeft[0], {
  id: "material", type: "material", x: 20, y: 25, width: 30, height: 15, scalePercent: 75, locked: false
}, "dragging the northwest handle must keep the southeast corner fixed");

const raised = controller.reorderTemplateCanvasLayer(original, "material-1", "raise");
assert.deepEqual(raised.map((layer) => layer.id), ["background", "material-2", "material-1"],
  "raising a layer must move it one visual level above its neighbor");
const backgroundRaised = controller.reorderTemplateCanvasLayer(original, "background", "raise");
assert.deepEqual(backgroundRaised.map((layer) => layer.id), ["background", "material-1", "material-2"],
  "the locked background must remain the bottom layer");

const withoutMaterial = controller.removeTemplateCanvasLayer(original, "material-1");
assert.deepEqual(withoutMaterial.map((layer) => layer.id), ["background", "material-2"],
  "deleting a selected material must remove it from the canvas layer list");
const withoutBackground = controller.removeTemplateCanvasLayer(original, "background");
assert.deepEqual(withoutBackground.map((layer) => layer.id), ["background", "material-1", "material-2"],
  "the white canvas background must remain when deletion is requested");

const edited = controller.updateTemplateCanvasLayer(original, "material-2", {
  prompt: "把产品替换成参考图中的银色唇釉",
  referenceFileName: "silver-lip-gloss.png"
});
assert.equal(edited[2].prompt, "把产品替换成参考图中的银色唇釉");
assert.equal(edited[2].referenceFileName, "silver-lip-gloss.png");
assert.equal(original[2].prompt, undefined, "layer editing must not mutate previous state");

const layerPrompt = controller.buildTemplateLayerPrompt({
  name: "主产品",
  prompt: "把产品替换成参考图中的银色唇釉"
});
assert.equal(layerPrompt,
  "把产品替换成参考图中的银色唇釉",
  "the layer prompt must keep the user's request as the only generation instruction");

const layerList = controller.renderTemplateLayers(original, "material-2");
assert.match(layerList, />图层 01</,
  "the layer panel must show a simple sequential label for the background");
assert.match(layerList, />图层 02</,
  "the layer panel must show a simple sequential label for the first material");
assert.match(layerList, />图层 03</,
  "the layer panel must show a simple sequential label for the selected material");
assert.equal(layerList.includes("素材 02"), false,
  "the layer panel must not expose source material names");
assert.equal(/<i\b/.test(layerList), false,
  "the layer panel must not add type or lock icons beside the simple labels");
assert.equal(layerList.includes("data-layer-action"), false,
  "the layer panel must keep its default view free of per-layer control buttons");

const canvasLayers = controller.renderTemplateCanvasLayers(original, "material-1");
assert.equal((canvasLayers.match(/data-layer-resize-handle=/g) || []).length, 4,
  "only the selected material must expose four direct manipulation resize handles");

const editor = controller.renderTemplateLayerEditor({
  id: "material-2",
  type: "material",
  name: "素材 02",
  prompt: "替换产品颜色",
  referenceFileName: "product.png",
  width: 30
});
assert.match(editor, /data-layer-scale="material-2"/,
  "the selected layer editor must provide a clean sidebar scaling control");
assert.match(editor, /data-layer-prompt="material-2"[^>]*>替换产品颜色</,
  "the selected layer editor must restore its own generation prompt");
assert.match(editor, /data-layer-reference="material-2"/,
  "the selected layer editor must accept a dedicated product reference image");
assert.match(editor, /data-layer-generate="material-2"/,
  "the selected layer editor must expose isolated layer generation");
assert.match(editor, /data-layer-delete="material-2"/,
  "the selected layer editor must provide a direct way to delete the current material");
assert.match(editor, /data-layer-model="material-2"/,
  "the selected model selector must belong to the current layer");

const exportPlan = controller.buildTemplateCanvasExportPlan([
  { id: "background", type: "background", x: 0, y: 0, width: 100, height: 100, visible: true },
  { id: "hidden", type: "material", assetUrl: "/hidden.png", x: 0, y: 0, width: 100, height: 100, visible: false },
  { id: "product", type: "material", assetUrl: "/product.png", x: 10, y: 20, width: 30, height: 40, visible: true }
], 1000);
assert.deepEqual(exportPlan, [
  { id: "background", type: "background", assetUrl: "", x: 0, y: 0, width: 1000, height: 1000 },
  { id: "product", type: "material", assetUrl: "/product.png", x: 100, y: 200, width: 300, height: 400 }
], "canvas export must preserve visible layer order and convert percentages to output pixels");

console.log(JSON.stringify({ ok: true, cases: 9 }, null, 2));
