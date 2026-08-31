const assert = require("assert/strict");
const bcrypt = require("bcryptjs");
const express = require("express");
const fs = require("fs");
const os = require("os");
const path = require("path");
const session = require("express-session");

const storageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "frame-suite-task-copy-http-"));
process.env.AUTH_REQUIRED = "true";
process.env.NODE_ENV = "test";
process.env.OBJECT_STORAGE_DRIVER = "local";
process.env.STORAGE_DRIVER = "postgres";
process.env.STORAGE_DIR = storageRoot;
process.env.SESSION_SECRET = "suite-task-copy-http-session-secret";

const { clone, installStorageFixture } = require("./workspaceIsolationTestHarness");

const PASSWORD = "SuiteCopy-2026!";
const SOURCE_UPDATED_AT = "2026-08-19T05:00:00.000Z";
const COPY_REQUEST_ID = "09b90e62-ee68-4322-a84d-48eb94ca9575";

function databaseFixture() {
  const passwordHash = bcrypt.hashSync(PASSWORD, 4);
  return {
    users: [{
      id: "user_admin", role: "admin", name: "Admin", email: "admin@example.com",
      status: "active", sessionVersion: 1, passwordHash
    }, {
      id: "user_owner", role: "designer", name: "Owner", email: "owner@example.com",
      status: "active", sessionVersion: 1, passwordHash
    }],
    tasks: [{
      id: "task_foreign_suite", title: "Foreign Suite", productName: "Bronze Powder",
      workflowType: "suite", imageTypes: ["main"], brief: { visualStyle: "bronze" }, constraints: [],
      ownerUserId: "user_owner", ownershipState: "owned", createdBy: "user_owner",
      status: "asset_uploaded", submissionStatus: "preparing",
      createdAt: "2026-08-19T04:00:00.000Z", updatedAt: SOURCE_UPDATED_AT
    }],
    assets: [{
      id: "asset_foreign", taskId: "task_foreign_suite", type: "product_white_bg",
      storageType: "local", bucket: "local",
      objectKey: "frame/tasks/task_foreign_suite/sources/asset_foreign.png",
      fileName: "bronze.png", mimeType: "image/png", size: 14,
      url: "/api/stored-objects/assets/asset_foreign",
      thumbnailUrl: "/api/stored-objects/assets/asset_foreign",
      metadata: { workspaceAssetSource: "task" }, createdBy: "user_owner",
      createdAt: "2026-08-19T04:01:00.000Z"
    }],
    referenceAssets: [],
    generationJobs: [],
    generatedVersions: [],
    promptOptimizationPlans: [],
    promptOptimizationItems: [],
    auditLogs: []
  };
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
  const database = { current: databaseFixture() };
  const restoreStorage = installStorageFixture(database);
  const objectStorage = require("../storage/objectStorage").createObjectStorage();
  await objectStorage.putObject({
    key: "frame/tasks/task_foreign_suite/sources/asset_foreign.png",
    body: Buffer.from("foreign-source"),
    contentType: "image/png"
  });

  const { attachCurrentUser } = require("../middleware/auth");
  const authRoutes = require("../routes/auth");
  const taskRoutes = require("../routes/tasks");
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
  app.use("/api/tasks", taskRoutes);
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
    const payload = await response.json();
    return { status: response.status, headers: response.headers, body: payload };
  }
  async function login(email) {
    const response = await request("", "POST", "/api/auth/login", { email, password: PASSWORD });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.headers.get("set-cookie").split(";")[0];
  }
  function expectError(response, status, code) {
    assert.equal(response.status, status, JSON.stringify(response.body));
    assert.equal(response.body.error.code, code, JSON.stringify(response.body));
    cases += 1;
  }
  const copyBody = (copyRequestId = COPY_REQUEST_ID, expectedUpdatedAt = SOURCE_UPDATED_AT) => ({
    copyRequestId,
    expectedUpdatedAt
  });

  try {
    const unauthenticated = await request("", "POST", "/api/tasks/task_foreign_suite/copies", copyBody());
    expectError(unauthenticated, 401, "UNAUTHORIZED");

    const ownerCookie = await login("owner@example.com");
    const ownerFork = await request(ownerCookie, "POST", "/api/tasks/task_foreign_suite/copies", {
      ...copyBody(),
      title: "Edited owner suite",
      productName: "Edited owner product"
    });
    assert.equal(ownerFork.status, 201, JSON.stringify(ownerFork.body));
    assert.equal(ownerFork.body.data.task.ownerUserId, "user_owner");
    assert.equal(ownerFork.body.data.task.title, "Edited owner suite");
    assert.equal(ownerFork.body.data.task.productName, "Edited owner product");
    cases += 1;

    const adminCookie = await login("admin@example.com");
    const created = await request(adminCookie, "POST", "/api/tasks/task_foreign_suite/copies", copyBody());
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.data.created, true);
    assert.equal(created.body.data.task.ownerUserId, "user_admin");
    assert.equal(created.body.data.task.copiedFromTaskId, "task_foreign_suite");
    assert.equal(created.body.data.assets.length, 1);
    assert.match(created.body.data.assets[0].objectKey, new RegExp(`^frame/tasks/${created.body.data.task.id}/sources/`));
    cases += 1;

    const replayed = await request(adminCookie, "POST", "/api/tasks/task_foreign_suite/copies", copyBody());
    assert.equal(replayed.status, 200, JSON.stringify(replayed.body));
    assert.equal(replayed.body.data.created, false);
    assert.equal(replayed.body.data.task.id, created.body.data.task.id);
    assert.equal(database.current.tasks.filter((task) => (
      task.copiedFromTaskId === "task_foreign_suite" && task.ownerUserId === "user_admin"
    )).length, 1);
    cases += 1;

    const stale = await request(
      adminCookie,
      "POST",
      "/api/tasks/task_foreign_suite/copies",
      copyBody("c9b7969f-e92a-42f4-851d-3017265da99a", "2026-08-19T04:59:00.000Z")
    );
    expectError(stale, 409, "SUITE_TASK_COPY_CONFLICT");

    const missing = await request(
      adminCookie,
      "POST",
      "/api/tasks/task_missing/copies",
      copyBody("b329bd20-5a6e-42fe-b40f-bf570fc026f9")
    );
    expectError(missing, 404, "NOT_FOUND");

    assert.equal(database.current.auditLogs.filter((entry) => entry.action === "task.copied").length, 2);
    assert.equal(database.current.promptOptimizationPlans.length, 0);
    assert.equal(database.current.generationJobs.length, 0);
    process.stdout.write(`${JSON.stringify({ ok: true, cases })}\n`);
  } finally {
    await close(server);
    restoreStorage();
    fs.rmSync(storageRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
