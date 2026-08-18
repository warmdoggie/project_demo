const fs = require("node:fs/promises");
const path = require("node:path");
const { sanitizeProviderRequestSnapshot } = require("./providerRequestSnapshotService");

const SHA256 = /^[a-f0-9]{64}$/;
const FORBIDDEN_VALUE = /(?:https?:\/\/|data:image|base64|bearer\s|(?:^|[^a-z])token(?:[^a-z]|$)|[a-z]:[\\/]|\\\\)/i;

function fail(message) {
  const error = new Error(message);
  error.code = "PAID_EVALUATION_ADAPTER_INVALID";
  error.failureCategory = "validation";
  throw error;
}

function text(value, field) {
  const normalized = String(value || "").trim();
  if (!normalized || normalized.length > 200 || FORBIDDEN_VALUE.test(normalized)) fail(`${field} is unsafe`);
  return normalized;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function assertSafeRecord(value, field = "record") {
  if (typeof value === "string") {
    if (FORBIDDEN_VALUE.test(value)) fail(`${field} contains restricted data`);
    return;
  }
  if (Buffer.isBuffer(value)) fail(`${field} contains binary data`);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeRecord(item, `${field}.${index}`));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (/^(?:body|url|downloadUrl|image_urls)$/i.test(key)) fail(`${field}.${key} is restricted`);
    assertSafeRecord(child, `${field}.${key}`);
  }
}

function sanitizeLegacySnapshot(value) {
  const allowed = new Set([
    "providerContractVersion", "model", "operationMode", "size", "aspectRatio", "quality",
    "requestedCount", "referenceImageCount", "promptSha256"
  ]);
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("Legacy evaluation snapshot must be an object");
  const unsupported = Object.keys(value).filter((key) => !allowed.has(key));
  if (unsupported.length) fail("Legacy evaluation snapshot contains restricted fields");
  const promptSha256 = String(value.promptSha256 || "").trim().toLowerCase();
  if (!SHA256.test(promptSha256)) fail("Legacy evaluation snapshot promptSha256 is invalid");
  const requestedCount = Number(value.requestedCount);
  const referenceImageCount = Number(value.referenceImageCount);
  if (requestedCount !== 1 || !Number.isSafeInteger(referenceImageCount) || referenceImageCount < 0) {
    fail("Legacy evaluation snapshot counts are invalid");
  }
  const sanitized = {
    providerContractVersion: text(value.providerContractVersion, "snapshot.providerContractVersion"),
    model: text(value.model, "snapshot.model"),
    operationMode: text(value.operationMode, "snapshot.operationMode"),
    size: value.size ? text(value.size, "snapshot.size") : undefined,
    aspectRatio: value.aspectRatio ? text(value.aspectRatio, "snapshot.aspectRatio") : undefined,
    quality: value.quality ? text(value.quality, "snapshot.quality") : undefined,
    requestedCount,
    referenceImageCount,
    promptSha256
  };
  return clone(sanitized);
}

function sanitizeEvaluationSnapshot(pipelineVersion, snapshot) {
  return pipelineVersion === "identity_creative_v1"
    ? sanitizeProviderRequestSnapshot(snapshot)
    : sanitizeLegacySnapshot(snapshot);
}

function summarizeProviderResult(value) {
  const outputs = Array.isArray(value?.outputs) ? value.outputs : [];
  return {
    outputCount: outputs.length,
    provider: outputs.length ? text(outputs[0]?.metadata?.provider || outputs[0]?.metadata?.sourceProvider || "unknown", "result.provider") : "unknown",
    model: outputs.length ? text(outputs[0]?.metadata?.model || "unknown", "result.model") : "unknown"
  };
}

function createPaidEvaluationExecutor({ persistSnapshot, providerGenerate } = {}) {
  if (typeof persistSnapshot !== "function") fail("Paid evaluation executor requires a request snapshot store");
  const executeProvider = providerGenerate || require("../providers/generationProvider").generate;
  if (typeof executeProvider !== "function") fail("Paid evaluation Provider capability is unavailable");

  return async function executePaidEvaluationArm({ datasetVersion, batchId, arm, artifacts } = {}) {
    if (!Array.isArray(artifacts) || !artifacts.length) fail("Paid evaluation arm requires compiled artifacts");
    const results = [];
    for (const artifact of artifacts) {
      const snapshotRecord = {
        kind: "paid_evaluation_request_snapshot",
        datasetVersion: text(datasetVersion, "datasetVersion"),
        batchId: text(batchId, "batchId"),
        pipelineVersion: text(arm?.pipelineVersion, "arm.pipelineVersion"),
        model: text(arm?.model, "arm.model"),
        caseId: text(artifact?.caseId, "artifact.caseId"),
        slotType: text(artifact?.slotType, "artifact.slotType"),
        snapshot: sanitizeEvaluationSnapshot(arm.pipelineVersion, artifact.sanitizedSnapshot)
      };
      await persistSnapshot(snapshotRecord);
      const providerResult = await executeProvider(artifact.providerInput);
      results.push({ caseId: snapshotRecord.caseId, slotType: snapshotRecord.slotType, ...summarizeProviderResult(providerResult) });
    }
    return { sampleCount: results.length, results };
  };
}

function createPaidEvaluationResultStore({ writeRecord, outputPath } = {}) {
  const resolvedPath = outputPath || process.env.IDENTITY_CREATIVE_EVAL_RESULT_PATH
    || path.join(process.env.STORAGE_DIR || path.join(process.cwd(), "storage"), "identity-creative-evaluation-results.jsonl");
  const appendRecord = writeRecord || (async (record) => {
    await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
    await fs.appendFile(resolvedPath, `${JSON.stringify(record)}\n`, "utf8");
  });
  if (typeof appendRecord !== "function") fail("Paid evaluation result store is invalid");

  async function writeSafe(record) {
    assertSafeRecord(record);
    const safe = clone(record);
    assertSafeRecord(safe);
    await appendRecord(safe);
    return safe;
  }

  return {
    outputPath: resolvedPath,
    persistSnapshot(record) {
      if (record?.kind !== "paid_evaluation_request_snapshot") fail("Paid evaluation snapshot record kind is invalid");
      return writeSafe(record);
    },
    persistResult(result) {
      return writeSafe({ kind: "paid_evaluation_batch_result", result });
    }
  };
}

module.exports = {
  createPaidEvaluationExecutor,
  createPaidEvaluationResultStore,
  sanitizeEvaluationSnapshot
};
