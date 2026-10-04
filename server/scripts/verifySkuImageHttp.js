const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
process.env.NODE_ENV = "development";
process.env.STORAGE_DRIVER = "json";
process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "frame-sku-image-http-"));
process.env.AUTH_REQUIRED = "false";
process.env.AI_PROVIDER = "apimart";
process.env.VISUAL_ANALYZER_PROVIDER = "mock";
process.env.FIDELITY_VERIFICATION_ENABLED = "false";
const apimartProvider = require("../providers/apimartProvider");
const mockProvider = require("./testImageGenerationFixture");
apimartProvider.generate = mockProvider.generate;
const taskRoutes = require("../routes/tasks");
const assetRoutes = require("../routes/assets");
const skuImageRoutes = require("../routes/skuImages");
const generationJobRoutes = require("../routes/generationJobs");
const historyRoutes = require("../routes/history");
const { sendError } = require("../utils/response");
const { ensureDatabase } = require("../repositories/storageRepository");
const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

function assertRootVerifyCoverage() {
  const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8"));
  const expectedCommands = [
    "verify:sku-image-http",
    "verify:prompt-agent-provider",
    "verify:prompt-brief-claims",
    "verify:prompt-visual-ir",
    "verify:prompt-visual-provider",
    "verify:prompt-copy-agent",
    "verify:prompt-golden-set"
  ];
  for (const command of expectedCommands) {
    assert.ok(packageJson.scripts.verify.includes(`npm run ${command}`), `root verify must include ${command}`);
  }
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

async function waitForJob(baseUrl, jobId) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const result = await request(baseUrl, `/api/generation-jobs/${jobId}`);
    if (["succeeded", "partial_failed", "failed"].includes(result.payload.data.job.status)) return result.payload.data;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Generation job ${jobId} did not finish`);
}

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.currentUser = { id: "sku-http-designer", role: "designer" };
    next();
  });
  app.use("/api/tasks", taskRoutes);
  app.use("/api/tasks/:taskId/assets", assetRoutes);
  app.use("/api", skuImageRoutes);
  app.use("/api", generationJobRoutes);
  app.use("/api/history", historyRoutes);
  app.use((req, res) => {
    sendError(res, 404, "NOT_FOUND", `Route ${req.method} ${req.path} was not found`);
  });
  app.use((error, req, res, next) => {
    if (error.status && error.code) {
      sendError(res, error.status, error.code, error.message, error.details);
      return;
    }
    next(error);
  });
  return app;
}

async function main() {
  assertRootVerifyCoverage();
  await ensureDatabase();

  const server = await new Promise((resolve) => {
    const listening = createApp().listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const created = await request(baseUrl, "/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "SKU draft", workflowType: "sku_image", imageTypes: ["sku", "model"] })
    });
    assert.equal(created.response.status, 201);
    const taskId = created.payload.data.task.id;

    const form = new FormData();
    form.append("files", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), "04.png");
    form.append("type", "product_white_bg");
    const upload = await request(baseUrl, `/api/tasks/${taskId}/assets/upload`, { method: "POST", body: form });
    assert.equal(upload.response.status, 201);
    const assetId = upload.payload.data.assets[0].id;

    const prefill = await request(baseUrl, `/api/sku-images/${taskId}/prefill`, { method: "POST" });
    assert.equal(prefill.response.status, 200);
    assert.ok(prefill.payload.data.suggestions);
    assert.ok(Array.isArray(prefill.payload.data.uncertainties));
    assert.ok(prefill.payload.data.analyzer);

    const facts = {
      productType: "唇釉",
      colorDescription: "西瓜红",
      textureType: "水润镜面",
      confirmed: true
    };
    const userPrompt = "Create a clean SKU image with a watermelon-red translucent swatch.";
    const generation = await request(baseUrl, `/api/sku-images/${taskId}/generations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assetIds: [assetId], kinds: ["texture"], idempotencyKey: "sku-http-1",
        userPrompt, facts, modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
      })
    });
    assert.equal(generation.response.status, 202);
    assert.deepEqual(generation.payload.data.jobs.map((item) => item.job.requestedCount), [2]);
    assert.match(generation.payload.data.jobs[0].job.prompt.userPrompt, /watermelon-red translucent swatch/i);
    assert.equal(generation.payload.data.task.title, "SKU draft");

    const details = await Promise.all(generation.payload.data.jobs.map(({ job }) => waitForJob(baseUrl, job.id)));
    const versions = details.flatMap((detail) => detail.versions);
    assert.equal(versions.length, 2);
    assert.ok(versions.every((version) => version.isSaved === true));
    assert.equal((await request(baseUrl, "/api/history?workflowType=sku_image")).payload.data.items.length, 2);

    const emptyPrompt = await request(baseUrl, `/api/sku-images/${taskId}/generations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assetIds: [assetId], userPrompt: "   ", facts })
    });
    assert.equal(emptyPrompt.response.status, 400);
    assert.equal(emptyPrompt.payload.error.code, "VALIDATION_ERROR");

    const textureVersions = versions.filter((version) => version.imageType === "sku");
    const invalidSelection = await request(baseUrl, `/api/sku-images/${taskId}/selection`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ versionIds: textureVersions.map((version) => version.id) })
    });
    assert.equal(invalidSelection.response.status, 400);
    assert.equal(invalidSelection.payload.error.code, "VALIDATION_ERROR");

    const selection = await request(baseUrl, `/api/sku-images/${taskId}/selection`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ versionIds: [textureVersions[0].id] })
    });
    assert.equal(selection.response.status, 200);
    assert.equal(selection.payload.data.versions.length, 1);
    assert.equal((await request(baseUrl, "/api/history?workflowType=sku_image")).payload.data.items.length, 2);

    const safeRetry = await request(baseUrl, `/api/sku-images/${taskId}/generations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        assetIds: [assetId],
        kinds: ["texture"],
        idempotencyKey: "sku-http-safe-retry",
        safeSimplified: true,
        userPrompt: "omit this free text",
        facts: {
          productType: "lip gloss",
          skuName: "omit this SKU name",
          colorDescription: "warm red",
          textureType: "glossy liquid",
          notes: "omit these notes"
        },
        modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
      })
    });
    assert.equal(safeRetry.response.status, 202);
    const retryJob = safeRetry.payload.data.jobs[0].job;
    assert.match(retryJob.prompt.userPrompt, /omit this free text/i);
    assert.match(retryJob.prompt.userPrompt, /omit this SKU name/i);
    assert.match(retryJob.prompt.userPrompt, /omit these notes/i);
    assert.equal(retryJob.requestedCount, 2);

    console.log(JSON.stringify({ ok: true, cases: 15 }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
