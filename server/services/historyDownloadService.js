const fs = require("fs/promises");
const path = require("path");
const { uploadsDir } = require("../config/storagePaths");
const { createHttpError } = require("../utils/errors");
const historyService = require("./historyService");
const imageContentService = require("./imageContentService");
const { renderMockGeneratedImage } = require("./mockGeneratedImage");

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const MIME_EXTENSIONS = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/webp", ".webp"],
  ["image/gif", ".gif"],
  ["image/svg+xml", ".svg"]
]);

function configuredHosts() {
  return new Set(String(process.env.HISTORY_DOWNLOAD_ALLOWED_HOSTS || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean));
}

function safeName(value) {
  return String(value || "generated-image")
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100) || "generated-image";
}

function attachmentName(item) {
  const mimeType = String(item.mimeType || "").toLowerCase();
  const urlPath = String(item.url || "").split("?")[0];
  const extension = MIME_EXTENSIONS.get(mimeType) || path.extname(urlPath) || ".png";
  return `${safeName(item.title)}-${safeName(item.workflowType || "image")}-V${Number(item.versionNumber) || 1}-${Number(item.candidateIndex) || 1}${extension}`;
}

function localAssetPath(url) {
  const rawPath = String(url || "").split("?")[0];
  if (!rawPath.startsWith("/uploads/")) {
    throw createHttpError(400, "INVALID_ASSET_PATH", "Saved history image path is invalid");
  }

  let relativePath;
  try {
    relativePath = decodeURIComponent(rawPath.slice("/uploads/".length));
  } catch {
    throw createHttpError(400, "INVALID_ASSET_PATH", "Saved history image path is invalid");
  }

  const resolved = path.resolve(uploadsDir, relativePath);
  const relative = path.relative(uploadsDir, resolved);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw createHttpError(400, "INVALID_ASSET_PATH", "Saved history image path is invalid");
  }
  return resolved;
}

async function readExternal(item, options) {
  let url;
  try {
    url = new URL(item.url);
  } catch {
    throw createHttpError(422, "EXTERNAL_ASSET_NOT_ALLOWED", "External history image URL is invalid");
  }

  const allowedExternalHosts = options.allowedExternalHosts || configuredHosts();
  if (url.protocol !== "https:" || !allowedExternalHosts.has(url.hostname.toLowerCase())) {
    throw createHttpError(422, "EXTERNAL_ASSET_NOT_ALLOWED", "External history image host is not allowed");
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(options.timeoutMs) || 15000);
  try {
    const response = await (options.fetchImpl || fetch)(url, {
      redirect: "error",
      signal: controller.signal
    });
    if (!response.ok) {
      throw createHttpError(502, "UPSTREAM_DOWNLOAD_FAILED", "External history image could not be downloaded");
    }
    const declaredSize = Number(response.headers.get("content-length") || 0);
    if (declaredSize > MAX_DOWNLOAD_BYTES) {
      throw createHttpError(413, "DOWNLOAD_TOO_LARGE", "History image exceeds the download size limit");
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > MAX_DOWNLOAD_BYTES) {
      throw createHttpError(413, "DOWNLOAD_TOO_LARGE", "History image exceeds the download size limit");
    }
    return bytes;
  } catch (error) {
    if (error.status) throw error;
    throw createHttpError(502, "UPSTREAM_DOWNLOAD_FAILED", "External history image could not be downloaded");
  } finally {
    clearTimeout(timeout);
  }
}

async function getDownload(versionId, options = {}) {
  const item = await historyService.getSavedHistoryItem(versionId, options.actor);
  const mockMatch = String(item.url || "").match(/^\/mock\/generated-(\d+)\.(?:svg|png)(?:\?|$)/);
  const isRemoteUrl = /^https:\/\//i.test(String(item.url || "")) || item.storageType === "external";
  const storedImage = item.objectKey
    ? await imageContentService.readImageAsset(item, { maxBytes: MAX_DOWNLOAD_BYTES })
    : null;
  const bytes = storedImage
    ? storedImage.body
    : mockMatch
      ? Buffer.from(renderMockGeneratedImage(mockMatch[1]))
      : isRemoteUrl
        ? await readExternal(item, options)
        : await fs.readFile(localAssetPath(item.url)).catch((error) => {
      if (error.status) throw error;
      if (error.code === "ENOENT") {
        throw createHttpError(404, "NOT_FOUND", "Saved history image was not found");
      }
      throw createHttpError(500, "DOWNLOAD_READ_FAILED", "Saved history image could not be read");
      });

  await historyService.recordDownload(versionId, options.actor);

  return {
    bytes,
    fileName: attachmentName(item),
    mimeType: storedImage?.mimeType || item.mimeType || "application/octet-stream"
  };
}

module.exports = {
  getDownload
};
