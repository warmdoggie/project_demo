const fs = require("node:fs");
const { createHttpError } = require("../utils/errors");
const { cloneJson, contentDigest, deepFreeze } = require("../visualOntology/artifactSchema");

function fail(code, message) {
  throw createHttpError(400, code, message);
}

function normalizeId(value, code, label) {
  if (typeof value !== "string" || !value.trim()) fail(code, `${label} must be a non-empty string`);
  return value.trim();
}

function validatePlainJson(value, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Draft payload must contain plain JSON values");
    return;
  }
  if (typeof value !== "object" || ancestors.has(value)) fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Draft payload must contain plain JSON values");
  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Draft payload must contain plain JSON values");
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some((key) => typeof key !== "string")) fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Draft payload must contain plain JSON values");
  const valueKeys = Array.isArray(value) ? ownKeys.filter((key) => key !== "length") : ownKeys;
  if (Array.isArray(value) && (valueKeys.length !== value.length || valueKeys.some((key, index) => key !== String(index)))) {
    fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Draft payload must contain plain JSON values");
  }
  ancestors.add(value);
  for (const key of valueKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Draft payload must contain plain JSON values");
    validatePlainJson(descriptor.value, ancestors);
  }
  ancestors.delete(value);
}

function migrateLegacyArtifactToDraft({ artifactType, schemaVersion, payload } = {}) {
  artifactType = normalizeId(artifactType, "VISUAL_ARTIFACT_TYPE_INVALID", "Target artifact type");
  schemaVersion = normalizeId(schemaVersion, "VISUAL_ARTIFACT_SCHEMA_INVALID", "Target schema version");
  try {
    validatePlainJson(payload);
  } catch (error) {
    if (error?.code === "VISUAL_ARTIFACT_PAYLOAD_INVALID") throw error;
    fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Draft payload must contain plain JSON values");
  }
  try {
    payload = deepFreeze(cloneJson(payload));
  } catch {
    fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Draft payload must contain plain JSON values");
  }
  return deepFreeze({
    artifactType: "unsigned-draft-v2",
    targetArtifactType: artifactType,
    targetSchemaVersion: schemaVersion,
    approvalState: "draft",
    payload,
    payloadDigest: contentDigest(payload)
  });
}

function parseFlags(args) {
  const names = ["--type", "--schema", "--input", "--out"];
  if (args.length !== names.length * 2) throw new Error("Expected exact flags: --type, --schema, --input, --out");
  const values = {};
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (!names.includes(name) || Object.prototype.hasOwnProperty.call(values, name) || typeof value !== "string" || !value) {
      throw new Error("Expected exact flags: --type, --schema, --input, --out");
    }
    values[name] = value;
  }
  if (names.some((name) => !Object.prototype.hasOwnProperty.call(values, name))) throw new Error("Expected exact flags: --type, --schema, --input, --out");
  return values;
}

function main(args) {
  const flags = parseFlags(args);
  const payload = JSON.parse(fs.readFileSync(flags["--input"], "utf8"));
  const draft = migrateLegacyArtifactToDraft({ artifactType: flags["--type"], schemaVersion: flags["--schema"], payload });
  fs.writeFileSync(flags["--out"], `${JSON.stringify(draft, null, 2)}\n`);
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ code: error.code || "VISUAL_ARTIFACT_SCHEMA_INVALID", message: error.message })}\n`);
    process.exitCode = 1;
  }
}

module.exports = { migrateLegacyArtifactToDraft };
