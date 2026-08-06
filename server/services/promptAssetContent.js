const { SUPPORTED_IMAGE_TYPES, assetToDataUrl } = require("./imageContentService");

async function assetImageBlock(asset) {
  return { type: "image_url", image_url: { url: await assetToDataUrl(asset), detail: "high" } };
}

module.exports = { SUPPORTED_IMAGE_TYPES, assetImageBlock };
