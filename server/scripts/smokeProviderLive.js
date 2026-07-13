const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function main() {
  require("../config/env");
  const provider = String(process.env.AI_PROVIDER || "mock").trim();
  if (provider === "mock") throw new Error("AI_PROVIDER must select a real provider for the live smoke test");

  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-provider-live-"));
  const reportPath = path.join(process.env.STORAGE_DIR, "smoke-report.json");
  const { assertRuntimeConfig } = require("../config/validateRuntimeConfig");
  assertRuntimeConfig(process.env);
  const generationProvider = require("../providers/generationProvider");

  const startedAt = Date.now();
  await fs.writeFile(reportPath, JSON.stringify({
    status: "requesting",
    provider,
    startedAt: new Date(startedAt).toISOString(),
    billedExternalRequest: true
  }, null, 2));
  console.error(`[provider-smoke] requesting one image with ${provider}; report=${reportPath}`);
  const result = await generationProvider.generate({
    task: {
      title: "Provider connectivity smoke test",
      productName: "Generic matte white bottle",
      platform: "general ecommerce",
      workflowType: "single"
    },
    assets: [],
    imageType: "main",
    requestedCount: 1,
    prompt: {
      systemInstruction: "Create a safe, generic ecommerce product image. Do not add logos or text.",
      userPrompt: "Create a clean square ecommerce hero image of a generic matte white bottle on a light gray background, no logo, no text."
    },
    modelConfig: {
      provider,
      size: "1:1",
      quality: "low"
    }
  });

  const outputs = Array.isArray(result?.outputs) ? result.outputs : [];
  if (outputs.length !== 1) throw new Error(`Expected exactly one smoke-test output, got ${outputs.length}`);

  const report = {
    ok: true,
    status: "succeeded",
    billedExternalRequest: true,
    provider,
    model: outputs[0].metadata?.model || "provider default",
    elapsedMs: Date.now() - startedAt,
    outputCount: outputs.length,
    storageType: outputs[0].storageType,
    mimeType: outputs[0].mimeType,
    referenceImageCount: outputs[0].metadata?.referenceImageCount || 0,
    storageDir: process.env.STORAGE_DIR,
    completedAt: new Date().toISOString()
  };
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  const report = {
    ok: false,
    status: "failed",
    billedExternalRequest: true,
    provider: process.env.AI_PROVIDER || "unknown",
    error: error.message,
    completedAt: new Date().toISOString()
  };
  const reportPath = process.env.STORAGE_DIR && path.join(process.env.STORAGE_DIR, "smoke-report.json");
  const persist = reportPath
    ? fs.writeFile(reportPath, JSON.stringify(report, null, 2)).catch(() => undefined)
    : Promise.resolve();
  persist.finally(() => {
    console.error(JSON.stringify(report, null, 2));
    process.exit(1);
  });
});
