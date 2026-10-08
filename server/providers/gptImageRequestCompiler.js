const crypto = require("crypto");

function normalizeImageSize(size) {
  const value = String(size || "").trim();
  const aliases = {
    "1:1": "1024x1024",
    "4:5": "1024x1536",
    "3:4": "1024x1536",
    "9:16": "1024x1536",
    "16:9": "1536x1024",
    landscape: "1536x1024",
    portrait: "1024x1536",
    square: "1024x1024"
  };
  if (value === "auto") return "auto";
  if (/^\d{3,4}x\d{3,4}$/.test(value)) return value;
  return aliases[value] || process.env.OPENAI_IMAGE_SIZE || "1024x1024";
}

function normalizeAspectRatio(size) {
  const value = String(size || "").trim();
  const aliases = {
    "1024x1024": "1:1",
    "1024x1536": "2:3",
    "1536x1024": "3:2",
    square: "1:1",
    portrait: "3:4",
    landscape: "16:9"
  };
  const normalized = aliases[value] || value || "1:1";
  const allowed = new Set(["auto", "1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"]);
  return allowed.has(normalized) ? normalized : "1:1";
}

function normalizeImageQuality(quality) {
  const value = String(process.env.OPENAI_IMAGE_QUALITY || quality || "").trim().toLowerCase();
  const aliases = {
    draft: "low",
    low: "low",
    standard: "medium",
    medium: "medium",
    high: "high",
    hd: "high",
    xhigh: "xhigh",
    max: "max",
    auto: "auto"
  };
  return aliases[value] || "auto";
}

function normalizeImageModel(model) {
  const value = String(model || "").trim();
  return value || "gpt-image-1";
}

function promptText(input, context) {
  if (typeof context.promptText === "string") return context.promptText;
  if (typeof input.prompt === "string") return input.prompt;
  return String(input.prompt?.renderedPromptText || input.prompt?.userPrompt || "").trim();
}

async function compileGptImageRequest(input = {}, context = {}) {
  const config = context.config || {};
  const model = normalizeImageModel(context.model || input.modelConfig?.model || config.imageModel);
  const count = Number(context.count ?? input.requestedCount);
  const body = {
    model,
    prompt: promptText(input, context),
    n: count
  };

  if (!config.buildAdditionalBody) {
    if (config.imageSizeParameter === "aspect_ratio") {
      body.aspect_ratio = normalizeAspectRatio(input.modelConfig?.size);
    } else {
      body.size = normalizeImageSize(input.modelConfig?.size);
    }
  }

  if (config.includeQuality !== false) {
    body.quality = normalizeImageQuality(input.modelConfig?.quality);
  }

  const referenceImageUrls = Array.isArray(context.referenceImageUrls) ? context.referenceImageUrls : [];
  if (referenceImageUrls.length) body[config.referenceImagesParameter] = referenceImageUrls;

  if (config.buildAdditionalBody) {
    Object.assign(body, await config.buildAdditionalBody(input, {
      referenceAssets: Array.isArray(context.referenceAssets) ? context.referenceAssets : [],
      referenceImageUrls
    }));
  }

  const outputFormat = String(input.modelConfig?.outputFormat || "").trim().toLowerCase();
  const background = String(input.modelConfig?.background || "").trim().toLowerCase();
  if (new Set(["png", "jpeg", "webp"]).has(outputFormat)) body.output_format = outputFormat;
  if (new Set(["transparent", "opaque", "auto"]).has(background)) {
    body.background = background;
    if (background === "transparent") {
      body.prompt = `${body.prompt}\n\nOutput requirements: isolate the subject on a fully transparent background with clean alpha edges. Do not draw a checkerboard, solid backdrop, scenery, or shadow.`;
    }
  }

  const operationMode = String(input.operationMode || "generation").trim() || "generation";
  return {
    body,
    operationMode,
    snapshot: {
      providerContractVersion: "gpt-image-compatible-v1",
      model,
      operationMode,
      size: body.size,
      aspectRatio: body.aspect_ratio,
      quality: body.quality,
      requestedCount: body.n,
      referenceImageCount: referenceImageUrls.length,
      promptSha256: crypto.createHash("sha256").update(body.prompt).digest("hex")
    }
  };
}

module.exports = {
  compileGptImageRequest,
  normalizeAspectRatio,
  normalizeImageModel,
  normalizeImageQuality,
  normalizeImageSize
};
