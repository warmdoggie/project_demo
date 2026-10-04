const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
require("../config/env");
const { createTemporaryPostgresDatabase, endPostgresPoolFully } = require("./postgresTestDatabase");

async function main() {
  const testDatabase = await createTemporaryPostgresDatabase(process.env.DATABASE_URL, "frame_precision_http");
  process.env.NODE_ENV = "development";
  process.env.STORAGE_DRIVER = "postgres";
  process.env.DATABASE_URL = testDatabase.connectionString;
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-precision-http-"));
  process.env.AUTH_REQUIRED = "true";
  process.env.SESSION_SECRET = "precision-http-session-secret";
  process.env.FIDELITY_VERIFICATION_ENABLED = "true";
  process.env.APIMART_EXACT_EDIT_ENABLED = "true";
  process.env.APIMART_API_KEY = "precision-http-test-key";
  process.env.APIMART_BASE_URL = "https://example.invalid/v1";
  process.env.APIMART_IMAGE_MODEL = "wan2.7-image";
  process.env.DEFAULT_ADMIN_EMAIL = "precision-http-admin@example.com";
  process.env.DEFAULT_ADMIN_PASSWORD = "PrecisionHttpPassword-2026!";
  process.env.DEFAULT_ADMIN_NAME = "Precision HTTP Admin";
  // Keep a local .env from overriding the Provider selected by each test request.
  process.env.AI_PROVIDER = "";
  process.env.PROMPT_PIPELINE_DEFAULT = "legacy_v5";
  process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";

  const apimartProvider = require("../providers/apimartProvider");
const mockProvider = require("./testImageGenerationFixture");
  apimartProvider.generate = mockProvider.generate;

  const { app, ready } = require("../index");
  await ready;
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let cookie = "";
  async function request(route, method = "GET", body) {
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(cookie ? { Cookie: cookie } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    return { status: response.status, headers: response.headers, body: await response.json() };
  }
  async function waitForJob(jobId) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const detail = await request(`/api/generation-jobs/${jobId}`);
      if (["succeeded", "partial_failed", "failed"].includes(detail.body.data.job.status)) return detail;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Generation job ${jobId} did not finish`);
  }

  try {
    const login = await request("/api/auth/login", "POST", {
      email: process.env.DEFAULT_ADMIN_EMAIL,
      password: process.env.DEFAULT_ADMIN_PASSWORD
    });
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie")?.split(";")[0] || "";
    const adminCookie = cookie;
    const actor = { id: login.body.data.user.id, role: login.body.data.user.role };

    const precisionRoles = ["operator", "designer", "reviewer"];
    for (const role of precisionRoles) {
      const password = `Precision${role}Password-2026!`;
      const createdUser = await request("/api/auth/users", "POST", {
        name: `Precision ${role}`,
        email: `precision-${role}@example.com`,
        password,
        role
      });
      assert.equal(createdUser.status, 201);
    }
    for (const role of precisionRoles) {
      const password = `Precision${role}Password-2026!`;
      cookie = "";
      const roleLogin = await request("/api/auth/login", "POST", {
        email: `precision-${role}@example.com`,
        password
      });
      assert.equal(roleLogin.status, 200);
      cookie = roleLogin.headers.get("set-cookie")?.split(";")[0] || "";
      const authorizedRoute = await request("/api/precision-items/missing/exact-edits", "POST", {});
      assert.equal(authorizedRoute.status, 404, `${role} must pass the exact-edit role gate`);
      assert.equal(authorizedRoute.body.error.code, "NOT_FOUND");
      const authorizedSourceRoute = await request("/api/precision-items/missing/source-versions", "POST", {});
      assert.equal(authorizedSourceRoute.status, 404, `${role} must pass the source-version role gate required before exact edit`);
      assert.equal(authorizedSourceRoute.body.error.code, "NOT_FOUND");
      cookie = adminCookie;
    }
    cookie = "";
    const unauthenticatedRoute = await request("/api/precision-items/missing/exact-edits", "POST", {});
    assert.equal(unauthenticatedRoute.status, 401, "Unauthenticated visitors remain blocked from exact edit");
    assert.equal(unauthenticatedRoute.body.error.code, "UNAUTHORIZED");
    cookie = adminCookie;

    const createdTask = await request("/api/tasks", "POST", {
      title: "Precision HTTP task", workflowType: "precision", imageTypes: ["main"],
      brief: { layoutRequirement: "exact", outputSize: "1500x1500" }
    });
    assert.equal(createdTask.status, 201);
    const taskId = createdTask.body.data.task.id;

    const createdItem = await request(`/api/tasks/${taskId}/precision-items`, "POST", {
      title: "Apple replacement", imageType: "main", outputSize: "1500x1500",
      productionGoal: "Replace only the apple", operationType: "object_replacement"
    });
    assert.equal(createdItem.status, 201);
    const itemId = createdItem.body.data.item.id;

    const referenceAssetService = require("../services/referenceAssetService");
    const pngFixture = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const uploadsDir = path.join(process.env.STORAGE_DIR, "uploads");
    await fs.mkdir(uploadsDir, { recursive: true });
    await fs.writeFile(path.join(uploadsDir, "library-source.png"), pngFixture);
    const librarySource = await referenceAssetService.createReferenceAsset({
      fileName: "library-source.png",
      mimeType: "image/png",
      size: 20,
      url: "/uploads/library-source.png",
      thumbnailUrl: "/uploads/library-source.png",
      createdBy: "designer-http"
    }, { actor });
    const reusedSource = await request(`/api/tasks/${taskId}/assets/from-reference-library`, "POST", {
      referenceAssetIds: [librarySource.id],
      type: "source_image",
      metadata: { precisionItemId: itemId },
      selectionMode: "single"
    });
    assert.equal(reusedSource.status, 201);
    assert.equal(reusedSource.body.data.assets[0].metadata.referenceAssetId, librarySource.id);
    assert.equal(reusedSource.body.data.assets[0].metadata.role, "source_image");

    const sourceForm = new FormData();
    sourceForm.append("files", new Blob([pngFixture], { type: "image/png" }), "source.png");
    sourceForm.append("type", "source_image");
    sourceForm.append("metadata", JSON.stringify({ precisionItemId: itemId }));
    const sourceResponse = await fetch(`${baseUrl}/api/tasks/${taskId}/assets/upload`, {
      method: "POST",
      headers: { Cookie: cookie },
      body: sourceForm
    });
    const source = { status: sourceResponse.status, body: await sourceResponse.json() };
    assert.equal(source.status, 201);
    assert.equal(source.body.data.asset.metadata.precisionItemId, itemId);
    const sourceAssetId = source.body.data.asset.id;
    const sourceVersion = await request(`/api/precision-items/${itemId}/source-versions`, "POST", {
      assetId: sourceAssetId, title: "External V1"
    });
    assert.equal(sourceVersion.status, 201);

    delete process.env.APIMART_EXACT_EDIT_ENABLED;
    const unsupported = await request(`/api/precision-items/${itemId}/exact-edits`, "POST", {
      sourceImageId: sourceAssetId, instruction: "只修改苹果",
      lockedElements: ["模特", "背景"], allowedChanges: ["苹果"],
      modelConfig: { provider: "apimart" }
    });
    assert.equal(unsupported.status, 409);
    assert.equal(unsupported.body.error.code, "PROVIDER_CAPABILITY_UNSUPPORTED");
    process.env.APIMART_EXACT_EDIT_ENABLED = "true";

    await fs.writeFile(path.join(uploadsDir, "exact-apple.png"), pngFixture);
    const replacement = await request(`/api/tasks/${taskId}/assets`, "POST", {
      type: "replacement_reference", fileName: "exact-apple.png", url: "/uploads/exact-apple.png",
      metadata: { precisionItemId: itemId }
    });
    assert.equal(replacement.status, 201);
    const replacementAssetId = replacement.body.data.asset.id;

    const exactEdit = await request(`/api/precision-items/${itemId}/exact-edits`, "POST", {
      sourceImageId: sourceAssetId,
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" },
      replacementReferenceIds: [replacementAssetId],
      instruction: "只把模特手中的苹果替换为指定参照苹果，其余完全不变",
      editRegion: { x: 0.55, y: 0.35, width: 0.25, height: 0.3 },
      lockedElements: ["模特身份", "脸部", "手势", "背景", "构图", "文案"],
      allowedChanges: ["手中的苹果", "苹果边缘光影"]
    });
    assert.equal(exactEdit.status, 202);
    assert.equal(exactEdit.body.data.job.modelConfig.provider, "apimart");
    assert.equal(exactEdit.body.data.job.modelConfig.model, "wan2.7-image",
      "Strict exact edit ignores unverified selectable overrides and uses the verified deployment model");
    const completedJob = await waitForJob(exactEdit.body.data.job.id);
    assert.equal(completedJob.body.data.job.status, "succeeded");
    const exactVersion = completedJob.body.data.versions[0];
    assert.equal(exactVersion.verificationStatus, "passed");

    const exactReview = await request(`/api/versions/${exactVersion.id}/reviews`, "POST", {
      decision: "approve", note: "指定苹果一致，其余区域保持"
    });
    assert.equal(exactReview.status, 201);

    const manualAsset = await request(`/api/tasks/${taskId}/assets`, "POST", {
      type: "manual_delivery", fileName: "manual-final.png", url: "/uploads/manual-final.png",
      metadata: { precisionItemId: itemId }
    });
    assert.equal(manualAsset.status, 201);
    const manualVersion = await request(`/api/precision-items/${itemId}/manual-versions`, "POST", {
      assetId: manualAsset.body.data.asset.id,
      parentVersionId: exactVersion.id,
      title: "人工精修交付 V3"
    });
    assert.equal(manualVersion.status, 201);
    assert.equal(manualVersion.body.data.version.parentVersionId, exactVersion.id);

    const manualReview = await request(`/api/versions/${manualVersion.body.data.version.id}/reviews`, "POST", {
      decision: "approve", note: "人工稿逐项审核通过"
    });
    assert.equal(manualReview.status, 201);

    const feedback = await request(`/api/precision-items/${itemId}/performance-feedback`, "POST", {
      versionId: manualVersion.body.data.version.id,
      clickRate: 0.021,
      conversionRate: 0.004,
      conclusion: "点击率偏低，换排版表达",
      action: "change_expression"
    });
    assert.equal(feedback.status, 201);
    assert.equal(feedback.body.data.branch.sourceItemId, itemId);

    const workspace = await request(`/api/tasks/${taskId}/precision-workspace`);
    assert.equal(workspace.status, 200);
    assert.equal(workspace.body.data.items.length, 2);
    assert.equal(workspace.body.data.versions.length, 3);
    assert.equal(workspace.body.data.operations.length, 1);
    assert.equal(workspace.body.data.reviews.length, 2);
    assert.equal(workspace.body.data.feedback.length, 1);
    assert.ok(workspace.body.data.versions.some((version) => version.id === sourceVersion.body.data.version.id));
    assert.ok(workspace.body.data.versions.some((version) => version.id === exactVersion.id));
    assert.equal(workspace.body.data.items.find((item) => item.id === itemId).adoptedVersionId, manualVersion.body.data.version.id);

    const { readDatabase } = require("../repositories/storageRepository");
    const database = await readDatabase();
    for (const action of [
      "precision_item.created", "precision.source_version_created", "precision_operation.queued",
      "precision.manual_version_created", "review.created", "precision.expression_branch_created"
    ]) {
      assert.ok(database.auditLogs.some((entry) => entry.action === action), `Missing audit action: ${action}`);
    }

    console.log(JSON.stringify({ ok: true, cases: 51, storageDir: process.env.STORAGE_DIR }, null, 2));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    const postgresRepository = require("../repositories/postgresRepository");
    await endPostgresPoolFully(postgresRepository.getPool());
    await testDatabase.cleanup();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
