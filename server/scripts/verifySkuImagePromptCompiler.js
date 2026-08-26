const assert = require("node:assert/strict");
const {
  compileSkuImagePrompt,
  normalizeSkuImageFacts,
  suggestSkuImageFacts
} = require("../services/skuImagePromptCompiler");

const facts = normalizeSkuImageFacts({
  productType: "唇釉",
  skuName: "04 Watermelon",
  colorDescription: "明亮西瓜红，略带冷调",
  colorValue: "#D7193F",
  textureType: "水润镜面",
  notes: "半透明，高光明显",
  confirmed: true
});
assert.equal(facts.skuName, "04 Watermelon");
assert.equal(facts.confirmed, true);

const texture = compileSkuImagePrompt({
  kind: "texture",
  userPrompt: "Create a translucent watermelon-red swatch behind the product.",
  facts,
  assetIds: ["asset_primary"]
});
assert.match(texture.userPrompt, /translucent watermelon-red swatch/i);
assert.match(texture.userPrompt, /#D7193F/);
assert.match(texture.userPrompt, /preserve.*packaging.*logo.*text/i);
assert.match(texture.userPrompt, /packaging, geometry, logo, and visible package text exactly/i,
  "Default SKU generation must retain the original strong identity constraint");
assert.doesNotMatch(texture.userPrompt, /surface dust.*allowed changes/i,
  "Default SKU generation must not enable defect repair implicitly");
assert.deepEqual(texture.assetManifest, [{ assetId: "asset_primary", role: "product_identity", order: 0 }]);

const defectRepair = compileSkuImagePrompt({
  kind: "texture",
  userPrompt: "Remove dust and fingerprints before adding the swatch.",
  repairProductDefects: true,
  facts,
  assetIds: ["asset_primary"]
});
assert.match(defectRepair.userPrompt, /surface dust.*fingerprints.*cosmetic residue.*non-structural.*scratches.*chipped paint.*allowed changes.*must be removed or repaired/i,
  "The optional defect-repair module must classify removable surface defects as allowed changes");
assert.match(defectRepair.userPrompt, /silhouette.*proportions.*structural design.*logo.*package text.*label placement.*base colors/i,
  "The optional module must preserve identity-defining product features");
assert.doesNotMatch(defectRepair.userPrompt, /packaging, geometry, logo, and visible package text exactly/i,
  "The optional module must replace the broad pixel lock with scoped identity preservation");

const model = compileSkuImagePrompt({
  kind: "model",
  userPrompt: "Show the supplied lipstick with a natural watermelon-red application.",
  facts,
  assetIds: ["asset_primary"]
});
assert.match(model.userPrompt, /lip close-up/i);
assert.match(model.negativePrompt, /complex background/i);

const safeSimplified = compileSkuImagePrompt({
  kind: "texture",
  userPrompt: "omit this free text",
  safeSimplified: true,
  facts: {
    productType: "lip gloss",
    skuName: "omit this SKU name",
    colorDescription: "warm red",
    colorValue: "#D7193F",
    textureType: "glossy liquid",
    notes: "omit these notes"
  },
  assetIds: ["asset_primary"]
});
assert.match(safeSimplified.userPrompt, /omit this free text/i);
assert.match(safeSimplified.userPrompt, /omit this SKU name/i);
assert.match(safeSimplified.userPrompt, /omit these notes/i);
assert.match(safeSimplified.userPrompt, /lip gloss|warm red|#D7193F|glossy liquid/i);
assert.match(safeSimplified.userPrompt, /Preserve the supplied product packaging/i);
assert.match(safeSimplified.userPrompt, /simple bright background/i);
assert.doesNotThrow(() => compileSkuImagePrompt({
  kind: "texture", userPrompt: "", safeSimplified: true, facts: {}, assetIds: ["asset_primary"]
}));

assert.deepEqual(suggestSkuImageFacts({
  colors: [{ role: "formula", value: "watermelon red", confidence: 0.82 }],
  materials: ["glossy liquid"],
  uncertainties: ["transparent package may shift color"]
}), {
  colorDescription: "watermelon red",
  textureType: "glossy liquid",
  uncertainties: ["transparent package may shift color"]
});

assert.throws(() => compileSkuImagePrompt({
  kind: "texture",
  userPrompt: "   ",
  assetIds: ["asset_primary"]
}), /prompt is required/i);
assert.throws(() => compileSkuImagePrompt({ kind: "scene", userPrompt: "Create a SKU image.", assetIds: ["asset_primary"] }), /kind/i);

console.log(JSON.stringify({ ok: true, cases: 17 }, null, 2));
