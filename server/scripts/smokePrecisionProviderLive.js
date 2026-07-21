const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const { getApimartPrecisionContract } = require("../providers/apimartPrecisionContract");

function configured(value) {
  return Boolean(String(value || "").trim());
}

function assertLivePrecisionReady(env = process.env) {
  if (env.PRECISION_LIVE_CONFIRMED !== "true") {
    throw new Error("PRECISION_LIVE_CONFIRMED=true is required for the billable precision smoke test");
  }
  if (String(env.AI_PROVIDER || "").trim().toLowerCase() !== "apimart") {
    throw new Error("AI_PROVIDER=apimart is required for the precision smoke test");
  }
  for (const key of [
    "APIMART_API_KEY", "APIMART_BASE_URL", "APIMART_IMAGE_MODEL",
    "PRECISION_SOURCE_IMAGE_PATH", "PRECISION_REPLACEMENT_IMAGE_PATH"
  ]) {
    if (!configured(env[key])) throw new Error(`${key} is required for the precision smoke test`);
  }
  const editMode = env.PRECISION_EDIT_MODE === "guided_edit" ? "guided_edit" : "exact_edit";
  if (editMode === "guided_edit") {
    if (!/^gemini-/i.test(String(env.APIMART_IMAGE_MODEL || ""))) {
      const error = new Error("PROVIDER_CAPABILITY_UNSUPPORTED: guided edit requires a configured Gemini image model");
      error.code = "PROVIDER_CAPABILITY_UNSUPPORTED";
      throw error;
    }
    return Object.freeze({ enabled: true, modelFamily: "gemini", regionMode: "semantic_prompt", editMode });
  }
  const contract = getApimartPrecisionContract(env);
  if (!contract.enabled) {
    const error = new Error("PROVIDER_CAPABILITY_UNSUPPORTED: configured model has no verified precision region contract");
    error.code = "PROVIDER_CAPABILITY_UNSUPPORTED";
    throw error;
  }
  return Object.freeze({ ...contract, editMode });
}

function pngDimensions(buffer) {
  const signature = buffer.subarray(0, 8).toString("hex");
  if (signature !== "89504e470d0a1a0a" || buffer.length < 24) {
    throw new Error("Precision smoke fixtures must be valid PNG images");
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

async function pngAsset(filePath, id, type) {
  const buffer = await fs.readFile(filePath);
  const dimensions = pngDimensions(buffer);
  return {
    id,
    type,
    fileName: path.basename(filePath),
    mimeType: "image/png",
    url: `data:image/png;base64,${buffer.toString("base64")}`,
    metadata: dimensions
  };
}

async function main() {
  const { loadEnvFile } = require("../config/env");
  if (process.env.FRAME_ENV_FILE) loadEnvFile(process.env.FRAME_ENV_FILE);
  const contract = assertLivePrecisionReady(process.env);
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-precision-provider-live-"));
  process.env.STORAGE_DIR = storageDir;
  const reportPath = path.join(storageDir, "precision-smoke-report.json");
  const startedAt = Date.now();
  await fs.writeFile(reportPath, JSON.stringify({
    status: "requesting",
    externalRequestSent: true,
    billingOccurred: "unknown",
    provider: "apimart",
    modelFamily: contract.modelFamily,
    editMode: contract.editMode,
    requestedCount: 1,
    startedAt: new Date(startedAt).toISOString()
  }, null, 2));

  const source = await pngAsset(process.env.PRECISION_SOURCE_IMAGE_PATH, "precision-source", "source_image");
  const replacement = await pngAsset(process.env.PRECISION_REPLACEMENT_IMAGE_PATH, "precision-replacement", "replacement_reference");
  const generationProvider = require("../providers/generationProvider");
  const result = await generationProvider.generate({
    task: { title: "Synthetic precision edit", productName: "Synthetic product fixture", workflowType: "precision" },
    operationMode: contract.editMode,
    assets: [source, replacement],
    assetRoles: { sourceImageId: source.id, replacementReferenceIds: [replacement.id], referenceIds: [] },
    editRegion: { x: 0.35, y: 0.3, width: 0.3, height: 0.4 },
    lockedElements: ["canvas size", "light gray background", "outer frame", "everything outside the selected region"],
    allowedChanges: ["the object inside the selected region"],
    imageType: "main",
    requestedCount: 1,
    prompt: {
      systemInstruction: "Perform a controlled image edit. Preserve all pixels outside the declared region as closely as possible.",
      userPrompt: "Replace only the red circular object in Image 1 with the green rounded-square object from Image 2. Keep the background, border, shadows, scale, and composition unchanged."
    },
    modelConfig: { provider: "apimart", size: "1:1", quality: "low" }
  });
  if (!Array.isArray(result.outputs) || result.outputs.length !== 1) {
    throw new Error(`Expected exactly one precision output, got ${result.outputs?.length || 0}`);
  }
  const output = result.outputs[0];
  const report = {
    ok: true,
    status: "succeeded",
    externalRequestSent: true,
    billingOccurred: "provider-dependent",
    provider: "apimart",
    modelFamily: contract.modelFamily,
    editMode: contract.editMode,
    elapsedMs: Date.now() - startedAt,
    outputCount: 1,
    storageType: output.storageType,
    mimeType: output.mimeType,
    outputPath: output.storageType === "local" ? path.join(storageDir, "uploads", output.fileName) : undefined,
    outputUrl: output.storageType === "external" ? output.url : undefined,
    upstreamTaskId: output.metadata?.upstreamTaskId,
    storageDir,
    completedAt: new Date().toISOString()
  };
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  return report;
}

if (require.main === module) {
  main().catch(async (error) => {
    console.error(JSON.stringify({
      ok: false,
      status: "failed",
      externalRequestSent: process.env.PRECISION_LIVE_CONFIRMED === "true",
      billingOccurred: "unknown",
      provider: "apimart",
      editMode: process.env.PRECISION_EDIT_MODE === "guided_edit" ? "guided_edit" : "exact_edit",
      errorCode: error.code,
      failureCategory: error.failureCategory,
      message: error.message
    }, null, 2));
    process.exit(1);
  });
}

module.exports = { assertLivePrecisionReady, main, pngDimensions };
