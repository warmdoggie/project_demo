const assert = require("assert/strict");
const bcrypt = require("bcryptjs");
const express = require("express");
const session = require("express-session");
const {
  baseWorkspaceDatabase,
  clone,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

process.env.AUTH_REQUIRED = "true";
process.env.NODE_ENV = "test";
process.env.OBJECT_STORAGE_DRIVER = "local";
process.env.STORAGE_DRIVER = "postgres";
process.env.SESSION_SECRET = "workspace-isolation-http-session-secret";

const TEST_PASSWORD = "WorkspaceIsolation-2026!";
const BUSINESS_COLLECTIONS = [
  "tasks", "referenceAssets", "assets", "generationJobs", "generatedVersions",
  "precisionItems", "precisionOperations", "verificationReports"
];

function workspaceDatabase() {
  const db = baseWorkspaceDatabase();
  const passwordHash = bcrypt.hashSync(TEST_PASSWORD, 4);
  db.users = db.users.map((user) => ({ ...user, passwordHash }));
  db.tasks = db.tasks.map((task) => ({
    ...task,
    workflowType: "precision",
    imageTypes: ["main"],
    productName: `${task.title} Product`,
    status: "generated"
  }));
  db.referenceAssets = db.referenceAssets.map((asset) => ({
    ...asset,
    storageType: "oss",
    bucket: "heci-002",
    objectKey: `frame/reference-assets/${asset.id}/source.png`,
    url: `/api/stored-objects/reference-assets/${asset.id}`
  }));
  db.assets = [
    { id: "asset_a", taskId: "task_a", type: "product_standard", fileName: "a.png", storageType: "oss", bucket: "heci-002", objectKey: "frame/tasks/task_a/sources/asset_a.png", url: "/api/stored-objects/assets/asset_a", createdAt: "2026-08-01T01:00:00.000Z" },
    { id: "asset_b", taskId: "task_b", type: "product_standard", fileName: "b.png", storageType: "oss", bucket: "heci-002", objectKey: "frame/tasks/task_b/sources/asset_b.png", url: "/api/stored-objects/assets/asset_b", createdAt: "2026-08-01T02:00:00.000Z" }
  ];
  db.generationJobs = [
    { id: "job_a", taskId: "task_a", createdBy: "user_a", status: "failed", requestedCount: 1, slots: [{ id: "slot_a", index: 0, status: "failed", versionId: "version_a", assetId: "asset_a" }], createdAt: "2026-08-01T01:00:00.000Z" },
    { id: "job_b", taskId: "task_b", createdBy: "user_b", status: "failed", requestedCount: 1, slots: [{ id: "slot_b", index: 0, status: "failed", versionId: "version_b", assetId: "asset_b" }], createdAt: "2026-08-01T02:00:00.000Z" }
  ];
  db.generatedVersions = [
    { id: "version_a", taskId: "task_a", jobId: "job_a", slotId: "slot_a", assetId: "asset_a", imageType: "main", status: "generated", verificationStatus: "passed", isSaved: true, isSelected: false, versionNumber: 1, createdAt: "2026-08-01T01:00:00.000Z" },
    { id: "version_b", taskId: "task_b", jobId: "job_b", slotId: "slot_b", assetId: "asset_b", imageType: "main", status: "generated", verificationStatus: "passed", isSaved: true, isSelected: false, versionNumber: 1, createdAt: "2026-08-01T02:00:00.000Z" }
  ];
  db.promptOptimizationPlans = [{
    id: "plan_owned_stale",
    taskId: "task_a",
    factsSnapshot: { productName: "Stale Product" },
    updatedAt: "2026-07-31T23:00:00.000Z"
  }, {
    id: "plan_owned_suite",
    taskId: "task_a",
    factsSnapshot: { productName: "Owned Product" },
    updatedAt: "2026-08-01T01:00:00.000Z"
  }];
  db.promptOptimizationItems = [{
    id: "item_owned_hero",
    taskId: "task_a",
    planId: "plan_owned_suite",
    slotInstanceId: "latest_slot_02",
    slotType: "hero",
    slotIndex: 2
  }, {
    id: "item_owned_detail",
    taskId: "task_a",
    planId: "plan_owned_suite",
    slotInstanceId: "latest_slot_01",
    slotType: "product_detail",
    slotIndex: 1
  }, {
    id: "item_owned_stale",
    taskId: "task_a",
    planId: "plan_owned_stale",
    slotInstanceId: "stale_slot_01",
    slotType: "comparison",
    slotIndex: 1
  }, {
    id: "item_cross_task_injection",
    taskId: "task_b",
    planId: "plan_owned_suite",
    slotInstanceId: "cross_task_slot",
    slotType: "usage_scene",
    slotIndex: 2
  }];
  db.precisionItems = [
    { id: "precision_item_a", taskId: "task_a", title: "A Precision", imageType: "main", status: "ready" },
    { id: "precision_item_b", taskId: "task_b", title: "B Precision", imageType: "main", status: "ready" }
  ];
  db.precisionOperations = [
    { id: "operation_a", taskId: "task_a", sourceImageId: "asset_a", replacementReferenceIds: [], lockedElements: [], allowedChanges: [] },
    { id: "operation_b", taskId: "task_b", sourceImageId: "asset_b", replacementReferenceIds: [], lockedElements: [], allowedChanges: [] }
  ];
  db.verificationReports = [
    { id: "report_a", versionId: "version_a", status: "passed", score: 1, checks: [] },
    { id: "report_b", versionId: "version_b", status: "passed", score: 1, checks: [] }
  ];
  return db;
}

function businessSnapshot(database) {
  return Object.fromEntries(BUSINESS_COLLECTIONS.map((name) => [name, clone(database.current[name])]));
}

function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

async function main() {
  const database = { current: workspaceDatabase() };
  const effects = { databaseWrites: 0, enqueueCalls: [], signedReads: [] };
  const restoreStorage = installStorageFixture(database);
  const storage = require("../repositories/storageRepository");
  const fixtureUpdate = storage.updateDatabase;
  storage.updateDatabase = async (updater) => {
    const result = await fixtureUpdate(updater);
    effects.databaseWrites += 1;
    return result;
  };

  const sessionService = require("../services/sessionService");
  const originalInvalidateUserSessions = sessionService.invalidateUserSessions;
  sessionService.invalidateUserSessions = async () => undefined;

  const generationRunner = require("../services/generationRunner");
  const originalEnqueueGenerationJob = generationRunner.enqueueGenerationJob;
  generationRunner.enqueueGenerationJob = (jobId) => {
    effects.enqueueCalls.push(jobId);
    return Promise.resolve();
  };

  const rejectWorkspaceIdentityOverride = require("../middleware/rejectWorkspaceIdentityOverride");
  const { attachCurrentUser, requireAuthAlways } = require("../middleware/auth");
  const authRoutes = require("../routes/auth");
  const auditLogRoutes = require("../routes/auditLogs");
  const assetRoutes = require("../routes/assets");
  const generationJobRoutes = require("../routes/generationJobs");
  const historyRoutes = require("../routes/history");
  const referenceAssetRoutes = require("../routes/referenceAssets");
  const precisionWorkflowRoutes = require("../routes/precisionWorkflows");
  const taskRoutes = require("../routes/tasks");
  const versionRoutes = require("../routes/versions");
  const verificationReportRoutes = require("../routes/verificationReports");
  const { createStoredObjectRouter } = require("../routes/storedObjects");
  const { sendError } = require("../utils/response");

  const app = express();
  app.use(express.json());
  app.use(session({
    name: "frame.sid",
    secret: process.env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: "lax" }
  }));
  app.use(attachCurrentUser);
  app.use("/api/auth", authRoutes);
  app.use("/api", requireAuthAlways);
  app.use("/api", rejectWorkspaceIdentityOverride);
  app.use("/api/stored-objects", createStoredObjectRouter({
    createSignedReadUrl: async ({ objectKey }) => {
      effects.signedReads.push(objectKey);
      return `https://signed.example/${objectKey}`;
    }
  }));
  app.use("/api/audit-logs", auditLogRoutes);
  app.use("/api/tasks", taskRoutes);
  app.use("/api/tasks/:taskId/assets", assetRoutes);
  app.use("/api/history", historyRoutes);
  app.use("/api/reference-assets", referenceAssetRoutes);
  app.use("/api", precisionWorkflowRoutes);
  app.use("/api/versions", versionRoutes);
  app.use("/api", verificationReportRoutes);
  app.use("/api", generationJobRoutes);
  app.use((req, res) => sendError(res, 404, "NOT_FOUND", `Route ${req.method} ${req.path} was not found`));
  app.use((error, _req, res, _next) => sendError(
    res,
    error.status || 500,
    error.code || "INTERNAL_ERROR",
    error.status && error.code ? error.message : "Unexpected server error",
    error.details
  ));

  const server = await listen(app);
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  let cases = 0;
  const verify = async (action) => {
    await action();
    cases += 1;
  };

  async function request(cookie, method, route, body) {
    const response = await fetch(`${baseUrl}${route}`, {
      method,
      redirect: "manual",
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" })
      },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const text = await response.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
    return { status: response.status, headers: response.headers, body: payload };
  }

  async function requestMultipart(cookie, route, fields) {
    const body = new FormData();
    for (const [key, value] of Object.entries(fields)) body.append(key, value);
    const response = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      redirect: "manual",
      headers: cookie ? { Cookie: cookie } : {},
      body
    });
    const text = await response.text();
    let payload = null;
    try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
    return { status: response.status, headers: response.headers, body: payload };
  }

  async function login(email) {
    const response = await request("", "POST", "/api/auth/login", { email, password: TEST_PASSWORD });
    assert.equal(response.status, 200, `Login failed for ${email}: ${JSON.stringify(response.body)}`);
    const cookie = response.headers.get("set-cookie")?.split(";")[0] || "";
    assert.match(cookie, /^frame\.sid=/);
    return {
      cookie,
      request: (method, route, body) => request(cookie, method, route, body)
    };
  }

  function expectError(response, status, code) {
    assert.equal(response.status, status, JSON.stringify(response.body));
    assert.equal(response.body?.error?.code, code, JSON.stringify(response.body));
  }

  async function rejectedWithoutSideEffects(client, method, route, body, status, code) {
    const beforeDatabase = clone(database.current);
    const beforeEffects = clone(effects);
    const response = await client.request(method, route, body);
    expectError(response, status, code);
    assert.deepEqual(database.current, beforeDatabase);
    assert.deepEqual(effects, beforeEffects);
  }

  async function rejectedIdentityOverride(client, method, route, body, fields, entityId) {
    const beforeBusiness = businessSnapshot(database);
    const writesBefore = effects.databaseWrites;
    const response = await client.request(method, route, body);
    expectError(response, 400, "WORKSPACE_IDENTITY_OVERRIDE_FORBIDDEN");
    assert.deepEqual(businessSnapshot(database), beforeBusiness);
    assert.equal(effects.databaseWrites, writesBefore + 1);
    const audit = database.current.auditLogs[0];
    assert.equal(audit.action, "workspace.identity_override_rejected");
    assert.deepEqual(audit.metadata, { fields, method });
    assert.equal(audit.entityId, entityId);
    for (const submittedValue of Object.values(body)) {
      if (typeof submittedValue === "string") assert.equal(JSON.stringify(audit).includes(submittedValue), false);
    }
  }

  async function verifyOrdinaryReads(client, ownSuffix, foreignSuffix) {
    await verify(async () => {
      const response = await client.request("GET", "/api/tasks");
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.data.tasks.map((task) => task.id), [`task_${ownSuffix}`]);
    });
    await verify(async () => expectError(await client.request("GET", `/api/tasks/task_${foreignSuffix}`), 404, "NOT_FOUND"));
    await verify(async () => expectError(await client.request("GET", `/api/tasks/task_${foreignSuffix}/assets`), 404, "NOT_FOUND"));
    await verify(async () => {
      const response = await client.request("GET", "/api/history");
      assert.equal(response.status, 200);
      assert.deepEqual([...new Set(response.body.data.items.map((item) => item.taskId))], [`task_${ownSuffix}`]);
    });
    await verify(async () => {
      const response = await client.request("GET", "/api/reference-assets");
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.data.assets.map((asset) => asset.id), [`reference_${ownSuffix}`]);
    });
    await verify(async () => expectError(await client.request("GET", `/api/generation-jobs/job_${foreignSuffix}`), 404, "NOT_FOUND"));
    await verify(async () => expectError(await client.request("GET", `/api/versions/version_${foreignSuffix}/verification-report`), 404, "NOT_FOUND"));
    await verify(async () => expectError(await client.request("GET", `/api/tasks/task_${foreignSuffix}/precision-workspace`), 404, "NOT_FOUND"));
    await verify(async () => {
      const signedBefore = effects.signedReads.length;
      expectError(await client.request("GET", `/api/stored-objects/assets/asset_${foreignSuffix}`), 404, "NOT_FOUND");
      assert.equal(effects.signedReads.length, signedBefore);
    });
  }

  const generationBody = (suffix) => ({
    imageType: "main",
    requestedCount: 1,
    inputAssetIds: [`asset_${suffix}`],
    prompt: { userPrompt: `Generate ${suffix.toUpperCase()}` },
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
  });

  try {
    await verify(async () => expectError(await request("", "GET", "/api/tasks"), 401, "UNAUTHORIZED"));
    const userA = await login("a@example.com");
    const userB = await login("b@example.com");
    const admin = await login("admin@example.com");
    cases += 3;

    await verify(async () => {
      const detail = await userA.request("GET", "/api/tasks/task_a");
      assert.equal(detail.status, 200);
      assert.equal(detail.body.data.promptOptimization.plan.id, "plan_owned_suite");
      assert.equal(detail.body.data.promptOptimization.plan.factsSnapshot.productName, "Owned Product");
      assert.equal(detail.body.data.promptOptimization.plan.identityPlanningLeaseMs,
        detail.body.data.identityPlanningLeaseMs,
        "Task detail exposes the exact identity planning lease with the restored Plan");
      assert.deepEqual(
        detail.body.data.promptOptimization.items.map((item) => item.id),
        ["item_owned_detail", "item_owned_hero"]
      );
      assert.deepEqual(
        detail.body.data.promptSuite.entries.map((entry) => entry.promptOptimizationItemId),
        ["item_owned_detail", "item_owned_hero"]
      );
    });

    await verifyOrdinaryReads(userA, "a", "b");
    await verifyOrdinaryReads(userB, "b", "a");

    await verify(async () => {
      const response = await admin.request("GET", "/api/tasks");
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.data.tasks.map((task) => task.id).sort(), ["task_a", "task_b", "task_legacy"]);
    });
    for (const route of [
      "/api/tasks/task_b",
      "/api/tasks/task_b/assets",
      "/api/generation-jobs/job_b",
      "/api/versions/version_b/verification-report",
      "/api/tasks/task_b/precision-workspace",
      "/api/tasks/task_legacy"
    ]) {
      await verify(async () => assert.equal((await admin.request("GET", route)).status, 200, route));
    }
    await verify(async () => {
      const response = await admin.request("GET", "/api/history");
      assert.equal(response.status, 200);
      assert.deepEqual([...new Set(response.body.data.items.map((item) => item.taskId))].sort(), ["task_a", "task_b"]);
    });
    await verify(async () => {
      const response = await admin.request("GET", "/api/reference-assets");
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.data.assets.map((asset) => asset.id).sort(), ["reference_a", "reference_b", "reference_legacy"]);
    });
    await verify(async () => {
      const response = await admin.request("GET", "/api/stored-objects/assets/asset_b");
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), "https://signed.example/frame/tasks/task_b/sources/asset_b.png");
    });

    for (const [client, suffix, status, code] of [
      [userA, "b", 404, "NOT_FOUND"],
      [userB, "a", 404, "NOT_FOUND"],
      [admin, "b", 403, "READ_ONLY_ADMIN_ACCESS"]
    ]) {
      await verify(() => rejectedWithoutSideEffects(client, "POST", `/api/tasks/task_${suffix}/generation-jobs`, generationBody(suffix), status, code));
      await verify(() => rejectedWithoutSideEffects(client, "POST", `/api/generation-jobs/job_${suffix}/slots/slot_${suffix}/retry`, {}, status, code));
      await verify(() => rejectedWithoutSideEffects(client, "DELETE", `/api/versions/version_${suffix}`, undefined, status, code));
    }
    await verify(() => rejectedWithoutSideEffects(userA, "PATCH", "/api/versions/selection", { versionIds: ["version_b"] }, 404, "NOT_FOUND"));
    await verify(() => rejectedWithoutSideEffects(admin, "PATCH", "/api/versions/selection", { versionIds: ["version_b"] }, 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(() => rejectedWithoutSideEffects(admin, "POST", "/api/tasks/task_legacy/generation-jobs", generationBody("a"), 403, "READ_ONLY_ADMIN_ACCESS"));

    await verify(() => rejectedIdentityOverride(userA, "POST", "/api/tasks", {
      title: "Forged owner",
      workflowType: "single",
      ownerUserId: "user_b",
      createdBy: "forged-secret"
    }, ["createdBy", "ownerUserId"], "/tasks"));
    await verify(() => rejectedIdentityOverride(
      userA,
      "PUT",
      "/api/tasks/task_a",
      { actorId: "forged-actor" },
      ["actorId"],
      "/tasks/task_a"
    ));
    await verify(() => rejectedIdentityOverride(
      userA,
      "PATCH",
      "/api/versions/selection",
      { versionIds: ["version_a"], reviewerId: "forged-reviewer" },
      ["reviewerId"],
      "/versions/selection"
    ));
    await verify(() => rejectedIdentityOverride(
      userA,
      "DELETE",
      "/api/versions/version_a",
      { deletedBy: "forged-deleter" },
      ["deletedBy"],
      "/versions/version_a"
    ));
    await verify(async () => {
      const beforeBusiness = businessSnapshot(database);
      const writesBefore = effects.databaseWrites;
      const response = await requestMultipart(userA.cookie, "/api/tasks/task_a/assets/upload", { createdBy: "user_b" });
      expectError(response, 400, "WORKSPACE_IDENTITY_OVERRIDE_FORBIDDEN");
      assert.deepEqual(businessSnapshot(database), beforeBusiness);
      assert.equal(effects.databaseWrites, writesBefore + 1);
      const audit = database.current.auditLogs[0];
      assert.deepEqual(audit.metadata, { fields: ["createdBy"], method: "POST" });
      assert.equal(JSON.stringify(audit).includes("user_b"), false);
    });

    await verify(async () => {
      const submission = {
        title: "Idempotent workspace task",
        workflowType: "suite",
        clientSubmissionId: "3d25f350-6c35-4f7f-9121-d8086909cc48"
      };
      const first = await userA.request("POST", "/api/tasks", submission);
      const duplicate = await userA.request("POST", "/api/tasks", submission);
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.equal(duplicate.status, 201, JSON.stringify(duplicate.body));
      assert.equal(duplicate.body.data.task.id, first.body.data.task.id);
      assert.equal(first.body.data.task.submissionStatus, "preparing");
      assert.equal(database.current.tasks.filter((task) => task.ownerUserId === "user_a" && task.clientSubmissionId === submission.clientSubmissionId).length, 1);
    });
    await verify(async () => {
      const response = await userB.request("POST", "/api/tasks", {
        title: "Other owner idempotent task",
        workflowType: "suite",
        clientSubmissionId: "3d25f350-6c35-4f7f-9121-d8086909cc48"
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.equal(response.body.data.task.ownerUserId, "user_b");
      assert.equal(database.current.tasks.filter((task) => task.clientSubmissionId === "3d25f350-6c35-4f7f-9121-d8086909cc48").length, 2);
    });
    await verify(async () => {
      const beforeDatabase = clone(database.current);
      const beforeEffects = clone(effects);
      const response = await userA.request("POST", "/api/tasks", {
        title: "Changed idempotent task",
        workflowType: "suite",
        clientSubmissionId: "3d25f350-6c35-4f7f-9121-d8086909cc48"
      });
      expectError(response, 409, "SUBMISSION_IDEMPOTENCY_CONFLICT");
      assert.deepEqual(database.current, beforeDatabase);
      assert.deepEqual(effects, beforeEffects, "a rejected conflict cannot enqueue generation work");
    });
    await verify(async () => {
      const response = await userA.request("POST", "/api/tasks", {
        title: "Malformed submission ID",
        workflowType: "suite",
        clientSubmissionId: "not-a-uuid"
      });
      expectError(response, 400, "VALIDATION_ERROR");
    });

    await verify(async () => {
      const writesBefore = effects.databaseWrites;
      const enqueueBefore = effects.enqueueCalls.length;
      const response = await userA.request("POST", "/api/tasks/task_a/generation-jobs", generationBody("a"));
      assert.equal(response.status, 202, JSON.stringify(response.body));
      assert.equal(effects.databaseWrites, writesBefore + 1);
      assert.equal(effects.enqueueCalls.length, enqueueBefore + 1);
      assert.equal(response.body.data.job.taskId, "task_a");
    });
    await verify(async () => {
      const response = await userA.request("PATCH", "/api/versions/selection", { versionIds: ["version_a"] });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(database.current.generatedVersions.find((version) => version.id === "version_a").isSelected, true);
    });
    await verify(async () => {
      const response = await userB.request("PATCH", "/api/versions/selection", { versionIds: ["version_b"] });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(database.current.generatedVersions.find((version) => version.id === "version_b").isSelected, true);
    });

    await verify(async () => {
      const response = await admin.request("POST", "/api/auth/users", {
        email: "new-user@example.com",
        password: "NewWorkspaceUser-2026!",
        name: "New Workspace User",
        role: "designer"
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
    });
    await verify(async () => {
      const response = await admin.request("PATCH", "/api/auth/users/user_b/status", { status: "disabled" });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(database.current.tasks.find((task) => task.id === "task_b").ownerUserId, "user_b");
    });
    await verify(async () => assert.equal((await admin.request("GET", "/api/tasks/task_b")).status, 200));
    await verify(async () => expectError(await userB.request("GET", "/api/tasks/task_b"), 401, "UNAUTHORIZED"));
    await verify(async () => expectError(await request("", "POST", "/api/auth/login", { email: "b@example.com", password: TEST_PASSWORD }), 401, "UNAUTHORIZED"));
    await verify(async () => {
      const response = await admin.request("GET", "/api/audit-logs");
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.body.data.auditLogs.some((entry) => entry.action === "workspace.identity_override_rejected"), true);
    });

    await verify(() => rejectedWithoutSideEffects(userA, "POST", "/api/tasks/task_b/sidebar-removal", undefined, 404, "NOT_FOUND"));
    await verify(() => rejectedWithoutSideEffects(admin, "POST", "/api/tasks/task_b/sidebar-removal", undefined, 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(() => rejectedWithoutSideEffects(userA, "POST", "/api/tasks/task_b/generation-cancellation", undefined, 404, "NOT_FOUND"));
    await verify(() => rejectedWithoutSideEffects(admin, "POST", "/api/tasks/task_b/generation-cancellation", undefined, 403, "READ_ONLY_ADMIN_ACCESS"));
    await verify(async () => {
      const created = await userA.request("POST", "/api/tasks", {
        title: "Cancel generation through HTTP",
        workflowType: "single"
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const taskId = created.body.data.task.id;
      const response = await userA.request("POST", `/api/tasks/${taskId}/generation-cancellation`);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.deepEqual(response.body.data, {
        taskId, cancelledSlotCount: 0, continuingSlotCount: 0
      });
      const task = database.current.tasks.find((item) => item.id === taskId);
      assert.equal(task.sidebarHiddenAt, undefined);
      assert.ok(task.generationCancellationRequestedAt);
    });
    await verify(async () => {
      const created = await userA.request("POST", "/api/tasks", {
        title: "Remove from sidebar through HTTP",
        workflowType: "single"
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const taskId = created.body.data.task.id;
      const response = await userA.request("POST", `/api/tasks/${taskId}/sidebar-removal`);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.deepEqual(response.body.data, {
        taskId, sidebarHidden: true, cancelledSlotCount: 0, continuingSlotCount: 0
      });
      assert.ok(database.current.tasks.find((task) => task.id === taskId)?.sidebarHiddenAt);
    });

    assert.equal(cases, 69);
    process.stdout.write(`${JSON.stringify({ ok: true, cases })}\n`);
  } finally {
    await close(server);
    generationRunner.enqueueGenerationJob = originalEnqueueGenerationJob;
    sessionService.invalidateUserSessions = originalInvalidateUserSessions;
    restoreStorage();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
