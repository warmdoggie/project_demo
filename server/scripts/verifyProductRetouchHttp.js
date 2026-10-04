const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64"
);

process.env.STORAGE_DRIVER = "json";
process.env.STORAGE_DIR = awaitTempDir();
process.env.NODE_ENV = "development";
process.env.AUTH_REQUIRED = "false";
process.env.VISUAL_ANALYZER_PROVIDER = "mock";
process.env.CREATIVE_PLANNER_PROVIDER = "mock";
process.env.COPY_AGENT_PROVIDER = "mock";
process.env.AI_PROVIDER = "apimart";
process.env.FIDELITY_PROVIDER = "mock";
process.env.SESSION_SECRET = "product-retouch-http-secret";
process.env.DEFAULT_ADMIN_EMAIL = "retouch-admin@example.com";
process.env.DEFAULT_ADMIN_PASSWORD = "RetouchAdminPassword-2026!";
process.env.DEFAULT_ADMIN_NAME = "Retouch Admin";

function awaitTempDir() {
  return path.join(os.tmpdir(), `frame-product-retouch-http-${process.pid}-${Date.now()}`);
}

async function request(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, options);
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

function retouchPayload(assetId, overrides = {}) {
  return {
    assistSkill: "product-image-retouching",
    outputMode: "prompt_only",
    retouch: {
      taskType: "white_background_single",
      inputAssets: [{ assetId, role: "product_identity", order: 0 }],
      ...overrides
    },
    productFacts: { productName: "Shared Library Product" }
  };
}

async function uploadReference(baseUrl, fileName, cookie) {
  const form = new FormData();
  form.append("files", new Blob([ONE_PIXEL_PNG], { type: "image/png" }), fileName);
  return request(baseUrl, "/api/reference-assets/upload", {
    method: "POST",
    headers: cookie ? { Cookie: cookie } : undefined,
    body: form
  });
}

async function login(baseUrl, email, password) {
  const result = await request(baseUrl, "/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password })
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.payload));
  return result.response.headers.get("set-cookie")?.split(";")[0];
}

async function verify() {
  await fs.mkdir(process.env.STORAGE_DIR, { recursive: true });
  const express = require("express");
  const session = require("express-session");
  const authRoutes = require("../routes/auth");
  const referenceAssetRoutes = require("../routes/referenceAssets");
  const singlePromptDraftRoutes = require("../routes/singlePromptDrafts");
  const { attachCurrentUser } = require("../middleware/auth");
  const { sendError } = require("../utils/response");
  const { ensureDatabase } = require("../repositories/storageRepository");
  const { ensureDefaultUser } = require("../services/authService");
  await ensureDatabase();
  await ensureDefaultUser();

  const app = express();
  app.use(express.json());
  app.use(session({
    name: "frame.sid",
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false
  }));
  app.use(attachCurrentUser);
  app.use("/api/auth", authRoutes);
  app.use("/api/reference-assets", referenceAssetRoutes);
  app.use("/api", singlePromptDraftRoutes);
  app.use((error, req, res, next) => {
    sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message);
  });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const localUpload = await uploadReference(baseUrl, "local-product.png");
    assert.equal(localUpload.response.status, 201, JSON.stringify(localUpload.payload));
    const localReference = localUpload.payload.data.assets[0];
    assert.equal("type" in localReference, false, "Reference library records use the real schema without type");

    const localDraft = await request(baseUrl, "/api/single-prompt-drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(retouchPayload(localReference.id))
    });
    assert.equal(localDraft.response.status, 201, JSON.stringify(localDraft.payload));
    assert.equal(localDraft.payload.data.requiresHumanReview, false);

    const untrustedRepair = await request(baseUrl, "/api/single-prompt-drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(retouchPayload(localReference.id, {
        taskType: "commercial_retouch_general",
        repairMissingStructure: true,
        verifiedRepairAssetIds: [localReference.id]
      }))
    });
    assert.equal(untrustedRepair.response.status, 400);
    assert.equal(untrustedRepair.payload.error.code, "VALIDATION_ERROR");

    process.env.AUTH_REQUIRED = "true";
    const adminCookie = await login(
      baseUrl,
      process.env.DEFAULT_ADMIN_EMAIL,
      process.env.DEFAULT_ADMIN_PASSWORD
    );
    const authenticatedUpload = await uploadReference(baseUrl, "admin-product.png", adminCookie);
    assert.equal(authenticatedUpload.response.status, 201, JSON.stringify(authenticatedUpload.payload));
    const authenticatedReference = authenticatedUpload.payload.data.assets[0];

    const designerEmail = "retouch-designer@example.com";
    const designerPassword = "RetouchDesignerPassword-2026!";
    const createdDesigner = await request(baseUrl, "/api/auth/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({
        email: designerEmail,
        password: designerPassword,
        name: "Retouch Designer",
        role: "designer"
      })
    });
    assert.equal(createdDesigner.response.status, 201, JSON.stringify(createdDesigner.payload));
    const designerCookie = await login(baseUrl, designerEmail, designerPassword);

    const authenticatedDraft = await request(baseUrl, "/api/single-prompt-drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: designerCookie },
      body: JSON.stringify(retouchPayload(authenticatedReference.id))
    });
    assert.equal(authenticatedDraft.response.status, 201, JSON.stringify(authenticatedDraft.payload));
    assert.equal(authenticatedDraft.payload.data.requiresHumanReview, false);

    const missingDraft = await request(baseUrl, "/api/single-prompt-drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: designerCookie },
      body: JSON.stringify(retouchPayload("missing-reference"))
    });
    assert.equal(missingDraft.response.status, 404);
    assert.equal(missingDraft.payload.error.code, "NOT_FOUND");

    console.log(JSON.stringify({ ok: true, cases: 8 }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

verify().catch((error) => {
  console.error(error);
  process.exit(1);
});
