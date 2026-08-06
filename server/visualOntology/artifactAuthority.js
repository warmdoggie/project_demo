const crypto = require("node:crypto");
const { createHttpError } = require("../utils/errors");
const { SHA256_PATTERN, contentDigest, freezeClone, stableValue } = require("./artifactSchema");

const VISUAL_PILOT_ARTIFACT_VERSION = "visual-pilot-artifact-v2";
const SIGNATURE_DOMAIN = "TEMU_VISUAL_PILOT_ARTIFACT";
const ENVELOPE_KEYS = [
  "artifactType",
  "artifactVersion",
  "payloadSchemaVersion",
  "keyId",
  "payload",
  "payloadDigest",
  "parentDigests",
  "reviewerId",
  "signedAt",
  "signature"
];

function fail(code, message) {
  throw createHttpError(400, code, message);
}

function normalizeId(value, code, label) {
  if (typeof value !== "string" || !value.trim()) fail(code, `${label} must be a non-empty string`);
  return value.trim();
}

function validTimestamp(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function validateTimestamp(value) {
  if (!validTimestamp(value)) fail("VISUAL_ARTIFACT_SCHEMA_INVALID", "Signed timestamp must be canonical ISO-8601");
  return value;
}

function validatePlainJson(value, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Artifact payload must contain plain JSON values");
    return;
  }
  if (typeof value !== "object" || ancestors.has(value)) fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Artifact payload must contain plain JSON values");

  const prototype = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Artifact payload must contain plain JSON values");
  }
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some((key) => typeof key !== "string")) fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Artifact payload must contain plain JSON values");
  const valueKeys = Array.isArray(value) ? ownKeys.filter((key) => key !== "length") : ownKeys;
  if (Array.isArray(value) && (valueKeys.length !== value.length || valueKeys.some((key, index) => key !== String(index)))) {
    fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Artifact payload must contain plain JSON values");
  }

  ancestors.add(value);
  for (const key of valueKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Artifact payload must contain plain JSON values");
    validatePlainJson(descriptor.value, ancestors);
  }
  ancestors.delete(value);
}

function validatePayload(payload) {
  try {
    validatePlainJson(payload);
    JSON.stringify(stableValue(payload));
  } catch (error) {
    if (error?.code === "VISUAL_ARTIFACT_PAYLOAD_INVALID") throw error;
    fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Artifact payload must contain plain JSON values");
  }
  return payload;
}

function snapshotPayload(payload) {
  validatePayload(payload);
  try {
    return freezeClone(payload);
  } catch {
    fail("VISUAL_ARTIFACT_PAYLOAD_INVALID", "Artifact payload must contain plain JSON values");
  }
}

function validateParents(parentDigests) {
  try {
    parentDigests = freezeClone(parentDigests);
  } catch {
    fail("VISUAL_ARTIFACT_PARENT_INVALID", "Parent digests must be ordered, unique lowercase SHA-256 values");
  }
  if (!Array.isArray(parentDigests) || parentDigests.some((digest) => typeof digest !== "string" || !SHA256_PATTERN.test(digest)) || new Set(parentDigests).size !== parentDigests.length) {
    fail("VISUAL_ARTIFACT_PARENT_INVALID", "Parent digests must be ordered, unique lowercase SHA-256 values");
  }
  return parentDigests;
}

function canonicalBytes(value) {
  return Buffer.from(JSON.stringify(stableValue(value)), "utf8");
}

function signedFields(artifact) {
  return {
    domain: SIGNATURE_DOMAIN,
    artifactType: artifact.artifactType,
    artifactVersion: artifact.artifactVersion,
    payloadSchemaVersion: artifact.payloadSchemaVersion,
    keyId: artifact.keyId,
    payloadDigest: artifact.payloadDigest,
    parentDigests: artifact.parentDigests,
    reviewerId: artifact.reviewerId,
    signedAt: artifact.signedAt
  };
}

function hmac(secret, artifact) {
  return crypto.createHmac("sha256", secret).update(canonicalBytes(signedFields(artifact))).digest("hex");
}

function validateEnvelopeShape(artifact) {
  const keys = artifact && typeof artifact === "object" && !Array.isArray(artifact) ? Reflect.ownKeys(artifact) : [];
  if (keys.length !== ENVELOPE_KEYS.length
    || keys.some((key) => typeof key !== "string" || !ENVELOPE_KEYS.includes(key))
    || ENVELOPE_KEYS.some((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(artifact, key);
      return !descriptor || !descriptor.enumerable || !("value" in descriptor);
    })) {
    fail("VISUAL_ARTIFACT_SCHEMA_INVALID", "Signed artifact envelope keys are invalid");
  }
}

function snapshotEnvelope(artifact) {
  try {
    validateEnvelopeShape(artifact);
    return Object.fromEntries(ENVELOPE_KEYS.map((key) => [key, Reflect.get(artifact, key)]));
  } catch (error) {
    if (error?.code === "VISUAL_ARTIFACT_SCHEMA_INVALID") throw error;
    fail("VISUAL_ARTIFACT_SCHEMA_INVALID", "Signed artifact envelope keys are invalid");
  }
}

function sameList(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function createHmacArtifactAuthority({ keyId, secret } = {}) {
  if (typeof secret !== "string" || !secret) fail("VISUAL_ARTIFACT_KEY_REQUIRED", "Artifact approval secret is required");
  keyId = normalizeId(keyId, "VISUAL_ARTIFACT_KEY_ID_INVALID", "Artifact key ID");

  function sign({ artifactType, payloadSchemaVersion, payload, parentDigests, reviewerId, signedAt } = {}) {
    artifactType = normalizeId(artifactType, "VISUAL_ARTIFACT_TYPE_INVALID", "Artifact type");
    payloadSchemaVersion = normalizeId(payloadSchemaVersion, "VISUAL_ARTIFACT_SCHEMA_INVALID", "Payload schema version");
    reviewerId = normalizeId(reviewerId, "VISUAL_ARTIFACT_SCHEMA_INVALID", "Reviewer ID");
    validateTimestamp(signedAt);
    payload = snapshotPayload(payload);
    parentDigests = validateParents(parentDigests);

    const artifact = {
      artifactType,
      artifactVersion: VISUAL_PILOT_ARTIFACT_VERSION,
      payloadSchemaVersion,
      keyId,
      payload,
      payloadDigest: contentDigest(payload),
      parentDigests,
      reviewerId,
      signedAt,
      signature: ""
    };
    artifact.signature = hmac(secret, artifact);
    return freezeClone(artifact);
  }

  function verify(artifact, { artifactType, payloadSchemaVersion, parentDigests } = {}) {
    artifact = snapshotEnvelope(artifact);
    artifactType = normalizeId(artifactType, "VISUAL_ARTIFACT_TYPE_INVALID", "Expected artifact type");
    payloadSchemaVersion = normalizeId(payloadSchemaVersion, "VISUAL_ARTIFACT_SCHEMA_INVALID", "Expected payload schema version");

    if (typeof artifact.artifactType !== "string" || !artifact.artifactType.trim() || artifact.artifactType !== artifactType) {
      fail("VISUAL_ARTIFACT_TYPE_INVALID", "Artifact type does not match the expected type");
    }
    if (artifact.artifactVersion !== VISUAL_PILOT_ARTIFACT_VERSION
      || typeof artifact.payloadSchemaVersion !== "string" || !artifact.payloadSchemaVersion.trim()
      || artifact.payloadSchemaVersion !== payloadSchemaVersion) {
      fail("VISUAL_ARTIFACT_SCHEMA_INVALID", "Artifact schema does not match the expected schema");
    }
    if (typeof artifact.keyId !== "string" || !artifact.keyId.trim()) fail("VISUAL_ARTIFACT_KEY_ID_INVALID", "Artifact key ID is invalid");
    if (artifact.keyId !== keyId) fail("VISUAL_ARTIFACT_SIGNATURE_INVALID", "Artifact signature is invalid");
    normalizeId(artifact.reviewerId, "VISUAL_ARTIFACT_SCHEMA_INVALID", "Reviewer ID");
    validateTimestamp(artifact.signedAt);
    const payload = snapshotPayload(artifact.payload);
    const actualParents = validateParents(artifact.parentDigests);
    artifact.payload = payload;
    artifact.parentDigests = actualParents;
    if (parentDigests !== undefined && !sameList(actualParents, validateParents(parentDigests))) {
      fail("VISUAL_ARTIFACT_PARENT_INVALID", "Artifact parents do not match the expected order");
    }
    if (typeof artifact.payloadDigest !== "string" || !SHA256_PATTERN.test(artifact.payloadDigest)
      || typeof artifact.signature !== "string" || !SHA256_PATTERN.test(artifact.signature)) {
      fail("VISUAL_ARTIFACT_SIGNATURE_INVALID", "Artifact signature is invalid");
    }
    if (contentDigest(payload) !== artifact.payloadDigest) fail("VISUAL_ARTIFACT_SIGNATURE_INVALID", "Artifact signature is invalid");

    const expectedSignature = hmac(secret, artifact);
    const actualBuffer = Buffer.from(artifact.signature, "hex");
    const expectedBuffer = Buffer.from(expectedSignature, "hex");
    if (actualBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(actualBuffer, expectedBuffer)) {
      fail("VISUAL_ARTIFACT_SIGNATURE_INVALID", "Artifact signature is invalid");
    }
    return payload;
  }

  return Object.freeze({ sign, verify });
}

function createArtifactAuthorityFromEnv(env = {}) {
  return createHmacArtifactAuthority({
    keyId: env.VISUAL_PILOT_APPROVAL_KEY_ID,
    secret: env.VISUAL_PILOT_APPROVAL_SECRET
  });
}

module.exports = {
  VISUAL_PILOT_ARTIFACT_VERSION,
  createArtifactAuthorityFromEnv,
  createHmacArtifactAuthority
};
