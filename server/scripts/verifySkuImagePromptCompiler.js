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

const texture = compileSkuImagePrompt({ kind: "texture", facts, assetIds: ["asset_primary"] });
assert.match(texture.userPrompt, /large visible cosmetic swatch/i);
assert.match(texture.userPrompt, /#D7193F/);
assert.match(texture.userPrompt, /preserve.*packaging.*logo.*text/i);
assert.deepEqual(texture.assetManifest, [{ assetId: "asset_primary", role: "product_identity", order: 0 }]);

const model = compileSkuImagePrompt({ kind: "model", facts, assetIds: ["asset_primary"] });
assert.match(model.userPrompt, /lip close-up/i);
assert.match(model.negativePrompt, /complex background/i);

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
  facts: { ...facts, confirmed: false },
  assetIds: ["asset_primary"]
}), /confirm color and texture facts/i);
assert.throws(() => compileSkuImagePrompt({ kind: "scene", facts, assetIds: ["asset_primary"] }), /kind/i);

console.log(JSON.stringify({ ok: true, cases: 12 }, null, 2));
