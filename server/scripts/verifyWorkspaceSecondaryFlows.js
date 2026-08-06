const assert = require("assert/strict");
const { actorFixtures, baseWorkspaceDatabase, clone, installStorageFixture } = require("./workspaceIsolationTestHarness");

function fixture() {
  const db = baseWorkspaceDatabase();
  db.tasks = db.tasks.map((task) => task.id === "task_legacy" ? task : { ...task, workflowType: "precision", imageTypes: ["main"] });
  db.assets = [
    { id: "asset_a", taskId: "task_a", type: "source_image", fileName: "a.png", mimeType: "image/png", url: "/a.png", metadata: { precisionItemId: "precision_a" } },
    { id: "asset_b", taskId: "task_b", type: "source_image", fileName: "b.png", mimeType: "image/png", url: "/b.png", metadata: { precisionItemId: "precision_b" } }
  ];
  db.promptOptimizationPlans = [
    { id: "plan_a", taskId: "task_a", status: "confirmed", factsSnapshot: { sourceAssetIds: ["asset_a"], lockedText: [], claims: [] }, styleReferenceAssetIds: [], selectedSlotIds: ["main"], suiteSlots: [{ slotType: "main" }], claimRegistry: [], promptExecutions: [] },
    { id: "plan_b", taskId: "task_b", status: "confirmed", factsSnapshot: { sourceAssetIds: ["asset_b"], lockedText: [], claims: [] }, styleReferenceAssetIds: [], selectedSlotIds: ["main"], suiteSlots: [{ slotType: "main" }], claimRegistry: [], promptExecutions: [] }
  ];
  db.promptOptimizationItems = [
    { id: "prompt_a", planId: "plan_a", taskId: "task_a", slotType: "main", promptVersion: 1, chinesePrompt: "A", renderedPromptText: "A", englishAdCopy: "A", standardAssetIds: ["asset_a"], assetManifest: [{ assetId: "asset_a" }], negativeInstructions: [], lockedFacts: [], promptRevisions: [] },
    { id: "prompt_b", planId: "plan_b", taskId: "task_b", slotType: "main", promptVersion: 1, chinesePrompt: "B", renderedPromptText: "B", englishAdCopy: "B", standardAssetIds: ["asset_b"], assetManifest: [{ assetId: "asset_b" }], negativeInstructions: [], lockedFacts: [], promptRevisions: [] }
  ];
  db.precisionItems = [
    { id: "precision_a", taskId: "task_a", title: "A", imageType: "main", status: "ready" },
    { id: "precision_b", taskId: "task_b", title: "B", imageType: "main", status: "ready" }
  ];
  db.generatedVersions = [
    { id: "version_a", taskId: "task_a", precisionItemId: "precision_a", assetId: "asset_a" },
    { id: "version_b", taskId: "task_b", precisionItemId: "precision_b", assetId: "asset_b" }
  ];
  db.imageProcessingJobs = [
    { id: "image_job_a", requestedSourceAssetId: "asset_a", sourceAssetId: "asset_a", outputAssetIds: [], status: "awaiting_confirmation", createdBy: "user_a" },
    { id: "image_job_b", requestedSourceAssetId: "asset_b", sourceAssetId: "asset_b", outputAssetIds: [], status: "awaiting_confirmation", createdBy: "user_b" }
  ];
  return db;
}

async function expectError(action, status, code) {
  await assert.rejects(action, (error) => error.status === status && error.code === code);
}

async function main() {
  const { userA, admin } = actorFixtures;
  const database = { current: fixture() };
  const restore = installStorageFixture(database);
  let cases = 0;
  const check = async (action) => { await action(); cases += 1; };
  const rejected = async (action, status, code) => {
    const before = clone(database.current);
    await expectError(action, status, code);
    assert.deepEqual(database.current, before);
  };

  try {
    for (const path of ["../services/promptOptimizationService", "../services/promptSuiteGenerationService", "../services/precisionWorkflowService", "../services/imageProcessingService"]) delete require.cache[require.resolve(path)];
    const prompt = require("../services/promptOptimizationService");
    const suite = require("../services/promptSuiteGenerationService");
    const precision = require("../services/precisionWorkflowService");
    const image = require("../services/imageProcessingService");

    const promptWrites = [
      (actor) => prompt.createPromptOptimization({ taskId: "task_b" }, actor),
      (actor) => prompt.analyzePromptOptimization("plan_b", actor),
      (actor) => prompt.reviewPromptOptimization("plan_b", {}, actor),
      (actor) => prompt.generatePlanItems("plan_b", actor),
      (actor) => prompt.savePlanItemPrompt("prompt_b", {}, actor),
      (actor) => prompt.confirmPlan("plan_b", actor),
      (actor) => prompt.startItemGeneration("prompt_b", {}, actor),
      (actor) => suite.startPromptSuiteGeneration("plan_b", {}, actor)
    ];
    for (const operation of promptWrites) {
      await check(() => rejected(() => operation(userA), 404, "NOT_FOUND"));
      await check(() => rejected(() => operation(admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    }
    await check(() => expectError(() => prompt.getPromptOptimization("plan_b", userA), 404, "NOT_FOUND"));
    await check(async () => assert.equal((await prompt.getPromptOptimization("plan_b", admin)).plan.id, "plan_b"));

    const precisionWrites = [
      (actor) => precision.createPrecisionItem("task_b", {}, actor),
      (actor) => precision.updatePrecisionItem("precision_b", {}, actor),
      (actor) => precision.registerSourceVersion("precision_b", {}, actor),
      (actor) => precision.registerManualVersion("precision_b", {}, actor),
      (actor) => precision.recordPerformanceFeedback("precision_b", {}, actor),
      (actor) => precision.createExactEditOperation("precision_b", {}, actor)
    ];
    for (const operation of precisionWrites) {
      await check(() => rejected(() => operation(userA), 404, "NOT_FOUND"));
      await check(() => rejected(() => operation(admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    }

    await check(() => rejected(() => image.createJob("asset_b", {}, userA), 404, "NOT_FOUND"));
    await check(() => rejected(() => image.createJob("asset_b", {}, admin), 403, "READ_ONLY_ADMIN_ACCESS"));
    await check(() => expectError(() => image.getJob("image_job_b", userA), 404, "NOT_FOUND"));
    await check(async () => assert.equal((await image.getJob("image_job_b", admin)).job.id, "image_job_b"));
    await check(() => rejected(() => image.confirmJob("image_job_b", userA), 404, "NOT_FOUND"));
    await check(() => rejected(() => image.confirmJob("image_job_b", admin), 403, "READ_ONLY_ADMIN_ACCESS"));

    await check(async () => assert.equal((await prompt.createPromptOptimization({
      taskId: "task_a",
      productFacts: { productName: "Owned product", sourceAssetIds: ["asset_a"] },
      selectedSlotIds: ["hero"]
    }, userA)).plan.createdBy, "user_a"));
    await check(async () => assert.equal((await precision.createPrecisionItem("task_a", { title: "Owned", imageType: "main", outputSize: "1x1", productionGoal: "test" }, userA)).createdBy, "user_a"));
    await check(async () => assert.equal((await image.createJob("asset_a", {}, userA)).createdBy, "user_a"));
    await check(async () => {
      await expectError(() => prompt.createPromptOptimization({ taskId: "task_a" }), 401, "UNAUTHORIZED");
      database.current.promptOptimizationItems.push({ ...database.current.promptOptimizationItems[0], id: "prompt_inconsistent", planId: "plan_b" });
      await expectError(() => prompt.savePlanItemPrompt("prompt_inconsistent", {}, userA), 404, "NOT_FOUND");
      database.current.promptOptimizationItems = database.current.promptOptimizationItems.filter((item) => item.id !== "prompt_inconsistent");
    });
    await check(async () => {
      database.current.promptOptimizationItems.push({ ...database.current.promptOptimizationItems[1], id: "prompt_read_inconsistent", planId: "plan_a" });
      await expectError(() => prompt.getPromptOptimization("plan_a", userA), 404, "NOT_FOUND");
      await expectError(() => prompt.getPromptOptimization("plan_a", admin), 409, "OWNERSHIP_INCONSISTENT");
      database.current.promptOptimizationItems = database.current.promptOptimizationItems.filter((item) => item.id !== "prompt_read_inconsistent");
    });
    await check(() => expectError(() => precision.createPrecisionItem("task_a", {}), 401, "UNAUTHORIZED"));
    await check(() => expectError(() => image.createJob("asset_a", {}), 401, "UNAUTHORIZED"));

    assert.equal(cases, 43);
    console.log(JSON.stringify({ ok: true, cases }, null, 2));
  } finally {
    restore();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
