const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

async function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve({
      server,
      baseUrl: `http://127.0.0.1:${server.address().port}`
    }));
  });
}

async function request(baseUrl, pathname, options = {}) {
  const response = await fetch(`${baseUrl}${pathname}`, options);
  return { response, payload: await response.json() };
}

function loadImageModelCatalog() {
  const modulePath = require.resolve("../config/imageModelCatalog");
  delete require.cache[modulePath];
  return require("../config/imageModelCatalog");
}

function verifyCatalog() {
  const {
    DEFAULT_IMAGE_MODEL_ID,
    LEGACY_SUITE_IMAGE_MODEL_IDS,
    assertSelectableImageModel,
    listPublicImageModels
  } = require("../config/imageModelCatalog");
  const gemini = "gemini-3-pro-image-preview-official";
  const gpt = "gpt-image-2";
  const tosGpt = "tos:gpt-image-2";
  const tosGptFlare = "tos:gpt-image-2.5-flare";

  assert.deepEqual([...LEGACY_SUITE_IMAGE_MODEL_IDS], [gpt, "gpt-image-2.5-flare", tosGpt, tosGptFlare],
    "legacy Prompt suites accept the reviewed GPT Image 2 family routes");
  assert.equal(LEGACY_SUITE_IMAGE_MODEL_IDS.includes(gemini), false,
    "legacy Prompt suites keep rejecting Nano Banana, whose request contract differs");

  assert.equal(DEFAULT_IMAGE_MODEL_ID, tosGptFlare, "TOS GPT Image 2.5 Flare is the system default when tos.run is configured");
  assert.deepEqual(listPublicImageModels(), [
    { id: gemini, label: "Nano Banana Pro", provider: "apimart", supportsTransparentBackground: false },
    { id: gpt, label: "GPT Image 2", provider: "apimart", supportsTransparentBackground: true },
    { id: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare", provider: "apimart", supportsTransparentBackground: true },
    { id: "tos:gpt-image-2", label: "GPT Image 2 · tos.run", provider: "tos", supportsTransparentBackground: true },
    { id: tosGptFlare, label: "GPT Image 2.5 Flare · tos.run", provider: "tos", supportsTransparentBackground: true },
    { id: "tos:gemini-3.1-flash-image", label: "Nano Banana 2 · tos.run", provider: "tos", supportsTransparentBackground: false },
    { id: "tos:gemini-3-pro-image", label: "Nano Banana Pro · tos.run", provider: "tos", supportsTransparentBackground: false },
    { id: "tos:gemini-3.1-flash-lite-image", label: "Nano Banana 2 Lite · tos.run", provider: "tos", supportsTransparentBackground: false }
  ], "the public catalog adds tos.run without changing the existing APIMart choices");
  assert.deepEqual(Object.keys(listPublicImageModels()[0]).sort(), ["id", "label", "provider", "supportsTransparentBackground"]);
  assert.equal(assertSelectableImageModel({ provider: "apimart", model: gpt }).id, gpt);
  assert.equal(assertSelectableImageModel({ provider: "apimart", model: "gpt-image-2.5-flare" }).label, "GPT Image 2.5 Flare");
  assert.equal(assertSelectableImageModel({ provider: "tos", model: "tos:gpt-image-2" }).provider, "tos");
  assert.equal(assertSelectableImageModel({ provider: "tos", model: tosGptFlare }).provider, "tos");
  assert.throws(
    () => assertSelectableImageModel({ provider: "apimart", model: gemini, background: "transparent" }),
    (error) => error.status === 400 && error.code === "IMAGE_MODEL_OPTION_UNSUPPORTED",
    "unsupported models reject transparent background requests"
  );
  assert.equal(
    assertSelectableImageModel({ provider: "apimart", model: gpt, background: "transparent" }).supportsTransparentBackground,
    true,
    "GPT Image accepts transparent background requests"
  );
  assert.throws(
    () => assertSelectableImageModel({ provider: "openai", model: gpt }),
    (error) => error.status === 400 && error.code === "VALIDATION_ERROR",
    "a forged provider is rejected"
  );
  assert.throws(
    () => assertSelectableImageModel({ provider: "apimart", model: "not-an-image-model" }),
    (error) => error.status === 400 && error.code === "VALIDATION_ERROR",
    "an unknown model is rejected"
  );
  assert.throws(
    () => assertSelectableImageModel({
      provider: "apimart",
      model: gpt,
      pipelineVersion: "identity_creative_v1"
    }),
    (error) => error.status === 409 && error.code === "IMAGE_MODEL_WORKFLOW_UNSUPPORTED",
    "identity creative remains locked to Gemini"
  );
}

async function verifyPreferences() {
  const preferenceService = require("../services/imageModelPreferenceService");
  const { readDatabase, writeDatabase } = require("../repositories/storageRepository");
  const { publicUser } = require("../services/authService");
  const actor = { id: "designer-image-model", role: "designer" };
  const gpt = "gpt-image-2";
  const tosGpt = "tos:gpt-image-2";
  const tosGptFlare = "tos:gpt-image-2.5-flare";
  await writeDatabase({
    users: [{
      ...actor,
      name: "Image Model Designer",
      email: "designer@example.test",
      passwordHash: "private-password-hash",
      status: "active",
      preferences: { locale: "zh-CN", imageModelId: "gemini-3-pro-image-preview-official" }
    }]
  });

  assert.deepEqual(
    await preferenceService.getImageModelPreferences(actor),
    { defaultModelId: "gemini-3-pro-image-preview-official" }
  );
  assert.deepEqual(await preferenceService.updateImageModelPreferences(actor, { defaultModelId: gpt }), { defaultModelId: gpt });
  assert.deepEqual(await preferenceService.getImageModelPreferences(actor), { defaultModelId: gpt });
  assert.deepEqual(await preferenceService.updateImageModelPreferences(actor, { defaultModelId: tosGpt }), { defaultModelId: tosGpt });
  assert.deepEqual(await preferenceService.getImageModelPreferences(actor), { defaultModelId: tosGpt });
  await preferenceService.updateImageModelPreferences(actor, { defaultModelId: gpt });
  for (const defaultModelId of [undefined, "", null, false, 0]) {
    await assert.rejects(
      () => preferenceService.updateImageModelPreferences(actor, { defaultModelId }),
      (error) => error.status === 400 && error.code === "VALIDATION_ERROR",
      "a preference write requires a non-empty defaultModelId"
    );
  }
  const storedUser = (await readDatabase()).users[0];
  assert.deepEqual(storedUser.preferences, { locale: "zh-CN", imageModelId: gpt }, "the selected model preserves unrelated preferences");
  assert.deepEqual(publicUser(storedUser).preferences, { imageModelId: gpt }, "public users expose only the selected model preference");
  assert.equal(JSON.stringify(publicUser(storedUser)).includes("private-password-hash"), false, "public users omit private fields");
  await writeDatabase({ users: [{ ...storedUser, preferences: { ...storedUser.preferences, imageModelId: "retired-model" } }] });
  assert.deepEqual(
    await preferenceService.getImageModelPreferences(actor),
    { defaultModelId: tosGptFlare },
    "a stale stored preference falls back without breaking catalog reads"
  );
  await assert.rejects(
    () => preferenceService.updateImageModelPreferences({ ...actor, isLocalDemo: true }, { defaultModelId: gpt }),
    (error) => error.status === 401 && error.code === "AUTH_REQUIRED",
    "local demo actors cannot persist a server preference"
  );
}

async function verifyHttp() {
  const imageModelRoutes = require("../routes/imageModels");
  const { sendError } = require("../utils/response");
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.currentUser = req.get("X-Test-Actor") === "designer"
      ? { id: "designer-image-model", role: "designer" }
      : { id: "local-user", role: "admin", isLocalDemo: true };
    next();
  });
  app.use("/api", imageModelRoutes);
  app.use((error, _req, res, _next) => {
    sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message, error.details);
  });
  const { server, baseUrl } = await listen(app);
  try {
    const catalog = await request(baseUrl, "/api/image-models");
    assert.equal(catalog.response.status, 200, "local demo users can read the catalog");
    assert.deepEqual(catalog.payload.data, {
      models: [
        { id: "gemini-3-pro-image-preview-official", label: "Nano Banana Pro", provider: "apimart", supportsTransparentBackground: false },
        { id: "gpt-image-2", label: "GPT Image 2", provider: "apimart", supportsTransparentBackground: true },
        { id: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare", provider: "apimart", supportsTransparentBackground: true },
        { id: "tos:gpt-image-2", label: "GPT Image 2 · tos.run", provider: "tos", supportsTransparentBackground: true },
        { id: "tos:gpt-image-2.5-flare", label: "GPT Image 2.5 Flare · tos.run", provider: "tos", supportsTransparentBackground: true },
        { id: "tos:gemini-3.1-flash-image", label: "Nano Banana 2 · tos.run", provider: "tos", supportsTransparentBackground: false },
        { id: "tos:gemini-3-pro-image", label: "Nano Banana Pro · tos.run", provider: "tos", supportsTransparentBackground: false },
        { id: "tos:gemini-3.1-flash-lite-image", label: "Nano Banana 2 Lite · tos.run", provider: "tos", supportsTransparentBackground: false }
      ],
      defaultModelId: "tos:gpt-image-2.5-flare"
    });
    const invalid = await request(baseUrl, "/api/image-model-preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Test-Actor": "designer" },
      body: JSON.stringify({ defaultModelId: "not-an-image-model" })
    });
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.payload.error.code, "VALIDATION_ERROR", "invalid preference IDs return validation errors");
    for (const defaultModelId of [undefined, "", null, false, 0]) {
      const malformed = await request(baseUrl, "/api/image-model-preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Test-Actor": "designer" },
        body: JSON.stringify({ defaultModelId })
      });
      assert.equal(malformed.response.status, 400, "preference writes require a non-empty defaultModelId");
      assert.equal(malformed.payload.error.code, "VALIDATION_ERROR");
    }
    const saved = await request(baseUrl, "/api/image-model-preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Test-Actor": "designer" },
      body: JSON.stringify({ defaultModelId: "gemini-3-pro-image-preview-official" })
    });
    assert.equal(saved.response.status, 200, "authenticated users persist model preferences");
    const unauthenticated = await request(baseUrl, "/api/image-model-preferences", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ defaultModelId: "gpt-image-2" })
    });
    assert.equal(unauthenticated.response.status, 401);
    assert.equal(unauthenticated.payload.error.code, "AUTH_REQUIRED", "local demo writes require authentication");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function verifyServerPreflight() {
  const origin = "https://image-model-selection.example.test";
  process.env.NODE_ENV = "development";
  process.env.ALLOWED_ORIGINS = origin;
  process.env.AUTH_REQUIRED = "false";
  process.env.SESSION_SECRET = "image-model-selection-preflight-secret";
  process.env.VISUAL_PILOT_APPROVAL_KEY_ID = "image-model-selection-preflight";
  process.env.VISUAL_PILOT_APPROVAL_SECRET = "image-model-selection-preflight-secret";
  require("../config/validateRuntimeConfig").assertRuntimeConfig = () => ({ warnings: [] });
  const session = require("express-session");
  require("../repositories/postgresRepository").getPool = () => ({ query: async () => ({ rows: [] }) });
  require("../repositories/storageRepository").ensureDatabase = async () => ({});
  require("../services/authService").ensureDefaultUser = async () => ({});
  require("../services/sessionService").createSessionStore = () => new session.MemoryStore();
  require("../services/generationRunner").recoverInterruptedJobs = async () => [];
  require("../services/imageProcessingRunner").recoverInterruptedJobs = async () => [];
  require("../services/developmentVisualPrefillRunner").developmentVisualPrefillRunner.recoverInterruptedBatches = async () => [];
  require("../services/visualResearchRunner").recoverInterruptedRuns = async () => [];
  const { app, ready } = require("../index");
  await ready;
  const { server, baseUrl } = await listen(app);
  try {
    const response = await fetch(`${baseUrl}/api/image-model-preferences`, {
      method: "OPTIONS",
      headers: {
        Origin: origin,
        "Access-Control-Request-Method": "PUT",
        "Access-Control-Request-Headers": "Content-Type"
      }
    });
    assert.equal(response.status, 204, "the image-model preference preflight succeeds");
    assert.match(response.headers.get("access-control-allow-methods") || "", /(^|,)PUT(,|$)/, "the CORS preflight permits PUT");
    assert.equal(response.headers.get("access-control-allow-origin"), origin, "the CORS preflight allows the configured origin");
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-image-model-selection-"));
  process.env.STORAGE_DRIVER = "json";
  delete process.env.TOS_API_KEY;
  assert.equal(
    loadImageModelCatalog().DEFAULT_IMAGE_MODEL_ID,
    "gpt-image-2",
    "APIMart GPT Image 2 remains the safe default when tos.run is not configured"
  );
  process.env.TOS_API_KEY = "image-model-selection-contract-key";
  loadImageModelCatalog();
  verifyCatalog();
  await verifyPreferences();
  await verifyHttp();
  await verifyServerPreflight();
  console.log(JSON.stringify({ ok: true, cases: 23, providerCalls: 0 }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
