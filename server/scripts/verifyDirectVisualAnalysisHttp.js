const assert = require("node:assert/strict");
const express = require("express");
const { createDirectVisualAnalysisRouter } = require("../routes/directVisualAnalysis");
const { sendError } = require("../utils/response");

const owner = { id: "owner-1", role: "operator" };
const calls = [];
const service = {
  async quote(input) {
    calls.push({ method: "quote", input });
    return {
      provider: "server-provider",
      model: "server-model",
      imageCount: input.assetIds.length,
      callCount: 1,
      maxEstimatedCost: 3.5,
      rawProviderOutput: "provider-secret"
    };
  },
  async analyze(input) {
    calls.push({ method: "analyze", input });
    if (input.question === "trigger-provider-error") {
      throw new Error("raw provider output: api-key=provider-secret");
    }
    return { report: { summary: "Safe visual report" }, meta: { provider: "server-provider" } };
  }
};

function createApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    req.currentUser = req.headers["x-test-actor"] === "owner" ? owner : null;
    next();
  });
  app.use("/api/direct-visual-analysis", createDirectVisualAnalysisRouter({ service }));
  app.use((error, req, res, next) => {
    if (error.status && error.code) {
      sendError(res, error.status, error.code, error.message, error.details);
      return;
    }
    sendError(res, 500, "INTERNAL_ERROR", "Unexpected server error");
  });
  return app;
}

async function request(baseUrl, route, actor, body) {
  const response = await fetch(`${baseUrl}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(actor ? { "x-test-actor": actor } : {}) },
    body: JSON.stringify(body)
  });
  return { response, payload: await response.json() };
}

async function main() {
  const server = await new Promise((resolve) => {
    const listening = createApp().listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const input = { assetIds: ["asset-2", "asset-1"], question: "Compare the image hierarchy" };
    const unauthenticated = await request(baseUrl, "/api/direct-visual-analysis/quote", null, input);
    assert.equal(unauthenticated.response.status, 401, "quote requires a real authenticated user");
    assert.equal(calls.length, 0, "unauthenticated quote does not reach the service");

    const quote = await request(baseUrl, "/api/direct-visual-analysis/quote", "owner", input);
    assert.equal(quote.response.status, 200, "authenticated quote succeeds");
    assert.deepEqual(quote.payload.data.quote, {
      provider: "server-provider",
      model: "server-model",
      imageCount: 2,
      callCount: 1,
      maxEstimatedCost: 3.5
    }, "quote returns only its safe public fields");
    assert.equal(JSON.stringify(quote.payload).includes("provider-secret"), false, "quote never exposes raw provider output");
    assert.deepEqual(calls[0], {
      method: "quote",
      input: { ...input, actor: owner }
    }, "quote preserves asset order and takes its actor only from req.currentUser");

    const unconfirmed = await request(baseUrl, "/api/direct-visual-analysis/analyze", "owner", { ...input, confirm: "true" });
    assert.equal(unconfirmed.response.status, 400, "analyze requires literal confirmation");
    assert.equal(unconfirmed.payload.error.code, "CONFIRMATION_REQUIRED");
    assert.equal(calls.length, 1, "unconfirmed analysis does not reach the service");

    for (const [field, value] of Object.entries({
      provider: "attacker",
      model: "attacker-model",
      modelConfig: { apiKey: "client-secret" },
      storageKey: "private/reference.png",
      url: "https://private.invalid/image.png",
      rawImage: "data:image/png;base64,secret"
    })) {
      const rejected = await request(baseUrl, "/api/direct-visual-analysis/quote", "owner", { ...input, [field]: value });
      assert.equal(rejected.response.status, 400, `${field} is rejected`);
      assert.equal(rejected.payload.error.code, "VALIDATION_ERROR");
    }
    assert.equal(calls.length, 1, "rejected client-controlled provider and image fields do not reach the service");

    const rejectedAnalyzeFields = {
      actor: { id: "attacker", role: "admin" },
      provider: "attacker",
      model: "attacker-model",
      rawImage: "data:image/png;base64,secret",
      url: "https://private.invalid/image.png",
      imageUrl: "https://private.invalid/image.png",
      privateUrl: "https://private.invalid/image.png",
      storageKey: "private/reference.png",
      objectKey: "private/reference.png",
      accessKeyId: "AKIA_TEST_ONLY",
      apiKey: "client-secret"
    };
    for (const [field, value] of Object.entries(rejectedAnalyzeFields)) {
      const rejected = await request(baseUrl, "/api/direct-visual-analysis/analyze", "owner", { ...input, confirm: true, [field]: value });
      assert.equal(rejected.response.status, 400, `/analyze rejects client field ${field}`);
      assert.equal(rejected.payload.error.code, "VALIDATION_ERROR");
    }
    assert.equal(calls.length, 1, "rejected /analyze client fields never reach the service");

    const analyzed = await request(baseUrl, "/api/direct-visual-analysis/analyze", "owner", { ...input, confirm: true });
    assert.equal(analyzed.response.status, 200, "confirmed analysis succeeds");
    assert.deepEqual(analyzed.payload.data.analysis, { report: { summary: "Safe visual report" }, meta: { provider: "server-provider" } });
    assert.deepEqual(calls[1], {
      method: "analyze",
      input: { ...input, confirm: true, actor: owner }
    }, "confirmed analysis takes its actor only from req.currentUser");

    const providerFailure = await request(baseUrl, "/api/direct-visual-analysis/analyze", "owner", {
      ...input,
      question: "trigger-provider-error",
      confirm: true
    });
    assert.equal(providerFailure.response.status, 500, "service failure uses the existing error envelope");
    assert.deepEqual(providerFailure.payload, {
      success: false,
      data: null,
      error: { code: "INTERNAL_ERROR", message: "Unexpected server error" }
    });
    assert.equal(JSON.stringify(providerFailure.payload).includes("provider-secret"), false, "service failure never exposes raw provider output");

    console.log(JSON.stringify({ ok: true, cases: 11, rejectedAnalyzeFields: Object.keys(rejectedAnalyzeFields).length, serviceCalls: calls.length }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
