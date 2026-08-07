const assert = require("assert/strict");
const {
  actorFixtures,
  baseWorkspaceDatabase,
  clone,
  installStorageFixture
} = require("./workspaceIsolationTestHarness");

const SUBMISSION_ID = "3d25f350-6c35-4f7f-9121-d8086909cc48";
const PRODUCT_SUBMISSION_ID = "88b7445e-7b5d-47c2-a976-4ab501679357";

function productCardRequest() {
  return {
    task: {
      title: "Lip set from product card",
      workflowType: "suite",
      clientSubmissionId: PRODUCT_SUBMISSION_ID,
      brief: {
        productCardSource: {
          productCardId: "card_lip",
          productSkuIds: ["sku_lip"],
          productImageIds: ["image_lip"]
        }
      }
    },
    expectedSelection: {
      card: { id: "card_lip", updatedAt: "2026-08-07T01:00:00.000Z" },
      skus: [{ id: "sku_lip", updatedAt: "2026-08-07T01:00:00.000Z" }],
      images: [{ id: "image_lip", updatedAt: "2026-08-07T01:00:00.000Z" }]
    }
  };
}

async function main() {
  const database = { current: baseWorkspaceDatabase() };
  Object.assign(database.current, {
    productCards: [{ id: "card_lip", status: "active", updatedAt: "2026-08-07T01:00:00.000Z" }],
    productSkus: [{ id: "sku_lip", productCardId: "card_lip", status: "active", updatedAt: "2026-08-07T01:00:00.000Z" }],
    productImages: [{
      id: "image_lip", productCardId: "card_lip", productSkuId: "sku_lip", role: "primary",
      status: "active", storageType: "oss", url: "https://objects.example/lip.png", fileName: "lip.png",
      mimeType: "image/png", updatedAt: "2026-08-07T01:00:00.000Z"
    }]
  });
  const restoreStorage = installStorageFixture(database);
  const taskService = require("../services/taskService");
  const generationService = require("../services/generationService");
  const { userA, userB } = actorFixtures;

  try {
    const first = await taskService.createTask({
      title: "Lip set", workflowType: "suite", clientSubmissionId: SUBMISSION_ID
    }, userA);
    assert.equal(first.submissionStatus, "preparing");
    assert.match(first.submissionFingerprint, /^[a-f0-9]{64}$/);

    const duplicate = await taskService.createTask({
      title: "Lip set", workflowType: "suite", clientSubmissionId: SUBMISSION_ID
    }, userA);
    assert.equal(duplicate.id, first.id, "same owner and submission ID reuse a task reservation");
    assert.equal(database.current.tasks.filter((task) => task.clientSubmissionId === SUBMISSION_ID && task.ownerUserId === userA.id).length, 1);

    const beforeConflict = clone(database.current);
    await assert.rejects(
      () => taskService.createTask({ title: "Changed", workflowType: "suite", clientSubmissionId: SUBMISSION_ID }, userA),
      (error) => error.status === 409 && error.code === "SUBMISSION_IDEMPOTENCY_CONFLICT"
    );
    assert.deepEqual(database.current, beforeConflict, "a conflicting reservation has no audit or database side effect");

    const otherOwner = await taskService.createTask({
      title: "Other owner's lip set", workflowType: "suite", clientSubmissionId: SUBMISSION_ID
    }, userB);
    assert.notEqual(otherOwner.id, first.id, "another owner may reuse the UUID without seeing the first task");
    assert.equal(otherOwner.ownerUserId, userB.id);

    const productFirst = await taskService.createTaskFromProductCard(productCardRequest(), userA);
    const productDuplicate = await taskService.createTaskFromProductCard(productCardRequest(), userA);
    assert.equal(productDuplicate.task.id, productFirst.task.id, "product-card retry reuses its task");
    assert.deepEqual(productDuplicate.assets.map((asset) => asset.id), productFirst.assets.map((asset) => asset.id));
    assert.equal(database.current.assets.filter((asset) => asset.taskId === productFirst.task.id).length, 1, "product-card retry does not duplicate assets");

    const generationInput = {
      imageType: "main",
      requestedCount: 1,
      prompt: { userPrompt: "Generate the Lip set" },
      modelConfig: { provider: "mock" },
      idempotencyKey: `${SUBMISSION_ID}:generation:main`
    };
    await assert.rejects(
      () => generationService.createGenerationJob(first.id, { ...generationInput, idempotencyKey: "" }, userA),
      (error) => error.status === 400 && error.code === "VALIDATION_ERROR"
    );
    const generation = await generationService.createGenerationJob(first.id, generationInput, userA);
    const generationDuplicate = await generationService.createGenerationJob(first.id, generationInput, userA);
    assert.equal(generationDuplicate.job.id, generation.job.id, "generation retry reuses its job");
    assert.equal(database.current.generationJobs.filter((job) => job.taskId === first.id).length, 1);
    assert.equal((await taskService.getTaskById(first.id)).submissionStatus, "queued");

    const parallelTask = await taskService.createTask({
      title: "Concurrent Lip set", workflowType: "suite", clientSubmissionId: "1f3754a2-6c95-44b9-8ef9-a6a958d9d5d6"
    }, userA);
    const parallelInput = {
      ...generationInput,
      idempotencyKey: "1f3754a2-6c95-44b9-8ef9-a6a958d9d5d6:generation:main"
    };
    const [parallelFirst, parallelDuplicate] = await Promise.all([
      generationService.createGenerationJob(parallelTask.id, parallelInput, userA),
      generationService.createGenerationJob(parallelTask.id, parallelInput, userA)
    ]);
    assert.equal(parallelDuplicate.job.id, parallelFirst.job.id, "concurrent retries reuse the same generation job");
    assert.equal(database.current.generationJobs.filter((job) => job.taskId === parallelTask.id).length, 1);

    process.stdout.write(`${JSON.stringify({ ok: true, cases: 14 })}\n`);
  } finally {
    restoreStorage();
  }
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
