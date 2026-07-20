const { analyzeProduct, analyzeStyle } = require("../agents/mockPromptVisualAnalyzer");
const { validateProductVisualIr, validateStyleIr } = require("../agents/visualIrValidator");
const { contractInstruction, getPromptContract, unwrapContractEnvelope } = require("../agents/promptResponseContracts");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectValidationError(action, message) {
  try {
    action();
  } catch (error) {
    expect(error?.code === "VALIDATION_ERROR", `${message}: expected VALIDATION_ERROR, received ${error?.code}`);
    return error;
  }
  throw new Error(`${message}: expected rejection`);
}

const assets = [{ id: "asset_product" }, { id: "asset_style" }];
const product = {
  productCount: 1,
  geometry: { containerShape: "wave bottle", capShape: "cylinder", proportions: "tall compact" },
  materials: ["clear glass"],
  colors: [{ role: "liquid", value: "rose pink", confidence: 0.92 }],
  identityAnchors: [{
    type: "package_text", value: "FRAME", assetId: "asset_product",
    evidenceRegion: [0.31, 0.42, 0.66, 0.71], confidence: 0.98
  }],
  uncertainties: []
};
const style = {
  sourceType: "image_reference",
  composition: { layoutFamily: "compact asymmetric hero", visualDensity: "low", negativeSpace: "top_left" },
  camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
  lighting: { key: "large soft source upper left", contrast: "medium-low", shadow: "soft grounded" },
  palette: { dominant: ["warm peach", "cream"], accent: ["rose pink"], relationship: "analogous warm" },
  materials: ["translucent acrylic"],
  typography: { hierarchy: "single headline", character: "modern sans serif" },
  graphicMotifs: ["soft curved highlight"],
  sourceAssetIds: ["asset_style"],
  excludedIdentity: ["reference product", "reference logo", "reference package text"]
};

expect(validateProductVisualIr(product, assets).identityAnchors[0].value === "FRAME", "Valid Product Visual IR passes");
expect(validateStyleIr(style, assets).sourceType === "image_reference", "Valid image Style IR passes");
const schemaError = expectValidationError(() => {
  const { geometry, ...missingGeometry } = product;
  validateProductVisualIr({ ...missingGeometry, shape: "round" }, assets);
}, "Product schema differences are rejected");
expect(schemaError.details.issues.some((issue) => issue.issueType === "missing" && issue.field === "productVisualIr.geometry"), "Missing schema fields are structured");
expect(schemaError.details.issues.some((issue) => issue.issueType === "unknown" && issue.field === "productVisualIr.shape"), "Unknown schema fields are structured");
expectValidationError(() => validateProductVisualIr({ ...product, colors: [{ ...product.colors[0], confidence: 1.1 }] }, assets), "Out-of-range confidence is rejected");
expectValidationError(() => validateProductVisualIr({ ...product, identityAnchors: [{ ...product.identityAnchors[0], assetId: "asset_unknown" }] }, assets), "Unknown evidence asset is rejected");
const { excludedIdentity, ...missingExcludedIdentity } = style;
expectValidationError(() => validateStyleIr(missingExcludedIdentity, assets), "Missing excluded identity list is rejected");
expectValidationError(() => validateStyleIr({ ...style, identityAnchors: [] }, assets), "Style identity anchors are rejected");
expectValidationError(() => validateStyleIr({ ...style, sourceType: "user_text", sourceAssetIds: ["asset_style"] }, assets), "Text style cannot claim image evidence");
expect(validateStyleIr({ ...style, sourceType: "user_text", sourceAssetIds: [] }, assets).sourceAssetIds.length === 0, "Text Style IR passes without image evidence");
expect(getPromptContract("product_visual_ir").version === "product_visual_ir.v1", "Product contract is versioned");
expect(contractInstruction("product_visual_ir").includes("identityAnchors"), "Contract instruction names exact fields");
expect(unwrapContractEnvelope("product_visual_ir", { productVisualIr: product }).productCount === 1, "Known Product IR envelope is normalized");
expect(unwrapContractEnvelope("product_visual_ir", { result: product }).result === product, "Unknown envelopes remain visible to validation");

async function main() {
  const productResult = await analyzeProduct({ assets: [{ id: "asset_product" }] });
  const styleResult = await analyzeStyle({ assets: [{ id: "asset_style" }] });
  expect(validateProductVisualIr(productResult.data, assets).productCount === 1, "Mock Product Visual IR validates");
  expect(validateStyleIr(styleResult.data, assets).sourceAssetIds[0] === "asset_style", "Mock Style IR validates");
  console.log(JSON.stringify({ ok: true, cases: 17 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
