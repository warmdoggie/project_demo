const fs = require("fs/promises");
const path = require("path");
const { uploadsDir } = require("../config/storagePaths");
const { createHttpError } = require("../utils/errors");

const SUPPORTED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function validationError(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

async function assetImageBlock(asset) {
  const url = String(asset?.url || "").trim();
  if (/^https:\/\//i.test(url)) return { type: "image_url", image_url: { url, detail: "high" } };
  const filename = url.slice("/uploads/".length);
  if (!url.startsWith("/uploads/") || !filename || path.basename(filename) !== filename) {
    throw validationError("Prompt analyzer asset URL is not supported", { assetId: asset?.id });
  }
  const mimeType = String(asset?.mimeType || "").trim().toLowerCase();
  if (!SUPPORTED_IMAGE_TYPES.has(mimeType)) {
    throw validationError("Prompt analyzer asset MIME type is not supported", { assetId: asset?.id, mimeType });
  }
  const bytes = await fs.readFile(path.join(uploadsDir, filename));
  return { type: "image_url", image_url: { url: `data:${mimeType};base64,${bytes.toString("base64")}`, detail: "high" } };
}

module.exports = { SUPPORTED_IMAGE_TYPES, assetImageBlock };
