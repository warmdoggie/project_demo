const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { detectedImageType } = require("../middleware/upload");
const { downloadGeneratedImage } = require("../providers/openaiCompatibleProvider");
const { stableValue } = require("./promptExecutionPackage");

const SHA256 = /^[a-f0-9]{64}$/;
const FORBIDDEN_VALUE = /(?:https?:\/\/|data:image|base64|bearer\s|(?:^|[^a-z])token(?:[^a-z]|$)|[a-z]:[\\/]|\\\\)/i;
const SNAPSHOT_KEYS = new Set([
  "evaluationRequestVersion", "provider", "transportProfile", "model", "operationMode", "bodySha256", "bodyKeys",
  "promptSha256", "requestedCount", "referenceImages"
]);
const EXACT_REQUEST_KEYS = new Set(["provider", "transportProfile", "model", "operationMode", "body", "bodyCanonicalJson", "snapshot"]);
const REFERENCE_KEYS = new Set(["role", "order", "mimeType", "width", "height", "sha256"]);
const OPENAI_IMAGE_KEYS = new Set(["role", "order", "fileName", "mimeType", "width", "height", "sha256", "dataUrl"]);
const BODY_KEYS = Object.freeze({
  openai: new Set(["model", "prompt", "n", "size", "quality", "input_fidelity", "images"]),
  apimart: new Set(["model", "prompt", "n", "size", "resolution", "image_urls"])
});
const EXPECTED_PROVIDER = Object.freeze({ legacy_v5: "openai", identity_creative_v1: "apimart" });
const EXPECTED_PROFILE = Object.freeze({
  openai: "openai_images_edit_multipart_v1",
  apimart: "apimart_json_image_urls_v1"
});
const MAX_OUTPUT_IMAGE_BYTES = 10 * 1024 * 1024;

function fail(message) {
  const error = new Error(message);
  error.code = "PAID_EVALUATION_ADAPTER_INVALID";
  error.failureCategory = "validation";
  throw error;
}

function invalidResponse(message) {
  const error = new Error(message);
  error.code = "PAID_EVALUATION_INVALID_RESPONSE";
  error.failureCategory = "invalid_response";
  throw error;
}

function text(value, field) {
  const normalized = String(value || "").trim();
  if (!normalized || normalized.length > 500 || FORBIDDEN_VALUE.test(normalized)) fail(`${field} is unsafe`);
  return normalized;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function exactKeys(value, allowed, field) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail(`${field} must be an object`);
  const unsupported = Object.keys(value).filter((key) => !allowed.has(key));
  const missing = [...allowed].filter((key) => !(key in value));
  if (unsupported.length || missing.length) fail(`${field} does not match the exact contract`);
}

function positiveInteger(value, field) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) fail(`${field} must be a positive integer`);
  return number;
}

function dataUrlDigest(value) {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(String(value || ""));
  if (!match) fail("Exact request contains an invalid reference image payload");
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.length || bytes.toString("base64").replace(/=+$/, "") !== match[2].replace(/=+$/, "")) {
    fail("Exact request contains an invalid reference image encoding");
  }
  if (match[1] !== "image/png" || bytes.length < 24
    || !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    fail("Exact request reference image is not a PNG payload");
  }
  return { bytes, mimeType: match[1], width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), sha256: sha256(bytes) };
}

function sanitizeEvaluationSnapshot(value) {
  exactKeys(value, SNAPSHOT_KEYS, "snapshot");
  if (value.evaluationRequestVersion !== "paid-evaluation-request-v1") fail("Evaluation request snapshot version is invalid");
  const provider = text(value.provider, "snapshot.provider");
  if (!BODY_KEYS[provider]) fail("Evaluation request Provider is unsupported");
  const transportProfile = text(value.transportProfile, "snapshot.transportProfile");
  if (transportProfile !== EXPECTED_PROFILE[provider]) fail("Evaluation request transport profile is invalid");
  const model = text(value.model, "snapshot.model");
  const operationMode = text(value.operationMode, "snapshot.operationMode");
  const bodySha256 = String(value.bodySha256 || "").trim().toLowerCase();
  const promptSha256 = String(value.promptSha256 || "").trim().toLowerCase();
  if (!SHA256.test(bodySha256) || !SHA256.test(promptSha256)) fail("Evaluation request snapshot digest is invalid");
  if (!Array.isArray(value.bodyKeys) || !value.bodyKeys.length || value.bodyKeys.some((key) => !BODY_KEYS[provider].has(key))) {
    fail("Evaluation request snapshot body keys are invalid");
  }
  const bodyKeys = [...value.bodyKeys];
  if (new Set(bodyKeys).size !== bodyKeys.length || JSON.stringify(bodyKeys) !== JSON.stringify([...bodyKeys].sort())) {
    fail("Evaluation request snapshot body keys must be unique and canonical");
  }
  const referenceImages = Array.isArray(value.referenceImages) ? value.referenceImages.map((reference, index) => {
    exactKeys(reference, REFERENCE_KEYS, `snapshot.referenceImages.${index}`);
    if (reference.order !== index) fail("Evaluation request snapshot reference order is invalid");
    const digest = String(reference.sha256 || "").trim().toLowerCase();
    if (!SHA256.test(digest)) fail("Evaluation request snapshot reference digest is invalid");
    return {
      role: text(reference.role, `snapshot.referenceImages.${index}.role`),
      order: index,
      mimeType: text(reference.mimeType, `snapshot.referenceImages.${index}.mimeType`),
      width: positiveInteger(reference.width, `snapshot.referenceImages.${index}.width`),
      height: positiveInteger(reference.height, `snapshot.referenceImages.${index}.height`),
      sha256: digest
    };
  }) : null;
  if (!referenceImages || referenceImages.length > 14) fail("Evaluation request snapshot references are invalid");
  return {
    evaluationRequestVersion: "paid-evaluation-request-v1",
    provider,
    transportProfile,
    model,
    operationMode,
    bodySha256,
    bodyKeys,
    promptSha256,
    requestedCount: positiveInteger(value.requestedCount, "snapshot.requestedCount"),
    referenceImages
  };
}

function validateExactRequest(value) {
  exactKeys(value, EXACT_REQUEST_KEYS, "exact request");
  const provider = text(value.provider, "exactRequest.provider");
  if (!BODY_KEYS[provider]) fail("Paid evaluation exact request Provider is unsupported");
  const transportProfile = text(value.transportProfile, "exactRequest.transportProfile");
  if (transportProfile !== EXPECTED_PROFILE[provider]) fail("Paid evaluation exact request transport profile is invalid");
  const body = value.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) fail("Paid evaluation exact request body is invalid");
  const unsupported = Object.keys(body).filter((key) => !BODY_KEYS[provider].has(key));
  if (unsupported.length) fail("Paid evaluation exact request body contains unsupported fields");
  const canonical = JSON.stringify(stableValue(body));
  if (value.bodyCanonicalJson !== canonical) fail("Paid evaluation exact request body is not canonical");
  const snapshot = sanitizeEvaluationSnapshot(value.snapshot);
  const bodyKeys = Object.keys(stableValue(body));
  let references;
  if (provider === "openai") {
    if (value.operationMode !== "guided_edit" || body.input_fidelity !== "high" || !Array.isArray(body.images) || !body.images.length) {
      fail("OpenAI paid evaluation requires a high-fidelity guided edit request");
    }
    references = body.images.map((image, index) => {
      exactKeys(image, OPENAI_IMAGE_KEYS, `body.images.${index}`);
      if (image.order !== index || !/^[a-z0-9_-]+\.png$/i.test(String(image.fileName || ""))) {
        fail("OpenAI paid evaluation image order or filename is invalid");
      }
      const digest = dataUrlDigest(image.dataUrl);
      if (image.role !== snapshot.referenceImages[index]?.role || image.mimeType !== digest.mimeType
        || image.width !== digest.width || image.height !== digest.height || image.sha256 !== digest.sha256) {
        fail("OpenAI paid evaluation image metadata does not match its PNG part");
      }
      return digest;
    });
  } else {
    references = Array.isArray(body.image_urls) ? body.image_urls.map(dataUrlDigest) : [];
  }
  if (references.some((reference, index) => reference.width !== snapshot.referenceImages[index]?.width
    || reference.height !== snapshot.referenceImages[index]?.height)) {
    fail("Exact request reference image dimensions do not match the snapshot");
  }
  if (snapshot.provider !== provider || snapshot.transportProfile !== transportProfile
    || snapshot.model !== value.model || body.model !== value.model
    || snapshot.operationMode !== value.operationMode || snapshot.bodySha256 !== sha256(canonical)
    || snapshot.promptSha256 !== sha256(String(body.prompt || "")) || snapshot.requestedCount !== body.n
    || JSON.stringify(snapshot.bodyKeys) !== JSON.stringify(bodyKeys)
    || snapshot.referenceImages.length !== references.length
    || references.some((reference, index) => reference.mimeType !== snapshot.referenceImages[index].mimeType
      || reference.sha256 !== snapshot.referenceImages[index].sha256)) {
    fail("Persisted evaluation snapshot does not match the exact request body");
  }
  return { provider, transportProfile, model: value.model, operationMode: value.operationMode, body, bodyCanonicalJson: canonical, snapshot };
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

function responseMessage(payload, status) {
  return String(payload?.error?.message || payload?.message || `HTTP ${status}`);
}

function taskState(payload) {
  const value = Array.isArray(payload?.data) ? payload.data[0] : payload?.data || payload;
  return {
    id: String(value?.task_id || value?.taskId || value?.id || "").trim(),
    status: String(value?.status || value?.state || "").trim().toLowerCase(),
    value
  };
}

async function imageBytes(value) {
  const encoded = String(value || "").trim();
  if (!encoded || encoded.length > Math.ceil(MAX_OUTPUT_IMAGE_BYTES / 3) * 4
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  const bytes = Buffer.from(encoded, "base64");
  if (!bytes.length || bytes.length > MAX_OUTPUT_IMAGE_BYTES
    || bytes.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, "")) return null;
  const detected = await detectedImageType(bytes);
  return ["image/png", "image/jpeg", "image/webp"].includes(detected?.mimeType) ? bytes : null;
}

function imageUrl(value) {
  const candidate = typeof value === "string" ? value.trim() : "";
  if (!candidate) return "";
  try {
    const parsed = new URL(candidate);
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) return "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return "";
  }
}

async function downloadedImageToken(value, downloadImage) {
  const url = imageUrl(value);
  if (!url) return "";
  try {
    const output = await downloadImage(url, { maxBytes: MAX_OUTPUT_IMAGE_BYTES, prefix: "paid-evaluation" });
    const bytes = Buffer.isBuffer(output?.body) ? output.body : Buffer.from(output?.body || []);
    if (!bytes.length || bytes.length > MAX_OUTPUT_IMAGE_BYTES) return "";
    const detected = await detectedImageType(bytes);
    return ["image/png", "image/jpeg", "image/webp"].includes(detected?.mimeType)
      ? `sha256:${sha256(bytes)}`
      : "";
  } catch {
    return "";
  }
}

async function imageToken(item, profile, downloadImage) {
  if (typeof item === "string") {
    const url = profile === "apimart_json_image_urls_v1" ? imageUrl(item) : "";
    return downloadedImageToken(url, downloadImage);
  }
  if (!item || typeof item !== "object" || Array.isArray(item)) return "";
  const base64 = await imageBytes(item.b64_json);
  if (base64) return `sha256:${sha256(base64)}`;
  const rawUrl = profile === "openai_images_edit_multipart_v1"
    ? item.url
    : (item.url || item.image_url?.url || item.imageUrl?.url || item.image_url || item.imageUrl);
  return downloadedImageToken(rawUrl, downloadImage);
}

async function uniqueImageSummary(items, profile, downloadImage) {
  const tokens = await Promise.all(items.map((item) => imageToken(item, profile, downloadImage)));
  const outputSha256s = [...new Set(tokens.filter(Boolean))].map((token) => token.slice("sha256:".length));
  return { outputCount: outputSha256s.length, outputSha256s };
}

async function outputSummary(profile, payload, downloadImage) {
  if (profile === "openai_images_edit_multipart_v1") {
    return uniqueImageSummary(Array.isArray(payload?.data) ? payload.data : [], profile, downloadImage);
  }
  if (profile !== "apimart_json_image_urls_v1") return { outputCount: 0, outputSha256s: [] };
  const items = [];
  const addArray = (value) => { if (Array.isArray(value)) items.push(...value); };
  addArray(payload?.images);
  addArray(payload?.result?.images);
  addArray(payload?.data?.result?.images);
  if (Array.isArray(payload?.data)) {
    items.push(...payload.data);
    for (const entry of payload.data) addArray(entry?.result?.images);
  } else if (payload?.data && typeof payload.data === "object") {
    items.push(payload.data);
  }
  return uniqueImageSummary(items, profile, downloadImage);
}

function endpoint(baseUrl, route) {
  const base = String(baseUrl || "").trim();
  const relativeRoute = String(route || "").trim();
  if (!base || base.length > 500 || !/^https:\/\//i.test(base)) fail("Provider base URL must be an explicit HTTPS endpoint");
  if (!relativeRoute || relativeRoute.length > 500 || /^(?:https?:)?\/\//i.test(relativeRoute) || relativeRoute.includes("\\")) {
    fail("Provider route must be a relative endpoint path");
  }
  try {
    return new URL(relativeRoute.replace(/^\/+/, ""), base.endsWith("/") ? base : `${base}/`).toString();
  } catch {
    fail("Provider endpoint is invalid");
  }
}

function boundedInteger(value, fallback, { field, min, max }) {
  const raw = value === undefined || value === null || String(value).trim() === "" ? fallback : Number(value);
  if (!Number.isSafeInteger(raw) || raw < min || raw > max) fail(`${field} must be an integer from ${min} to ${max}`);
  return raw;
}

function apimartPollingConfiguration(baseUrl, env) {
  const statusRoute = String(env.APIMART_TASK_STATUS_PATH || "/tasks/{task_id}").trim();
  const segments = statusRoute.startsWith("/") ? statusRoute.slice(1).split("/") : [];
  const placeholderSegments = segments.filter((segment) => segment === "{task_id}");
  const safeSegments = segments.length > 0 && segments.every((segment) => segment
    && segment !== "." && segment !== ".."
    && (segment === "{task_id}" || /^[A-Za-z0-9._-]+$/.test(segment)));
  if (!statusRoute || statusRoute.length > 500 || !safeSegments || placeholderSegments.length !== 1) {
    fail("APIMart task status path must be a safe relative route with exactly one {task_id} placeholder");
  }
  const resolvedStatusUrl = endpoint(baseUrl, statusRoute.replace("{task_id}", "preflight-task-id"));
  if (new URL(resolvedStatusUrl).origin !== new URL(baseUrl).origin) {
    fail("APIMart task status path must stay on the Provider origin");
  }
  return {
    statusRoute,
    pollAttempts: boundedInteger(env.APIMART_TASK_POLL_ATTEMPTS, 80, {
      field: "APIMart task poll attempts", min: 1, max: 300
    }),
    pollIntervalMs: boundedInteger(env.APIMART_TASK_POLL_INTERVAL_MS, 3000, {
      field: "APIMart task poll interval", min: 0, max: 60000
    })
  };
}

function transportConfiguration(request, env) {
  const provider = request.provider;
  const baseUrl = provider === "openai" ? env.OPENAI_BASE_URL : env.APIMART_BASE_URL;
  const apiKey = provider === "openai" ? env.OPENAI_API_KEY : env.APIMART_API_KEY;
  if (!String(apiKey || "").trim()) fail(`${provider} paid evaluation API key is required`);
  const submitRoute = request.transportProfile === "openai_images_edit_multipart_v1"
    ? (env.OPENAI_IMAGE_EDIT_PATH || "/images/edits")
    : (env.APIMART_IMAGE_GENERATION_PATH || "/images/generations");
  return Object.freeze({
    apiKey: String(apiKey).trim(),
    baseUrl,
    submitUrl: endpoint(baseUrl, submitRoute),
    ...(provider === "apimart" ? apimartPollingConfiguration(baseUrl, env) : {})
  });
}

function openAiMultipartBody(body) {
  const form = new FormData();
  for (const field of ["model", "prompt", "n", "size", "quality", "input_fidelity"]) {
    if (body[field] !== undefined && body[field] !== null) form.append(field, String(body[field]));
  }
  for (const image of body.images) {
    const resolved = dataUrlDigest(image.dataUrl);
    form.append("image[]", new Blob([resolved.bytes], { type: resolved.mimeType }), image.fileName);
  }
  return form;
}

function createOneShotImageTransport({
  env = process.env,
  fetchImpl = global.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  downloadImage = downloadGeneratedImage
} = {}) {
  if (typeof fetchImpl !== "function") fail("Paid evaluation requires an explicit fetch transport");
  if (typeof downloadImage !== "function") fail("Paid evaluation requires an image output downloader");
  const configurations = new Map();
  const configurationFor = (request) => {
    const key = `${request.transportProfile}:${request.snapshot.bodySha256}`;
    if (!configurations.has(key)) configurations.set(key, transportConfiguration(request, env));
    return configurations.get(key);
  };
  async function oneShotTransport(input) {
    const request = validateExactRequest(input);
    const provider = request.provider;
    const configuration = configurationFor(request);
    const { apiKey, baseUrl, submitUrl } = configuration;
    const multipart = request.transportProfile === "openai_images_edit_multipart_v1";
    const response = await fetchImpl(submitUrl, {
      method: "POST",
      redirect: "error",
      headers: multipart
        ? { Authorization: `Bearer ${apiKey}` }
        : { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: multipart ? openAiMultipartBody(request.body) : request.bodyCanonicalJson
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`${provider} paid evaluation submit failed (${response.status}): ${responseMessage(payload, response.status)}`);

    if (provider === "openai") {
      const outputs = await outputSummary(request.transportProfile, payload, downloadImage);
      if (!outputs.outputCount) invalidResponse("OpenAI paid evaluation returned no valid image outputs");
      return { ...outputs, provider, model: request.model };
    }

    let state = taskState(payload);
    if (!["pending", "queued", "running", "processing", "submitted", "created"].includes(state.status)) {
      const outputs = await outputSummary(request.transportProfile, payload, downloadImage);
      if (!outputs.outputCount) invalidResponse("APIMart paid evaluation returned neither a task nor valid image outputs");
      return { ...outputs, provider, model: request.model };
    }
    if (!state.id) fail("APIMart paid evaluation accepted a task without task_id");
    const { pollAttempts, pollIntervalMs, statusRoute } = configuration;
    const pollUrl = endpoint(baseUrl, statusRoute.replace("{task_id}", encodeURIComponent(state.id)));
    for (let attempt = 0; attempt < pollAttempts; attempt += 1) {
      if (pollIntervalMs) await sleep(pollIntervalMs);
      const pollResponse = await fetchImpl(pollUrl, {
        method: "GET",
        redirect: "error",
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" }
      });
      const pollPayload = await pollResponse.json().catch(() => ({}));
      if (!pollResponse.ok) throw new Error(`apimart paid evaluation poll failed (${pollResponse.status}): ${responseMessage(pollPayload, pollResponse.status)}`);
      state = taskState(pollPayload);
      if (["failed", "error", "cancelled", "canceled"].includes(state.status)) {
        throw new Error(`apimart paid evaluation task failed: ${responseMessage(state.value, state.status)}`);
      }
      if (!["pending", "queued", "running", "processing", "submitted", "created"].includes(state.status)) {
        const outputs = await outputSummary(request.transportProfile, pollPayload, downloadImage);
        if (!outputs.outputCount) invalidResponse("APIMart paid evaluation task completed without valid image outputs");
        return { ...outputs, provider, model: request.model, upstreamTaskId: state.id };
      }
    }
    throw new Error("APIMart paid evaluation polling exhausted without resubmission");
  }
  oneShotTransport.preflight = (inputs) => {
    for (const input of inputs) configurationFor(validateExactRequest(input));
    return true;
  };
  return oneShotTransport;
}

function createPaidEvaluationExecutor({ persistSnapshot, transport, env = process.env } = {}) {
  if (typeof persistSnapshot !== "function") fail("Paid evaluation executor requires a request snapshot store");
  const executeTransport = transport || createOneShotImageTransport({ env });
  if (typeof executeTransport !== "function") fail("Paid evaluation one-shot transport is unavailable");

  function validateArmArtifacts(arm, artifacts) {
    if (!Array.isArray(artifacts) || !artifacts.length) fail("Paid evaluation arm requires compiled artifacts");
    const expectedProvider = EXPECTED_PROVIDER[arm?.pipelineVersion];
    if (!expectedProvider) fail("Paid evaluation arm pipeline is unsupported");
    return artifacts.map((artifact) => {
      const request = validateExactRequest(artifact?.exactRequest);
      if (request.provider !== expectedProvider || request.transportProfile !== EXPECTED_PROFILE[expectedProvider]
        || request.model !== arm.model) fail("Paid evaluation artifact does not match its fixed arm");
      return { artifact, request };
    });
  }

  async function executePaidEvaluationArm({ datasetVersion, batchId, arm, artifacts } = {}) {
    const exactRequests = validateArmArtifacts(arm, artifacts);
    const results = [];
    for (const { artifact, request } of exactRequests) {
      const snapshotRecord = {
        kind: "paid_evaluation_request_snapshot",
        datasetVersion: text(datasetVersion, "datasetVersion"),
        batchId: text(batchId, "batchId"),
        pipelineVersion: text(arm.pipelineVersion, "arm.pipelineVersion"),
        model: text(arm.model, "arm.model"),
        caseId: text(artifact.caseId, "artifact.caseId"),
        slotType: text(artifact.slotType, "artifact.slotType"),
        snapshot: request.snapshot
      };
      await persistSnapshot(snapshotRecord);
      const result = await executeTransport(artifact.exactRequest);
      results.push({ caseId: snapshotRecord.caseId, slotType: snapshotRecord.slotType, ...result });
    }
    return { sampleCount: results.length, results };
  }
  executePaidEvaluationArm.preflightBatch = async ({ compiledArms } = {}) => {
    if (!Array.isArray(compiledArms) || !compiledArms.length) fail("Paid evaluation batch preflight requires every compiled arm");
    const requests = compiledArms.flatMap(({ arm, artifacts }) => validateArmArtifacts(arm, artifacts).map(({ artifact }) => artifact.exactRequest));
    if (typeof executeTransport.preflight === "function") await executeTransport.preflight(requests);
    return true;
  };
  return executePaidEvaluationArm;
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
  createOneShotImageTransport,
  createPaidEvaluationExecutor,
  createPaidEvaluationResultStore,
  sanitizeEvaluationSnapshot,
  validateExactRequest
};
