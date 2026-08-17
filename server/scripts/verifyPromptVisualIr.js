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
  geometry: { containerShape: "波浪形瓶身", capShape: "圆柱形瓶盖", proportions: "高挑紧凑" },
  materials: ["透明玻璃"],
  colors: [{ role: "液体", value: "rose pink", confidence: 0.92 }],
  identityAnchors: [{
    type: "package_text", value: "FRAME", assetId: "asset_product",
    evidenceRegion: [0.31, 0.42, 0.66, 0.71], confidence: 0.98
  }],
  uncertainties: []
};
const style = {
  sourceType: "image_reference",
  composition: { layoutFamily: "紧凑非对称主视觉", visualDensity: "low", negativeSpace: "top_left" },
  camera: { viewAngle: "front_three_quarter", lensCharacter: "商业产品镜头" },
  lighting: { key: "左上方大面积柔光", contrast: "medium", shadow: "柔和落地阴影" },
  palette: { dominant: ["暖桃色", "奶油色"], accent: ["玫瑰粉"], relationship: "暖色相邻" },
  materials: ["半透明亚克力"],
  typography: { hierarchy: "单行标题", character: "现代无衬线" },
  graphicMotifs: ["柔和弧形高光"],
  sourceAssetIds: ["asset_style"],
  excludedIdentity: ["参考产品", "参考标志", "参考包装文字"]
};

expect(validateProductVisualIr(product, assets).identityAnchors[0].value === "FRAME", "Valid Product Visual IR passes");
expect(validateStyleIr(style, assets).sourceType === "image_reference", "Valid image Style IR passes");
for (const { field, expected, mutate } of [
  { field: "styleIr.composition.visualDensity", expected: ["low", "medium", "high"], mutate: (value) => ({ ...value, composition: { ...value.composition, visualDensity: "medium-low" } }) },
  { field: "styleIr.composition.negativeSpace", expected: ["top_left", "top_right", "top_center", "bottom_center", "bottom_left", "bottom_right", "side_panel"], mutate: (value) => ({ ...value, composition: { ...value.composition, negativeSpace: "upper_left" } }) },
  { field: "styleIr.camera.viewAngle", expected: ["front", "front_three_quarter", "side", "top_down", "low_angle", "eye_level", "multiple"], mutate: (value) => ({ ...value, camera: { ...value.camera, viewAngle: "slightly_above" } }) },
  { field: "styleIr.lighting.contrast", expected: ["low", "medium", "high"], mutate: (value) => ({ ...value, lighting: { ...value.lighting, contrast: "medium-low" } }) }
]) {
  const error = expectValidationError(() => validateStyleIr(mutate(style), assets), `${field} rejects unmapped controlled values`);
  const issue = error.details?.issues?.find((entry) => entry.field === field);
  expect(error.details?.repairable === true, `${field} enum failure is repairable`);
  expect(issue?.issueType === "enum" && issue.actual && JSON.stringify(issue.expected) === JSON.stringify(expected), `${field} returns a structured enum issue`);
}
for (const { field, actual, mutate } of [
  { field: "styleIr.composition.visualDensity", actual: " medium", mutate: (value) => ({ ...value, composition: { ...value.composition, visualDensity: " medium" } }) },
  { field: "styleIr.composition.negativeSpace", actual: "top_left ", mutate: (value) => ({ ...value, composition: { ...value.composition, negativeSpace: "top_left " } }) },
  { field: "styleIr.camera.viewAngle", actual: "\tfront_three_quarter", mutate: (value) => ({ ...value, camera: { ...value.camera, viewAngle: "\tfront_three_quarter" } }) },
  { field: "styleIr.lighting.contrast", actual: "medium\n", mutate: (value) => ({ ...value, lighting: { ...value.lighting, contrast: "medium\n" } }) }
]) {
  const error = expectValidationError(() => validateStyleIr(mutate(style), assets), `${field} rejects an allowed token wrapped in whitespace`);
  const issue = error.details?.issues?.find((entry) => entry.field === field);
  expect(error.details?.repairable === true, `${field} whitespace enum failure is repairable`);
  expect(issue?.issueType === "enum" && issue.actual === actual, `${field} enum issue preserves the raw whitespace token`);
}
const emptyControlledError = expectValidationError(
  () => validateStyleIr({ ...style, composition: { ...style.composition, visualDensity: "   " } }, assets),
  "Empty controlled token keeps text validation semantics"
);
expect(emptyControlledError.message === "styleIr.composition.visualDensity must be a non-empty string" && emptyControlledError.details?.repairable !== true, "Empty controlled token remains a text error");
const nonStringControlledError = expectValidationError(
  () => validateStyleIr({ ...style, lighting: { ...style.lighting, contrast: null } }, assets),
  "Non-string controlled token keeps text validation semantics"
);
expect(nonStringControlledError.message === "styleIr.lighting.contrast must be a non-empty string" && nonStringControlledError.details?.repairable !== true, "Non-string controlled token remains a text error");
const schemaError = expectValidationError(() => {
  const { geometry, ...missingGeometry } = product;
  validateProductVisualIr({ ...missingGeometry, shape: "round" }, assets);
}, "Product schema differences are rejected");
expect(schemaError.details.issues.some((issue) => issue.issueType === "missing" && issue.field === "productVisualIr.geometry"), "Missing schema fields are structured");
expect(schemaError.details.issues.some((issue) => issue.issueType === "unknown" && issue.field === "productVisualIr.shape"), "Unknown schema fields are structured");
expectValidationError(() => validateProductVisualIr({ ...product, colors: [{ ...product.colors[0], confidence: 1.1 }] }, assets), "Out-of-range confidence is rejected");
expectValidationError(
  () => validateProductVisualIr({ ...product, geometry: { ...product.geometry, containerShape: "round bottle" } }, assets),
  "English product geometry is rejected"
);
expectValidationError(
  () => validateStyleIr({ ...style, lighting: { ...style.lighting, key: "soft upper left" } }, assets),
  "English style prose is rejected"
);
expect(
  validateStyleIr({
    ...style,
    sourceType: "user_text",
    sourceAssetIds: [],
    composition: { ...style.composition, layoutFamily: "clean premium beauty" }
  }, assets).composition.layoutFamily === "clean premium beauty",
  "English manual style direction is preserved"
);
expect(
  validateProductVisualIr({ ...product, colors: [{ role: "主色", value: "Rose Gold", confidence: 0.9 }] }, assets).colors[0].value === "Rose Gold",
  "Observed product color originals may remain unchanged"
);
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
  console.log(JSON.stringify({ ok: true, cases: 27 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
