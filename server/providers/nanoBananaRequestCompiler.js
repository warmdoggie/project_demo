const crypto = require("crypto");
const { readImageAsset: defaultReadImageAsset } = require("../services/imageContentService");
const { assertCanonicalNegativeTexts } = require("../services/identityCreativeForbidPolicy");

const NANO_BANANA_MODELS = new Set([
  "gemini-3-pro-image-preview",
  "gemini-3-pro-image-preview-official",
  "nano-banana-pro-ext",
  "nano-banana-pro"
]);
const NANO_BODY_KEYS = Object.freeze(["model", "prompt", "size", "n", "resolution", "image_urls"]);
const REFERENCE_ROLES = new Set(["canonical_product_identity", "product_identity_detail", "style_reference"]);
const ROLE_PRIORITY = Object.freeze({
  canonical_product_identity: 0,
  product_identity_detail: 1,
  style_reference: 2
});
const ALLOWED_SIZES = new Set(["auto", "1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"]);
const SIZE_ALIASES = Object.freeze({
  "1024x1024": "1:1",
  "1024x1536": "2:3",
  "1536x1024": "3:2",
  square: "1:1",
  portrait: "3:4",
  landscape: "16:9"
});

function contractError(message, details) {
  const error = new Error(message);
  error.status = 400;
  error.code = "PROVIDER_CONTRACT_INVALID";
  error.failureCategory = "validation";
  error.details = details;
  return error;
}

function requiredText(value, field) {
  const normalized = String(value || "").trim();
  if (!normalized) throw contractError(`${field} is required`, { field });
  return normalized;
}

function requireNanoModel(value) {
  const model = requiredText(value, "modelConfig.model");
  if (!NANO_BANANA_MODELS.has(model.toLowerCase())) {
    throw contractError("identity_creative_v1 requires a verified Nano Banana Pro model", { field: "modelConfig.model", model });
  }
  return model;
}

function requireNanoSize(value) {
  const raw = requiredText(value, "modelConfig.size");
  const normalized = SIZE_ALIASES[raw.toLowerCase()] || raw.toLowerCase();
  if (!ALLOWED_SIZES.has(normalized)) {
    throw contractError("Nano Banana size is not supported by the deployed APIMart contract", { field: "modelConfig.size", value: raw });
  }
  return normalized;
}

function requireNanoResolution(value) {
  const resolution = String(value || "").trim().toUpperCase();
  if (resolution !== "2K") {
    throw contractError("identity_creative_v1 requires explicit Nano Banana resolution 2K", { field: "modelConfig.resolution", value: resolution || null });
  }
  return resolution;
}

function nanoNegativeInstructionTexts(value) {
  return Array.isArray(value)
    ? value.map((item) => String(item?.text || item || "").trim()).filter(Boolean)
    : [];
}

function requestPrompt(input) {
  if (typeof input.prompt === "string") return requiredText(input.prompt, "prompt");
  const prompt = requiredText(input.prompt?.renderedPromptText || input.prompt?.userPrompt, "prompt");
  const negative = nanoNegativeInstructionTexts(input.prompt?.negativeInstructions);
  if (input.pipelineVersion === "identity_creative_v1") {
    try {
      assertCanonicalNegativeTexts(negative);
    } catch (error) {
      throw contractError("Identity negative instructions are not canonical", { reason: error.message });
    }
  }
  return negative.length ? `${prompt}\n\n[Must avoid]\n${negative.join("\n")}` : prompt;
}

function requestManifest(input) {
  const manifest = input.assetManifest ?? input.prompt?.assetManifest ?? [];
  if (!Array.isArray(manifest)) throw contractError("Nano Banana assetManifest must be an array", { field: "assetManifest" });
  return manifest;
}

function validateAndSortReferences(input) {
  const manifest = requestManifest(input);
  const assets = Array.isArray(input.assets) ? input.assets : [];
  if (!manifest.length) {
    if (assets.length) throw contractError("Every Nano Banana reference requires an explicit semantic role", { field: "assetManifest" });
    return [];
  }
  if (manifest.length > 14) throw contractError("Nano Banana accepts at most 14 reference images", { field: "assetManifest" });
  const assetsById = new Map(assets.map((asset) => [String(asset?.id || asset?.assetId || "").trim(), asset]));
  if (assetsById.size !== assets.length) throw contractError("Nano Banana assets require unique asset IDs", { field: "assets" });
  const seen = new Set();
  const references = manifest.map((entry, index) => {
    const assetId = requiredText(entry?.assetId, `assetManifest.${index}.assetId`);
    const role = requiredText(entry?.role, `assetManifest.${index}.role`);
    if (!REFERENCE_ROLES.has(role)) throw contractError("Nano Banana reference role is not supported", { field: `assetManifest.${index}.role`, role });
    if (seen.has(assetId)) throw contractError("Nano Banana assetManifest contains a duplicate asset", { field: `assetManifest.${index}.assetId`, assetId });
    seen.add(assetId);
    const asset = assetsById.get(assetId);
    if (!asset) throw contractError("Nano Banana assetManifest references an unavailable asset", { field: `assetManifest.${index}.assetId`, assetId });
    if (!Number.isInteger(entry.order) || entry.order < 0) {
      throw contractError("Nano Banana reference order must be an explicit non-negative integer", { field: `assetManifest.${index}.order` });
    }
    return { assetId, role, order: entry.order, asset };
  });
  if (references.length !== assets.length) {
    throw contractError("Every Nano Banana asset requires an explicit manifest role", { field: "assetManifest" });
  }
  const canonicalCount = references.filter((reference) => reference.role === "canonical_product_identity").length;
  if (canonicalCount !== 1) {
    throw contractError("Guided edit requires exactly one canonical product identity image", { field: "assetManifest", canonicalCount });
  }
  return references.sort((left, right) => (
    ROLE_PRIORITY[left.role] - ROLE_PRIORITY[right.role]
    || left.order - right.order
    || left.assetId.localeCompare(right.assetId)
  ));
}

function positiveDimension(asset, key) {
  const value = Number(asset?.[key] ?? asset?.metadata?.[key]);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw contractError(`Nano Banana reference ${key} is required`, { field: `assets.${key}`, assetId: asset?.id || asset?.assetId });
  }
  return value;
}

async function resolveReference(reference, readImageAsset) {
  const image = await readImageAsset(reference.asset);
  if (!Buffer.isBuffer(image?.body) || !String(image?.mimeType || "").startsWith("image/")) {
    throw contractError("Nano Banana reference image content is invalid", { assetId: reference.assetId });
  }
  const sha256 = crypto.createHash("sha256").update(image.body).digest("hex");
  const declaredSha256 = String(reference.asset?.sha256 || reference.asset?.metadata?.sha256 || "").trim().toLowerCase();
  if (declaredSha256 && (!/^[a-f0-9]{64}$/.test(declaredSha256) || declaredSha256 !== sha256)) {
    throw contractError("Nano Banana reference digest does not match stored content", { assetId: reference.assetId });
  }
  return {
    role: reference.role,
    assetId: reference.assetId,
    dataUrl: `data:${image.mimeType};base64,${image.body.toString("base64")}`,
    mimeType: image.mimeType,
    width: positiveDimension(reference.asset, "width"),
    height: positiveDimension(reference.asset, "height"),
    sha256
  };
}

async function compileNanoBananaRequest(input = {}, context = {}) {
  const model = requireNanoModel(input.modelConfig?.model || context.model);
  const prompt = requestPrompt(input);
  const size = requireNanoSize(input.modelConfig?.size);
  const resolution = requireNanoResolution(input.modelConfig?.resolution);
  if (Number(input.requestedCount ?? 1) !== 1) {
    throw contractError("Nano Banana Pro requires exactly one requested output", { field: "requestedCount" });
  }
  const references = validateAndSortReferences(input);
  const operationMode = references.length ? "guided_edit" : "generation";
  const readImageAsset = context.readImageAsset || defaultReadImageAsset;
  const resolvedReferences = [];
  for (const reference of references) resolvedReferences.push(await resolveReference(reference, readImageAsset));

  const body = { model, prompt, size, n: 1, resolution };
  if (resolvedReferences.length) body.image_urls = resolvedReferences.map((reference) => reference.dataUrl);
  if (Object.keys(body).some((key) => !NANO_BODY_KEYS.includes(key))) {
    throw contractError("Nano Banana request contains an unsupported field");
  }
  return {
    body,
    operationMode,
    qualityControls: {
      referenceImages: resolvedReferences.map((reference, order) => ({
        assetId: reference.assetId,
        role: reference.role,
        order,
        sha256: reference.sha256
      }))
    },
    snapshot: {
      providerContractVersion: "nano-banana-generation-v1",
      provider: "apimart",
      model,
      operationMode,
      size,
      resolution,
      requestedCount: 1,
      promptSha256: crypto.createHash("sha256").update(prompt).digest("hex"),
      referenceImages: resolvedReferences.map((reference, order) => ({
        role: reference.role,
        order,
        mimeType: reference.mimeType,
        width: reference.width,
        height: reference.height,
        sha256: reference.sha256
      }))
    }
  };
}

module.exports = {
  NANO_BANANA_MODELS,
  NANO_BODY_KEYS,
  compileNanoBananaRequest,
  nanoNegativeInstructionTexts,
  requestPrompt,
  requireNanoResolution,
  requireNanoSize
};
