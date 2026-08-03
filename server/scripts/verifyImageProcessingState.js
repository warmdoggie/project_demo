const assert = require("assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function main() {
  process.env.STORAGE_DRIVER = "json";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-image-processing-state-"));

  const repository = require("../repositories/storageRepository");
  const service = require("../services/imageProcessingService");
  const actor = { id: "user_designer", role: "designer" };
  for (const [method, arity] of Object.entries({ createJob: 2, getJob: 1, confirmJob: 1 })) {
    const original = service[method];
    service[method] = (...input) => original(...input.slice(0, arity), actor);
  }
  await repository.ensureDatabase();
  await repository.updateDatabase((db) => ({
    ...db,
    referenceAssets: [
      {
        id: "reference_source",
        fileName: "product.png",
        mimeType: "image/png",
        size: 128,
        url: "/uploads/product.png",
        thumbnailUrl: "/uploads/product.png",
        storageType: "local",
        ownerUserId: actor.id,
        ownershipState: "owned",
        createdBy: "user_designer",
        createdAt: "2026-07-27T00:00:00.000Z"
      },
      {
        id: "reference_gif",
        fileName: "animated.gif",
        mimeType: "image/gif",
        size: 64,
        url: "/uploads/animated.gif",
        storageType: "local",
        ownerUserId: actor.id,
        ownershipState: "owned",
        createdBy: "user_designer",
        createdAt: "2026-07-27T00:00:00.000Z"
      }
    ]
  }));

  const first = await service.createJob("reference_source", {
    actorId: "user_designer",
    idempotencyKey: "standardize-click-1",
    modelName: "u2net"
  });
  const duplicate = await service.createJob("reference_source", {
    actorId: "user_designer",
    idempotencyKey: "standardize-click-1",
    modelName: "u2net"
  });
  assert.equal(first.id, duplicate.id, "Repeated idempotency key returns the original job");
  assert.equal(first.status, "queued");
  assert.equal(first.version, 1);

  let database = await repository.readDatabase();
  assert.equal(database.imageProcessingJobs.length, 1, "Image processing jobs are normalized and persisted");
  const snapshot = database.assets.find((asset) => asset.id === first.sourceAssetId);
  assert.equal(snapshot.type, "source_original");
  assert.equal(snapshot.url, "/uploads/product.png");
  assert.deepEqual(snapshot.metadata, {
    sourceCollection: "referenceAssets",
    sourceRecordId: "reference_source",
    immutableSnapshot: true
  });

  const claimed = await service.claimJob(first.id, "worker-a", 30_000);
  assert.equal(claimed.status, "processing");
  assert.equal(claimed.workerId, "worker-a");
  assert.ok(claimed.leaseExpiresAt);
  assert.equal(await service.claimJob(first.id, "worker-b", 30_000), null, "An active lease cannot be claimed twice");

  const awaiting = await service.markAwaitingConfirmation(first.id, {
    outputAssetIds: ["asset_cutout", "asset_mask", "asset_white"],
    riskFlags: ["SEMITRANSPARENT_BOUNDARY"],
    modelName: "u2net",
    modelVersion: "2.0.67"
  });
  assert.equal(awaiting.status, "awaiting_confirmation");
  assert.deepEqual(awaiting.outputAssetIds, ["asset_cutout", "asset_mask", "asset_white"]);

  const confirmed = await service.confirmJob(first.id, "user_designer");
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.confirmedBy, "user_designer");
  const confirmedAgain = await service.confirmJob(first.id, "user_designer");
  assert.equal(confirmedAgain.confirmedAt, confirmed.confirmedAt, "Confirmation is idempotent");

  const second = await service.createJob("reference_source", {
    actorId: "user_designer",
    idempotencyKey: "standardize-click-2",
    modelName: "u2net"
  });
  assert.equal(second.version, 2, "A later run creates V2");
  assert.equal(second.sourceAssetId, first.sourceAssetId, "Versions reuse the immutable source snapshot");
  await assert.rejects(
    () => service.confirmJob(second.id, "user_designer"),
    (error) => error.code === "IMAGE_PROCESSING_STATE_CONFLICT"
  );
  const failed = await service.markFailed(second.id, {
    errorCode: "BACKGROUND_REMOVAL_TIMEOUT",
    errorMessage: "Background removal timed out"
  });
  assert.equal(failed.status, "failed");
  assert.equal(failed.errorCode, "BACKGROUND_REMOVAL_TIMEOUT");

  const third = await service.createJob("reference_source", {
    actorId: "user_designer",
    idempotencyKey: "standardize-click-3",
    modelName: "u2net"
  });
  await repository.updateDatabase((db) => ({
    ...db,
    imageProcessingJobs: db.imageProcessingJobs.map((job) => job.id === third.id ? {
      ...job,
      status: "processing",
      workerId: "dead-worker",
      leaseExpiresAt: "2026-07-26T00:00:00.000Z"
    } : job)
  }));
  const recoveredIds = await service.recoverStaleJobs("2026-07-27T00:00:00.000Z");
  assert.deepEqual(recoveredIds, [third.id]);
  assert.equal((await service.getJob(third.id)).job.status, "queued");

  await assert.rejects(
    () => service.createJob("missing", { actorId: "user_designer" }),
    (error) => error.status === 404 && error.code === "NOT_FOUND"
  );
  await assert.rejects(
    () => service.createJob("reference_gif", { actorId: "user_designer" }),
    (error) => error.status === 400 && error.code === "VALIDATION_ERROR"
  );

  database = await repository.readDatabase();
  assert.equal(database.imageProcessingJobs.length, 3, "V1, failed V2, and recovered V3 remain traceable");
  for (const action of [
    "image_processing.created",
    "image_processing.awaiting_confirmation",
    "image_processing.confirmed",
    "image_processing.failed",
    "image_processing.recovered"
  ]) {
    assert.ok(database.auditLogs.some((entry) => entry.action === action), `Missing audit action ${action}`);
  }

  console.log(JSON.stringify({ ok: true, cases: 27, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
