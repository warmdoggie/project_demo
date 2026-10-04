const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");
require("../config/env");

const CREDENTIAL_SENTINELS = [
  "RAM_TOKEN_PRIVATE_TEST",
  "ACCESS_KEY_ID_PRIVATE_TEST",
  "ACCESS_KEY_SECRET_PRIVATE_TEST"
];
const SIGNED_URL_SENTINEL = "https://heci-002.oss-cn-heyuan.aliyuncs.com/private.png?OSSAccessKeyId=ACCESS_KEY_ID_PRIVATE_TEST&security-token=RAM_TOKEN_PRIVATE_TEST&Signature=ACCESS_KEY_SECRET_PRIVATE_TEST";

function request(baseUrl, route, options = {}) {
  return fetch(`${baseUrl}${route}`, { redirect: "manual", ...options }).then(async (response) => ({
    response,
    text: await response.text()
  }));
}

function assertNoCredentials(value, label) {
  for (const secret of CREDENTIAL_SENTINELS) {
    assert.equal(String(value).includes(secret), false, `${label} must not expose ${secret}`);
  }
}

async function main() {
  const storageDir = await fs.mkdtemp(path.join(os.tmpdir(), "frame-private-object-http-"));
  const previousEnv = { ...process.env };
  const signCalls = [];
  const readCalls = [];
  const deleteCalls = [];
  const loggedErrors = [];
  const originalConsoleError = console.error;
  let deleteError;
  let deleteGate;
  let resolutionError;
  let signingError;
  let server;

  Object.assign(process.env, {
    NODE_ENV: "development",
    STORAGE_DRIVER: "sqlite",
    STORAGE_DIR: storageDir,
    AUTH_REQUIRED: "false",
    OBJECT_STORAGE_DRIVER: "oss",
    OSS_BUCKET: "heci-002",
    OSS_PREFIX: "frame/",
    SESSION_SECRET: "private-object-http-session-secret",
    DEFAULT_ADMIN_EMAIL: "private-object-admin@example.com",
    DEFAULT_ADMIN_PASSWORD: "PrivateObjectPassword-2026!",
    DEFAULT_ADMIN_NAME: "Private Object Admin",
    AI_PROVIDER: "apimart",
    PROMPT_AGENT_PROVIDER: "mock",
    FIDELITY_PROVIDER: "mock"
  });

  const fakeObjectStorage = {
    credentials: {
      securityToken: CREDENTIAL_SENTINELS[0],
      accessKeyId: CREDENTIAL_SENTINELS[1],
      accessKeySecret: CREDENTIAL_SENTINELS[2]
    },
    async createSignedReadUrl(input) {
      signCalls.push(input);
      if (signingError) throw signingError;
      return `https://heci-002.oss-cn-heyuan.aliyuncs.com/${input.key}?Expires=${input.expiresSeconds}&Signature=test`;
    },
    async getObjectStream(input) {
      readCalls.push(input);
      return {
        body: Readable.from([Buffer.from("local-image-bytes")]),
        contentType: "image/png",
        etag: "local-image-etag",
        size: 17
      };
    },
    async deleteObject(input) {
      deleteCalls.push(input);
      if (deleteError) throw deleteError;
      if (deleteGate) {
        deleteGate.markStarted();
        await deleteGate.waitForRelease;
      }
    },
    async putObject() {
      throw new Error("Private-object HTTP verification must not upload objects");
    }
  };

  try {
    const express = require("express");
    const session = require("express-session");
    const authRoutes = require("../routes/auth");
    const healthRoutes = require("../routes/health");
    const taskRoutes = require("../routes/tasks");
    const { attachCurrentUser, requireAuth } = require("../middleware/auth");
    const { ensureDefaultUser } = require("../services/authService");
    const { sendError } = require("../utils/response");
    let storedObjectRoutes = express.Router();
    try {
      const { createStoredObjectRouter } = require("../routes/storedObjects");
      const { resolveStoredRecord } = require("../services/storedImageService");
      storedObjectRoutes = createStoredObjectRouter({
        objectStorage: fakeObjectStorage,
        resolveStoredRecord(input) {
          if (resolutionError) throw resolutionError;
          return resolveStoredRecord(input);
        }
      });
    } catch (error) {
      const missingRoute = error.code === "MODULE_NOT_FOUND" && error.message.includes("routes/storedObjects");
      if (!missingRoute) throw error;
    }

    const app = express();
    app.use(express.json());
    app.use(session({
      name: "frame.sid",
      secret: process.env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: "lax", secure: false }
    }));
    app.use(attachCurrentUser);
    app.use("/api/auth", authRoutes);
    app.use("/api/health", healthRoutes);
    app.use("/api", requireAuth);
    app.use("/api/stored-objects", storedObjectRoutes);
    app.use("/api/tasks", taskRoutes);
    app.use((req, res) => sendError(res, 404, "NOT_FOUND", `Route ${req.method} ${req.path} was not found`));
    app.use((error, req, res, next) => {
      void req;
      void next;
      console.error("API error", {
        status: error.status,
        code: error.code,
        message: error.message,
        details: error.details,
        cause: error.cause?.message,
        stack: error.stack
      });
      sendError(res, error.status || 500, error.code || "INTERNAL_ERROR", error.message || "Unexpected server error");
    });

    await ensureDefaultUser();
    const { readDatabase, writeDatabase } = require("../repositories/storageRepository");
    const db = await readDatabase();
    const actor = { id: db.users[0].id, role: "admin" };
    await writeDatabase({
      ...db,
      tasks: [{
        id: "task_private",
        title: "Private object fixture",
        ownerUserId: actor.id,
        ownershipState: "owned",
        createdBy: actor.id
      }],
      assets: [{
        id: "asset_private",
        taskId: "task_private",
        storageType: "oss",
        bucket: "heci-002",
        objectKey: "frame/tasks/task_1/sources/asset_private.png",
        url: "/api/stored-objects/assets/asset_private"
      }, {
        id: "asset_local",
        taskId: "task_private",
        storageType: "local",
        bucket: "local",
        objectKey: "frame/tasks/task_private/generations/job_1/slot_1/version_1.png",
        url: "/api/stored-objects/assets/asset_local"
      }, {
        id: "asset_shared_identity",
        taskId: "task_private",
        bucket: "heci-002",
        objectKey: "frame/reference-assets/shared/source.png",
        url: "/api/stored-objects/assets/asset_shared_identity"
      }],
      referenceAssets: [{
        id: "reference_private",
        bucket: "heci-002",
        objectKey: "frame/reference-assets/reference_private/source.png",
        url: "/api/stored-objects/reference-assets/reference_private"
      }, {
        id: "reference_legacy",
        bucket: "",
        objectKey: "",
        url: "/uploads/reference_legacy.png"
      }, {
        id: "reference_shared_identity",
        bucket: "heci-002",
        objectKey: "frame/reference-assets/shared/source.png",
        url: "/api/stored-objects/reference-assets/reference_shared_identity"
      }, {
        id: "reference_same_url_a",
        bucket: "bucket-a",
        objectKey: "frame/reference-assets/same-url-a/source.png",
        url: "/legacy/shared-url.png"
      }, {
        id: "reference_same_url_b",
        bucket: "bucket-b",
        objectKey: "frame/reference-assets/same-url-b/source.png",
        url: "/legacy/shared-url.png"
      }, {
        id: "reference_pair_a",
        bucket: "heci-002",
        objectKey: "frame/reference-assets/reference-pair/source.png",
        url: "/api/stored-objects/reference-assets/reference_pair_a"
      }, {
        id: "reference_pair_b",
        bucket: "heci-002",
        objectKey: "frame/reference-assets/reference-pair/source.png",
        url: "/api/stored-objects/reference-assets/reference_pair_b"
      }, {
        id: "legacy_shared_a",
        bucket: "",
        objectKey: "",
        url: "/uploads/legacy-shared.png"
      }, {
        id: "legacy_shared_b",
        bucket: "",
        objectKey: "",
        url: "/uploads/legacy-shared.png"
      }, {
        id: "legacy_unique",
        bucket: "",
        objectKey: "",
        url: "/uploads/legacy-unique.png"
      }, {
        id: "reference_retry_delete",
        bucket: "heci-002",
        objectKey: "frame/reference-assets/retry-delete/source.png",
        url: "/api/stored-objects/reference-assets/reference_retry_delete"
      }, {
        id: "reference_concurrent_delete",
        fileName: "concurrent-delete.png",
        mimeType: "image/png",
        size: 128,
        storageType: "oss",
        bucket: "heci-002",
        objectKey: "frame/reference-assets/concurrent-delete/source.png",
        url: "/api/stored-objects/reference-assets/reference_concurrent_delete",
        thumbnailUrl: "/api/stored-objects/reference-assets/reference_concurrent_delete"
      }].map((asset) => ({
        ...asset,
        ownerUserId: actor.id,
        ownershipState: "owned",
        createdBy: actor.id
      }))
    });

    server = await new Promise((resolve) => {
      const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
    });
    console.error = (...args) => loggedErrors.push(args);
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    const anonymous = await request(baseUrl, "/api/stored-objects/assets/asset_private");
    assert.equal(anonymous.response.status, 401, "stored objects must require a session even when AUTH_REQUIRED=false");

    process.env.AUTH_REQUIRED = "true";
    const publicHealth = await request(baseUrl, "/api/health");
    assert.equal(publicHealth.response.status, 200, "health must remain public when production API auth is enabled");
    const publicAuth = await request(baseUrl, "/api/auth/me");
    assert.equal(publicAuth.response.status, 401, "anonymous session introspection must require authentication");
    const protectedBusinessApi = await request(baseUrl, "/api/tasks");
    assert.equal(protectedBusinessApi.response.status, 401, "business APIs must share the production auth gate");

    const login = await request(baseUrl, "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: process.env.DEFAULT_ADMIN_EMAIL,
        password: process.env.DEFAULT_ADMIN_PASSWORD
      })
    });
    assert.equal(login.response.status, 200, login.text);
    const cookie = login.response.headers.get("set-cookie")?.split(";")[0];
    assert.match(cookie || "", /^frame\.sid=/, "login must issue a usable session cookie");
    process.env.AUTH_REQUIRED = "false";
    const offlineBusinessApi = await request(baseUrl, "/api/tasks", { headers: { Cookie: cookie } });
    assert.equal(offlineBusinessApi.response.status, 200, "Authenticated business API verification remains available when AUTH_REQUIRED=false");

    const authenticated = await request(baseUrl, "/api/stored-objects/assets/asset_private", {
      headers: { Cookie: cookie }
    });
    assert.equal(authenticated.response.status, 302);
    assert.match(
      authenticated.response.headers.get("location") || "",
      /^https:\/\/heci-002\.oss-cn-heyuan\.aliyuncs\.com\//
    );
    assert.equal(authenticated.response.headers.get("cache-control"), "private, no-store");
    assert.equal(signCalls[0].expiresSeconds, 300);
    assert.equal(signCalls[0].key, "frame/tasks/task_1/sources/asset_private.png");

    const local = await request(baseUrl, "/api/stored-objects/assets/asset_local", {
      headers: { Cookie: cookie }
    });
    assert.equal(local.response.status, 200, "authenticated local objects must stream from the protected asset route");
    assert.equal(local.response.headers.get("content-type"), "image/png");
    assert.equal(local.response.headers.get("content-length"), "17");
    assert.equal(local.response.headers.get("location"), null);
    assert.equal(local.text, "local-image-bytes");
    assert.deepEqual(readCalls, [{ key: "frame/tasks/task_private/generations/job_1/slot_1/version_1.png" }]);

    const reference = await request(baseUrl, "/api/stored-objects/reference-assets/reference_private", {
      headers: { Cookie: cookie }
    });
    assert.equal(reference.response.status, 302);
    assert.equal(signCalls[1].key, "frame/reference-assets/reference_private/source.png");

    const missing = await request(baseUrl, "/api/stored-objects/assets/missing", {
      headers: { Cookie: cookie }
    });
    assert.equal(missing.response.status, 404);
    assert.equal(JSON.parse(missing.text).error.code, "NOT_FOUND");

    const legacy = await request(baseUrl, "/api/stored-objects/reference-assets/reference_legacy", {
      headers: { Cookie: cookie }
    });
    assert.equal(legacy.response.status, 409);
    assert.equal(JSON.parse(legacy.text).error.code, "OBJECT_NOT_MIGRATED");
    assert.equal(signCalls.length, 2, "missing and unmigrated records must not reach the signer");

    signingError = new Error(`OSS signing failed: ${SIGNED_URL_SENTINEL}`, {
      cause: new Error(`credential refresh failed: ${SIGNED_URL_SENTINEL}`)
    });
    signingError.details = { signedUrl: SIGNED_URL_SENTINEL };
    const signingFailure = await request(baseUrl, "/api/stored-objects/assets/asset_private", {
      headers: { Cookie: cookie }
    });
    signingError = null;
    assert.equal(signingFailure.response.status, 503);
    const signingFailureBody = JSON.parse(signingFailure.text);
    assert.equal(signingFailureBody.error.code, "PRIVATE_OBJECT_UNAVAILABLE");
    assert.equal(signingFailureBody.error.details, undefined);

    resolutionError = new Error(`Database read failed: ${SIGNED_URL_SENTINEL}`);
    const resolutionFailure = await request(baseUrl, "/api/stored-objects/assets/asset_private", {
      headers: { Cookie: cookie }
    });
    resolutionError = null;
    assert.equal(resolutionFailure.response.status, 503);
    assert.equal(JSON.parse(resolutionFailure.text).error.code, "PRIVATE_OBJECT_UNAVAILABLE");

    for (const [label, value] of [
      ["anonymous JSON", anonymous.text],
      ["missing JSON", missing.text],
      ["legacy JSON", legacy.text],
      ["signing failure JSON", signingFailure.text],
      ["resolution failure JSON", resolutionFailure.text],
      ["redirect URL", authenticated.response.headers.get("location")],
      ["API logs", JSON.stringify(loggedErrors)]
    ]) {
      assertNoCredentials(value, label);
    }
    assert.doesNotMatch(
      [anonymous.text, missing.text, legacy.text, JSON.stringify(loggedErrors)].join("\n"),
      /accessKey(Id|Secret)|securityToken|RAM[_ ]token/i,
      "JSON responses and API logs must not expose credential fields"
    );
    assert.equal(
      [signingFailure.text, resolutionFailure.text, JSON.stringify(loggedErrors)].join("\n").includes(SIGNED_URL_SENTINEL),
      false,
      "signing failures must not expose the signed URL in JSON or console logs"
    );

    const { deleteReferenceAsset } = require("../services/referenceAssetService");
    const retainedByTask = await deleteReferenceAsset(
      "reference_shared_identity",
      actor,
      { objectStorage: fakeObjectStorage }
    );
    assert.equal(retainedByTask.retainedFile, true, "a task asset with the same object identity must retain the object");
    assert.deepEqual(deleteCalls, []);

    const deletedDespiteSameUrl = await deleteReferenceAsset(
      "reference_same_url_a",
      actor,
      { objectStorage: fakeObjectStorage }
    );
    assert.equal(deletedDespiteSameUrl.retainedFile, false, "URL equality must not retain a different stored object");
    assert.deepEqual(deleteCalls, [{ key: "frame/reference-assets/same-url-a/source.png" }]);

    const retainedByReference = await deleteReferenceAsset(
      "reference_pair_a",
      actor,
      { objectStorage: fakeObjectStorage }
    );
    assert.equal(retainedByReference.retainedFile, true, "a remaining reference with the same object identity must retain the object");
    assert.equal(deleteCalls.length, 1);

    deleteCalls.length = 0;
    const storageDeleteError = new Error("OSS delete unavailable");
    deleteError = storageDeleteError;
    await assert.rejects(
      deleteReferenceAsset("reference_retry_delete", actor, { objectStorage: fakeObjectStorage }),
      (error) => error === storageDeleteError
    );
    deleteError = null;
    const afterFailedDelete = await readDatabase();
    const pendingDelete = afterFailedDelete.referenceAssets.find((asset) => asset.id === "reference_retry_delete");
    assert.equal(pendingDelete?.deletionPending, true, "failed object deletion must preserve a retryable record");
    assert.equal(
      afterFailedDelete.auditLogs.filter((entry) => (
        entry.action === "reference_asset.deleted" && entry.entityId === "reference_retry_delete"
      )).length,
      0,
      "failed object deletion must not write a final deletion audit"
    );
    assert.deepEqual(deleteCalls, [{ key: "frame/reference-assets/retry-delete/source.png" }]);

    const retriedDelete = await deleteReferenceAsset(
      "reference_retry_delete",
      actor,
      { objectStorage: fakeObjectStorage }
    );
    assert.equal(retriedDelete.retainedFile, false);
    assert.deepEqual(deleteCalls, [
      { key: "frame/reference-assets/retry-delete/source.png" },
      { key: "frame/reference-assets/retry-delete/source.png" }
    ]);
    const afterRetriedDelete = await readDatabase();
    assert.equal(
      afterRetriedDelete.referenceAssets.some((asset) => asset.id === "reference_retry_delete"),
      false,
      "a successful retry must finally remove the reference record"
    );
    assert.equal(
      afterRetriedDelete.auditLogs.filter((entry) => (
        entry.action === "reference_asset.deleted" && entry.entityId === "reference_retry_delete"
      )).length,
      1,
      "a successful retry must write exactly one final deletion audit"
    );

    const taskService = require("../services/taskService");
    const assetService = require("../services/assetService");
    const referenceAssetService = require("../services/referenceAssetService");
    const concurrentTask = await taskService.createTask({
      title: "Pending reference race",
      productName: "Race fixture",
      workflowType: "single",
      createdBy: actor.id
    }, actor);
    let markDeleteStarted;
    let releaseDelete;
    const deleteStarted = new Promise((resolve) => { markDeleteStarted = resolve; });
    const waitForRelease = new Promise((resolve) => { releaseDelete = resolve; });
    deleteGate = { markStarted: markDeleteStarted, waitForRelease };
    const concurrentDeletion = deleteReferenceAsset(
      "reference_concurrent_delete",
      actor,
      { objectStorage: fakeObjectStorage }
    );
    await deleteStarted;
    try {
      await assert.rejects(
        assetService.createAssetsFromReferenceLibrary(concurrentTask.id, {
          referenceAssetIds: ["reference_concurrent_delete"],
          type: "product_white_bg",
          selectionMode: "single"
        }, actor),
        (error) => error?.code === "NOT_FOUND",
        "A pending reference must be unselectable while its object is being deleted"
      );
      const visibleReferences = await referenceAssetService.listReferenceAssets({}, actor);
      assert.equal(
        visibleReferences.some((asset) => asset.id === "reference_concurrent_delete"),
        false,
        "A pending reference must be invisible to every library consumer"
      );
    } finally {
      releaseDelete();
      await concurrentDeletion;
      deleteGate = null;
    }
    const afterConcurrentDelete = await readDatabase();
    assert.equal(
      afterConcurrentDelete.assets.some((asset) => asset.metadata?.referenceAssetId === "reference_concurrent_delete"),
      false,
      "Reference deletion must not orphan a newly copied task asset"
    );
    assert.equal(
      afterConcurrentDelete.referenceAssets.some((asset) => asset.id === "reference_concurrent_delete"),
      false,
      "Successful pending deletion must remove the library record"
    );

    const objectDeletesBeforeLegacy = deleteCalls.length;
    const retainedLegacy = await deleteReferenceAsset(
      "legacy_shared_a",
      actor,
      { objectStorage: fakeObjectStorage }
    );
    assert.equal(retainedLegacy.retainedFile, true, "legacy uploads must retain URL-based reference counting until migration");
    assert.equal(deleteCalls.length, objectDeletesBeforeLegacy, "legacy uploads must not call object storage deletion");

    const legacyFile = path.join(storageDir, "uploads", "legacy-unique.png");
    await fs.mkdir(path.dirname(legacyFile), { recursive: true });
    await fs.writeFile(legacyFile, "legacy");
    await deleteReferenceAsset("legacy_unique", actor, { objectStorage: fakeObjectStorage });
    await assert.rejects(fs.access(legacyFile), { code: "ENOENT" });
    assert.equal(deleteCalls.length, objectDeletesBeforeLegacy, "legacy file deletion must remain on the filesystem branch");

    console.log(JSON.stringify({ ok: true, cases: 23 }, null, 2));
  } finally {
    console.error = originalConsoleError;
    if (server) {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
    await fs.rm(storageDir, { recursive: true, force: true });
    for (const key of Object.keys(process.env)) {
      if (!(key in previousEnv)) delete process.env[key];
    }
    Object.assign(process.env, previousEnv);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
