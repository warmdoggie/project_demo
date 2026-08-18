const { updateDatabase } = require("../repositories/storageRepository");
const { appendAuditLog } = require("./auditService");

const SNAPSHOT_KEYS = new Set([
  "providerContractVersion", "provider", "model", "operationMode", "size", "resolution",
  "requestedCount", "promptSha256", "referenceImages"
]);
const REFERENCE_KEYS = new Set(["role", "order", "mimeType", "width", "height", "sha256"]);
const SHA256 = /^[a-f0-9]{64}$/;
const FORBIDDEN_VALUE = /(?:https?:\/\/|data:image|base64|bearer\s|(?:^|[^a-z])token(?:[^a-z]|$)|[a-z]:[\\/]|\\\\)/i;

function invalid(message, details) {
  const error = new Error(message);
  error.status = 400;
  error.code = "PROVIDER_REQUEST_SNAPSHOT_INVALID";
  error.failureCategory = "validation";
  error.details = details;
  return error;
}

function exactKeys(value, allowed, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(`${field} must be an object`, { field });
  const unsupported = Object.keys(value).filter((key) => !allowed.has(key));
  if (unsupported.length) throw invalid(`${field} contains restricted fields`, { field, unsupported });
}

function safeText(value, field) {
  const text = String(value || "").trim();
  if (!text || text.length > 200 || FORBIDDEN_VALUE.test(text)) throw invalid(`${field} is unsafe`, { field });
  return text;
}

function positiveInteger(value, field) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw invalid(`${field} must be a positive integer`, { field });
  return number;
}

function sanitizeProviderRequestSnapshot(value) {
  exactKeys(value, SNAPSHOT_KEYS, "snapshot");
  const referenceImages = Array.isArray(value.referenceImages) ? value.referenceImages : null;
  if (!referenceImages || referenceImages.length > 14) throw invalid("snapshot.referenceImages is invalid", { field: "snapshot.referenceImages" });
  const sanitizedReferences = referenceImages.map((reference, index) => {
    exactKeys(reference, REFERENCE_KEYS, `snapshot.referenceImages.${index}`);
    if (!Number.isInteger(reference.order) || reference.order !== index) {
      throw invalid("snapshot reference order must be contiguous", { field: `snapshot.referenceImages.${index}.order` });
    }
    const sha256 = String(reference.sha256 || "").trim().toLowerCase();
    if (!SHA256.test(sha256)) throw invalid("snapshot reference sha256 is invalid", { field: `snapshot.referenceImages.${index}.sha256` });
    return {
      role: safeText(reference.role, `snapshot.referenceImages.${index}.role`),
      order: reference.order,
      mimeType: safeText(reference.mimeType, `snapshot.referenceImages.${index}.mimeType`),
      width: positiveInteger(reference.width, `snapshot.referenceImages.${index}.width`),
      height: positiveInteger(reference.height, `snapshot.referenceImages.${index}.height`),
      sha256
    };
  });
  const promptSha256 = String(value.promptSha256 || "").trim().toLowerCase();
  if (!SHA256.test(promptSha256)) throw invalid("snapshot.promptSha256 is invalid", { field: "snapshot.promptSha256" });
  const requestedCount = positiveInteger(value.requestedCount, "snapshot.requestedCount");
  if (requestedCount !== 1) throw invalid("snapshot.requestedCount must be 1", { field: "snapshot.requestedCount" });
  const sanitized = {
    providerContractVersion: safeText(value.providerContractVersion, "snapshot.providerContractVersion"),
    provider: safeText(value.provider, "snapshot.provider"),
    model: safeText(value.model, "snapshot.model"),
    operationMode: safeText(value.operationMode, "snapshot.operationMode"),
    size: safeText(value.size, "snapshot.size"),
    resolution: safeText(value.resolution, "snapshot.resolution"),
    requestedCount,
    promptSha256,
    referenceImages: sanitizedReferences
  };
  if (sanitized.providerContractVersion !== "nano-banana-generation-v1"
    || sanitized.provider !== "apimart"
    || sanitized.resolution !== "2K"
    || !["generation", "guided_edit"].includes(sanitized.operationMode)) {
    throw invalid("snapshot does not match the installed Nano Banana 2K contract", { field: "snapshot" });
  }
  const canonicalCount = sanitized.referenceImages.filter((reference) => reference.role === "canonical_product_identity").length;
  if ((sanitized.operationMode === "generation" && sanitized.referenceImages.length !== 0)
    || (sanitized.operationMode === "guided_edit" && (canonicalCount !== 1 || sanitized.referenceImages[0]?.role !== "canonical_product_identity"))) {
    throw invalid("snapshot reference roles do not match the operation mode", { field: "snapshot.referenceImages" });
  }
  return sanitized;
}

async function persistProviderRequestSnapshot({ jobId, slotId, attempt, snapshot }) {
  const normalizedJobId = safeText(jobId, "jobId");
  const normalizedSlotId = safeText(slotId, "slotId");
  const normalizedAttempt = positiveInteger(attempt, "attempt");
  const sanitized = sanitizeProviderRequestSnapshot(snapshot);
  await updateDatabase((db) => {
    const job = db.generationJobs.find((item) => item.id === normalizedJobId);
    const slot = job?.slots?.find((item) => item.id === normalizedSlotId);
    if (!job || !slot) throw invalid("Provider request snapshot target does not exist", { jobId: normalizedJobId, slotId: normalizedSlotId });
    const duplicate = db.auditLogs.some((entry) => entry.action === "generation.provider_request_compiled"
      && entry.entityId === normalizedJobId
      && entry.metadata?.slotId === normalizedSlotId
      && entry.metadata?.attempt === normalizedAttempt);
    if (duplicate) throw invalid("Provider request snapshot already exists for this attempt", { jobId: normalizedJobId, slotId: normalizedSlotId, attempt: normalizedAttempt });
    return appendAuditLog(db, {
      actorId: job.createdBy || "system",
      action: "generation.provider_request_compiled",
      entityType: "generationJob",
      entityId: normalizedJobId,
      metadata: { slotId: normalizedSlotId, attempt: normalizedAttempt, snapshot: sanitized },
      createdAt: new Date().toISOString()
    });
  });
  return sanitized;
}

module.exports = { persistProviderRequestSnapshot, sanitizeProviderRequestSnapshot };
