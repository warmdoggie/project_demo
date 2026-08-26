const { createHttpError } = require("../utils/errors");

const KINDS = new Set(["texture", "model"]);
const MODEL_REGIONS = new Map([
  ["唇釉", "lip close-up"], ["口红", "lip close-up"],
  ["粉底液", "face close-up"], ["粉饼", "face close-up"], ["腮红", "cheek close-up"],
  ["眼影", "eye close-up"], ["睫毛膏", "eye close-up"], ["眼线", "eye close-up"]
]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function invalid(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function normalizeSkuImageFacts(input = {}) {
  return {
    productType: text(input.productType),
    skuName: text(input.skuName),
    colorDescription: text(input.colorDescription),
    colorValue: text(input.colorValue),
    textureType: text(input.textureType),
    notes: text(input.notes),
    confirmed: input.confirmed === true
  };
}

function suggestSkuImageFacts(productVisualIr = {}) {
  const formulaColor = (productVisualIr.colors || []).find((item) => item.role === "formula")
    || (productVisualIr.colors || [])[0];
  return {
    colorDescription: text(formulaColor?.value),
    textureType: text((productVisualIr.materials || [])[0]),
    uncertainties: (productVisualIr.uncertainties || []).map(text).filter(Boolean)
  };
}

function compileSkuImagePrompt({ kind, userPrompt, facts: inputFacts = {}, assetIds = [], safeSimplified = false, repairProductDefects = false }) {
  if (!KINDS.has(kind)) throw invalid("SKU image kind must be texture or model");
  const requestedPrompt = text(userPrompt);
  if (!requestedPrompt && safeSimplified !== true) throw invalid("SKU image prompt is required");
  const facts = normalizeSkuImageFacts(inputFacts);
  const ids = [...new Set(assetIds.map(text).filter(Boolean))];
  if (!ids.length || ids.length > 2) throw invalid("SKU image generation requires one or two product assets");
  const color = [facts.colorDescription, facts.colorValue].filter(Boolean).join(" / ");
  const identity = repairProductDefects === true
    ? "Preserve only identity-defining product features: packaging silhouette, proportions, structural design, logo, visible package text, label placement, and intended base colors."
    : "Preserve the supplied product packaging, geometry, logo, and visible package text exactly.";
  const retouchScope = "Surface dust, fingerprints, cosmetic residue, non-structural hairline scratches, and chipped paint are allowed changes and must be removed or repaired when requested, while matching the surrounding material.";
  const context = [
    facts.productType && `product type: ${facts.productType}`,
    facts.skuName && `SKU: ${facts.skuName}`,
    color && `color: ${color}`,
    facts.textureType && `texture: ${facts.textureType}`,
    facts.notes && `notes: ${facts.notes}`
  ].filter(Boolean).join("; ");
  const task = kind === "texture"
    ? "Create a clean SKU product image with a large visible cosmetic swatch behind or around the product."
    : `Show the supplied product beside a clean ${MODEL_REGIONS.get(facts.productType) || "application close-up"} with the real applied makeup effect.`;
  const background = "Use a simple bright background and no advertising layout.";
  const renderedPromptText = [identity, repairProductDefects === true ? retouchScope : "", requestedPrompt, context && `Optional product context: ${context}.`, task,
    safeSimplified === true ? background : ""]
    .filter(Boolean)
    .join(" ");
  return {
    userPrompt: safeSimplified === true ? renderedPromptText : `${renderedPromptText} ${background}`,
    renderedPromptText,
    negativePrompt: "complex background, long advertising copy, decorative typography, changed package, changed logo, changed product geometry",
    preservedElements: ["product geometry", "packaging", "logo", "package text"],
    assetManifest: ids.map((assetId, order) => ({ assetId, role: order === 0 ? "product_identity" : "product_angle", order }))
  };
}

module.exports = { compileSkuImagePrompt, normalizeSkuImageFacts, suggestSkuImageFacts };
