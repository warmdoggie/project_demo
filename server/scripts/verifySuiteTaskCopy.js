const assert = require("assert/strict");
const { copySuiteTask } = require("../services/suiteTaskCopyService");

const ADMIN = { id: "user_admin", role: "admin" };
const OWNER = { id: "user_owner", role: "designer" };
const COPY_REQUEST_ID = "79be5168-8048-4a8b-8e1d-9bf65bfdb97c";
const SOURCE_UPDATED_AT = "2026-08-19T02:00:00.000Z";

function clone(value) {
  return structuredClone(value);
}

function baseDatabase(overrides = {}) {
  return {
    users: [ADMIN, OWNER],
    tasks: [{
      id: "task_source",
      title: "古铜粉套图",
      sku: "BRONZE-01",
      productName: "古铜粉",
      platform: "TEMU",
      workflowType: "suite",
      imageTypes: ["main", "detail"],
      brief: {
        productFacts: { brand: "FRAME", packageText: ["BRONZE"] },
        visualStyle: "clean bronze studio",
        suiteSlots: [{ type: "main", direction: "正面" }, { type: "detail", direction: "粉体细节" }]
      },
      constraints: ["preserve package text"],
      ownerUserId: OWNER.id,
      createdBy: OWNER.id,
      status: "completed",
      submissionStatus: "completed",
      updatedAt: SOURCE_UPDATED_AT,
      createdAt: "2026-08-18T01:00:00.000Z"
    }],
    assets: [{
      id: "asset_source_product",
      taskId: "task_source",
      type: "product_white_bg",
      storageType: "oss",
      bucket: "heci-002",
      objectKey: "frame/tasks/task_source/sources/asset_source_product.png",
      fileName: "bronze.png",
      mimeType: "image/png",
      size: 13,
      url: "/api/stored-objects/task-assets/asset_source_product",
      thumbnailUrl: "/api/stored-objects/task-assets/asset_source_product",
      metadata: { workspaceAssetSource: "task", visibleFact: "bronze compact" },
      createdBy: OWNER.id,
      createdAt: "2026-08-18T01:01:00.000Z"
    }, {
      id: "asset_external_style",
      taskId: "task_source",
      type: "reference_layout",
      storageType: "oss",
      bucket: "heci-002",
      objectKey: "frame/reference-assets/reference_style/source.jpg",
      fileName: "style.jpg",
      mimeType: "image/jpeg",
      url: "/api/stored-objects/reference-assets/reference_style/source",
      thumbnailUrl: "/api/stored-objects/reference-assets/reference_style/source",
      metadata: { workspaceAssetSource: "task", referenceAssetId: "reference_style" },
      createdBy: OWNER.id,
      createdAt: "2026-08-18T01:02:00.000Z"
    }, {
      id: "asset_external_url",
      taskId: "task_source",
      type: "style_reference",
      storageType: "external",
      bucket: "",
      objectKey: "",
      fileName: "external-style.jpg",
      mimeType: "image/jpeg",
      url: "https://example.test/read-only-style.jpg",
      thumbnailUrl: "https://example.test/read-only-style-thumb.jpg",
      metadata: { workspaceAssetSource: "task", visibleFact: "warm light" },
      createdBy: OWNER.id,
      createdAt: "2026-08-18T01:03:00.000Z"
    }],
    promptOptimizationPlans: [{ id: "plan_source", taskId: "task_source" }],
    promptOptimizationItems: [{ id: "item_source", taskId: "task_source", planId: "plan_source" }],
    generationJobs: [{ id: "job_source", taskId: "task_source", status: "completed" }],
    generatedVersions: [{ id: "version_source", taskId: "task_source", jobId: "job_source" }],
    fidelityReports: [{ id: "fidelity_source", taskId: "task_source" }],
    reviews: [{ id: "review_source", taskId: "task_source" }],
    auditLogs: [{ id: "audit_source", action: "task.created", entityId: "task_source" }],
    ...overrides
  };
}

function createHarness(options = {}) {
  const holder = { current: clone(options.database || baseDatabase()) };
  const sourceObjects = new Map([
    ["frame/tasks/task_source/sources/asset_source_product.png", {
      body: Buffer.from("bronze-source"), contentType: "image/png", etag: "source-etag"
    }],
    ["frame/reference-assets/reference_style/source.jpg", {
      body: Buffer.from("style-source"), contentType: "image/jpeg", etag: "style-etag"
    }]
  ]);
  const written = new Map();
  const deleted = [];
  let putCount = 0;
  let idCount = 0;
  const idPrefix = options.idPrefix || "copy";
  const objectStorage = {
    async getObject({ key }) {
      if (options.failGetKey === key) throw new Error("source object unavailable");
      const value = sourceObjects.get(key);
      if (!value) throw new Error(`missing source object ${key}`);
      return clone(value);
    },
    async putObject(input) {
      putCount += 1;
      if (options.failPutAt === putCount) throw new Error("destination write failed");
      if (input.ifAbsent !== true) throw new Error("copy destination must be write-once");
      if (written.has(input.key)) throw new Error("destination already exists");
      written.set(input.key, clone(input));
      return { key: input.key, etag: `etag-${putCount}`, size: input.body.length };
    },
    async deleteObject({ key }) {
      deleted.push(key);
      written.delete(key);
    }
  };
  return {
    holder,
    objectStorage,
    written,
    deleted,
    putCount: () => putCount,
    dependencies: {
      objectStorage,
      readDatabase: async () => clone(holder.current),
      updateDatabase: async (updater) => {
        if (options.failDatabase) throw new Error("database write failed");
        holder.current = await updater(holder.current);
        return holder.current;
      },
      createId(prefix) {
        idCount += 1;
        return `${prefix}_${idPrefix}_${idCount}`;
      },
      now: () => "2026-08-19T03:00:00.000Z"
    }
  };
}

function request(copyRequestId = COPY_REQUEST_ID) {
  return { expectedUpdatedAt: SOURCE_UPDATED_AT, copyRequestId };
}

async function expectHttpError(action, status, code) {
  await assert.rejects(action, (error) => error.status === status && error.code === code);
}

async function verifySuccessfulCopy() {
  const harness = createHarness();
  const sourceSnapshot = clone(harness.holder.current);
  const result = await copySuiteTask("task_source", request(), ADMIN, harness.dependencies);
  const copiedRows = harness.holder.current.tasks.filter((task) => task.id === result.task.id);

  assert.equal(result.created, true, "first request creates a copy");
  assert.equal(result.task.ownerUserId, ADMIN.id, "copy belongs to current administrator");
  assert.equal(result.task.createdBy, ADMIN.id);
  assert.equal(result.task.copiedFromTaskId, "task_source");
  assert.equal(result.task.workflowType, "suite");
  assert.equal(result.task.status, "asset_uploaded");
  assert.equal(result.task.submissionStatus, "preparing");
  assert.notEqual(result.task.id, "task_source");
  assert.deepEqual(result.task.brief, sourceSnapshot.tasks[0].brief, "product facts and slot definitions are preserved");
  assert.equal(copiedRows.length, 1);
  assert.equal(result.assets.length, 3, "all source rows remain usable in the copy");
  assert.ok(result.assets.every((asset) => asset.taskId === result.task.id));
  assert.ok(result.assets.every((asset) => !sourceSnapshot.assets.some((source) => source.id === asset.id)));

  const managedCopy = result.assets.find((asset) => asset.type === "product_white_bg");
  assert.match(managedCopy.objectKey, new RegExp(`^frame/tasks/${result.task.id}/sources/${managedCopy.id}\\.png$`));
  assert.notEqual(managedCopy.objectKey, sourceSnapshot.assets[0].objectKey);
  assert.equal(harness.written.size, 2, "all managed source bytes are duplicated");
  assert.deepEqual(Buffer.from(harness.written.get(managedCopy.objectKey).body), Buffer.from("bronze-source"));

  const referenceCopy = result.assets.find((asset) => asset.type === "reference_layout");
  assert.match(referenceCopy.objectKey, new RegExp(`^frame/tasks/${result.task.id}/sources/${referenceCopy.id}\\.jpg$`));
  assert.notEqual(referenceCopy.objectKey, sourceSnapshot.assets[1].objectKey, "managed reference bytes are independent");
  assert.deepEqual(Buffer.from(harness.written.get(referenceCopy.objectKey).body), Buffer.from("style-source"));

  const externalCopy = result.assets.find((asset) => asset.type === "style_reference");
  assert.equal(externalCopy.objectKey, "", "external reference does not gain a deletable task object key");
  assert.equal(externalCopy.bucket, "");
  assert.equal(externalCopy.url, sourceSnapshot.assets[2].url, "external read-only reference remains readable");
  assert.equal(externalCopy.storageType, "external");
  assert.equal(externalCopy.metadata.visibleFact, "warm light");
  assert.equal(externalCopy.metadata.workspaceAssetSource, "external", "external metadata cannot claim task-object ownership");

  const sourceAfter = clone(harness.holder.current);
  sourceAfter.tasks = sourceAfter.tasks.filter((task) => task.id === "task_source");
  sourceAfter.assets = sourceAfter.assets.filter((asset) => asset.taskId === "task_source");
  assert.deepEqual(sourceAfter.tasks, sourceSnapshot.tasks, "source task is byte-for-byte unchanged");
  assert.deepEqual(sourceAfter.assets, sourceSnapshot.assets, "source asset rows are byte-for-byte unchanged");
  assert.equal(harness.holder.current.promptOptimizationPlans.filter((item) => item.taskId === result.task.id).length, 0);
  assert.equal(harness.holder.current.promptOptimizationItems.filter((item) => item.taskId === result.task.id).length, 0);
  assert.equal(harness.holder.current.generationJobs.filter((item) => item.taskId === result.task.id).length, 0);
  assert.equal(harness.holder.current.generatedVersions.filter((item) => item.taskId === result.task.id).length, 0);
  assert.equal(harness.holder.current.fidelityReports.filter((item) => item.taskId === result.task.id).length, 0);
  assert.equal(harness.holder.current.reviews.filter((item) => item.taskId === result.task.id).length, 0);
  const copyAudits = harness.holder.current.auditLogs.filter((entry) => entry.action === "task.copied");
  assert.equal(copyAudits.length, 1);
  assert.equal(copyAudits[0].actorId, ADMIN.id);
  assert.deepEqual(copyAudits[0].metadata, { sourceTaskId: "task_source", copiedTaskId: result.task.id });
}

async function verifyAuthorizationAndValidation() {
  const ownerFork = createHarness({ idPrefix: "owner_fork" });
  const ownerResult = await copySuiteTask("task_source", {
    ...request(),
    title: "Edited powder suite",
    productName: "Edited powder"
  }, OWNER, ownerFork.dependencies);
  assert.equal(ownerResult.created, true, "A task owner can fork their own suite into a fresh task");
  assert.equal(ownerResult.task.ownerUserId, OWNER.id);
  assert.equal(ownerResult.task.copiedFromTaskId, "task_source");
  assert.equal(ownerResult.task.title, "Edited powder suite");
  assert.equal(ownerResult.task.productName, "Edited powder");

  const nonAdmin = createHarness();
  await expectHttpError(
    () => copySuiteTask("task_source", request(), { id: "user_operator", role: "operator" }, nonAdmin.dependencies),
    404,
    "NOT_FOUND"
  );
  assert.equal(nonAdmin.putCount(), 0);

  const ownTask = createHarness();
  ownTask.holder.current.tasks[0].ownerUserId = ADMIN.id;
  const ownAdminResult = await copySuiteTask("task_source", request(), ADMIN, ownTask.dependencies);
  assert.equal(ownAdminResult.created, true, "An administrator can also fork their own suite");

  const nonSuite = createHarness();
  nonSuite.holder.current.tasks[0].workflowType = "single";
  await expectHttpError(() => copySuiteTask("task_source", request(), ADMIN, nonSuite.dependencies), 409, "SUITE_TASK_COPY_CONFLICT");

  const stale = createHarness();
  await expectHttpError(
    () => copySuiteTask("task_source", { ...request(), expectedUpdatedAt: "2026-08-19T01:00:00.000Z" }, ADMIN, stale.dependencies),
    409,
    "SUITE_TASK_COPY_CONFLICT"
  );
  assert.equal(stale.putCount(), 0);

  const invalidIdentity = createHarness();
  await expectHttpError(
    () => copySuiteTask("task_source", request("not-a-uuid"), ADMIN, invalidIdentity.dependencies),
    400,
    "VALIDATION_ERROR"
  );

  const missing = createHarness();
  await expectHttpError(() => copySuiteTask("task_missing", request(), ADMIN, missing.dependencies), 404, "NOT_FOUND");
}

async function verifyIdempotency() {
  const harness = createHarness();
  const first = await copySuiteTask("task_source", request(), ADMIN, harness.dependencies);
  const writesAfterFirst = harness.putCount();
  const second = await copySuiteTask("task_source", request(), ADMIN, harness.dependencies);
  assert.equal(second.created, false);
  assert.equal(second.task.id, first.task.id);
  assert.deepEqual(second.assets.map((asset) => asset.id), first.assets.map((asset) => asset.id));
  assert.equal(harness.putCount(), writesAfterFirst, "replay performs no object writes");
  assert.equal(harness.holder.current.tasks.filter((task) => task.copiedFromTaskId === "task_source").length, 1);
  assert.equal(harness.holder.current.auditLogs.filter((entry) => entry.action === "task.copied").length, 1);
}

async function verifyRollback() {
  const secondManaged = {
    id: "asset_source_detail",
    taskId: "task_source",
    type: "product_angle",
    storageType: "oss",
    objectKey: "frame/tasks/task_source/sources/asset_source_detail.png",
    fileName: "detail.png",
    mimeType: "image/png",
    metadata: { workspaceAssetSource: "task" }
  };
  const writeFailure = createHarness({
    database: baseDatabase({ assets: [baseDatabase().assets[0], secondManaged] }),
    failPutAt: 2
  });
  writeFailure.objectStorage.getObject = async ({ key }) => ({ body: Buffer.from(key), contentType: "image/png", etag: "source" });
  const beforeWriteFailure = clone(writeFailure.holder.current);
  await assert.rejects(() => copySuiteTask("task_source", request(), ADMIN, writeFailure.dependencies), /destination write failed/);
  assert.deepEqual(writeFailure.holder.current, beforeWriteFailure, "object failure persists no rows");
  assert.equal(writeFailure.written.size, 0, "object failure removes earlier destinations");
  assert.equal(writeFailure.deleted.length, 1);
  assert.match(writeFailure.deleted[0], /^frame\/tasks\/task_copy_1\/sources\//);

  const databaseFailure = createHarness({ failDatabase: true });
  const beforeDatabaseFailure = clone(databaseFailure.holder.current);
  await assert.rejects(() => copySuiteTask("task_source", request(), ADMIN, databaseFailure.dependencies), /database write failed/);
  assert.deepEqual(databaseFailure.holder.current, beforeDatabaseFailure, "database failure persists no rows");
  assert.equal(databaseFailure.written.size, 0, "database failure removes all destinations");
  assert.equal(databaseFailure.deleted.length, 2, "database failure removes every managed destination");

  const sourceFailure = createHarness({ failGetKey: "frame/tasks/task_source/sources/asset_source_product.png" });
  await assert.rejects(() => copySuiteTask("task_source", request(), ADMIN, sourceFailure.dependencies), /source object unavailable/);
  assert.equal(sourceFailure.putCount(), 0);
  assert.equal(sourceFailure.deleted.length, 0);
}

async function main() {
  await verifySuccessfulCopy();
  await verifyAuthorizationAndValidation();
  await verifyIdempotency();
  await verifyRollback();
  process.stdout.write(`${JSON.stringify({ ok: true, cases: 38 })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
