const crypto = require("crypto");
const path = require("path");
const AdmZip = require("adm-zip");

const EXPECTED_FILES = new Set(["cutout.png", "mask.png", "white.png", "metadata.json"]);
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function invalidResponse(message) {
  const error = new Error(message);
  error.code = "BACKGROUND_REMOVAL_INVALID_RESPONSE";
  error.failureCategory = "upstream";
  return error;
}

function pngDimensions(buffer, name) {
  if (
    !Buffer.isBuffer(buffer)
    || buffer.length < 24
    || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)
    || buffer.toString("ascii", 12, 16) !== "IHDR"
  ) {
    throw invalidResponse(`${name} is not a valid PNG response`);
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (!width || !height) throw invalidResponse(`${name} has invalid dimensions`);
  return { width, height };
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function validateMetadata(metadata, files) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw invalidResponse("metadata.json must contain an object");
  }
  const width = Number(metadata.width);
  const height = Number(metadata.height);
  if (
    metadata.schemaVersion !== 1
    || !Number.isInteger(width)
    || width <= 0
    || !Number.isInteger(height)
    || height <= 0
    || typeof metadata.modelName !== "string"
    || !metadata.modelName.trim()
    || typeof metadata.modelVersion !== "string"
    || !Array.isArray(metadata.riskFlags)
    || metadata.riskFlags.some((flag) => typeof flag !== "string")
    || !metadata.sha256
    || typeof metadata.sha256 !== "object"
  ) {
    throw invalidResponse("metadata.json does not match schema version 1");
  }

  for (const name of ["cutout.png", "mask.png", "white.png"]) {
    const dimensions = pngDimensions(files[name], name);
    if (dimensions.width !== width || dimensions.height !== height) {
      throw invalidResponse(`${name} dimensions do not match metadata`);
    }
    if (metadata.sha256[name] !== sha256(files[name])) {
      throw invalidResponse(`${name} hash does not match metadata`);
    }
  }
  return { ...metadata, width, height };
}

function parseResultBundle(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer)) throw invalidResponse("Background removal response must be a buffer");
  const maxExpandedBytes = Math.max(1, Number(options.maxExpandedBytes) || 30 * 1024 * 1024);
  let entries;
  try {
    entries = new AdmZip(buffer).getEntries();
  } catch (error) {
    throw invalidResponse("Background removal response is not a readable ZIP archive");
  }

  const names = new Set();
  let declaredExpandedBytes = 0;
  for (const entry of entries) {
    const name = entry.entryName;
    if (
      entry.isDirectory
      || !name
      || name !== path.posix.basename(name)
      || name.includes("\\")
      || names.has(name)
      || (Number(entry.header?.flags) & 1) === 1
    ) {
      throw invalidResponse("Background removal ZIP contains an unsafe entry");
    }
    names.add(name);
    declaredExpandedBytes += Number(entry.header?.size) || 0;
    if (declaredExpandedBytes > maxExpandedBytes) {
      throw invalidResponse("Background removal ZIP exceeds the expanded size limit");
    }
  }

  if (names.size !== EXPECTED_FILES.size || [...EXPECTED_FILES].some((name) => !names.has(name))) {
    throw invalidResponse("Background removal ZIP file set is incomplete or unexpected");
  }

  const files = {};
  let actualExpandedBytes = 0;
  for (const entry of entries) {
    let data;
    try {
      data = entry.getData();
    } catch (error) {
      throw invalidResponse("Background removal ZIP entry could not be read");
    }
    actualExpandedBytes += data.length;
    if (actualExpandedBytes > maxExpandedBytes) {
      throw invalidResponse("Background removal ZIP exceeds the expanded size limit");
    }
    files[entry.entryName] = data;
  }

  let metadata;
  try {
    metadata = JSON.parse(files["metadata.json"].toString("utf8"));
  } catch (error) {
    throw invalidResponse("metadata.json is not valid JSON");
  }
  delete files["metadata.json"];

  return {
    files,
    metadata: validateMetadata(metadata, files)
  };
}

module.exports = {
  parseResultBundle,
  pngDimensions
};
