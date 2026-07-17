const fs = require("fs/promises");
const os = require("os");
const path = require("path");

async function expectReject(action, code, message) {
  try {
    await action();
  } catch (error) {
    if (error?.code !== code) throw new Error(`${message}: expected ${code}, received ${error?.code}`);
    return;
  }
  throw new Error(`${message}: expected rejection`);
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  process.env.STORAGE_DRIVER = "json";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-prompt-optimization-"));
  process.env.PROMPT_AGENT_PROVIDER = "mock";

  const { ensureDatabase, readDatabase, updateDatabase } = require("../repositories/storageRepository");
  const {
    confirmPlan,
    createPromptOptimization,
    generatePlanItems,
    getPromptOptimization,
    savePlanItemPrompt
  } = require("../services/promptOptimizationService");
  const {
    manualApproveVerification,
    verifyGeneratedVersion
  } = require("../services/productFidelityService");

  await ensureDatabase();
  await updateDatabase((db) => ({
    ...db,
    tasks: [{ id: "task_temuglss", title: "Velvet Lip Gloss", workflowType: "suite", imageTypes: ["main"] }],
    assets: [
      { id: "asset_standard", taskId: "task_temuglss", type: "product_standard", url: "/mock/standard.png" },
      { id: "asset_style", taskId: "task_temuglss", type: "reference_layout", url: "/mock/style.png" }
    ]
  }));
  const created = await createPromptOptimization({
    taskId: "task_temuglss",
    productFacts: {
      productName: "Velvet Lip Gloss",
      brand: "FRAME",
      packageText: ["FRAME", "03"],
      skus: [{ id: "03", label: "03 Rose" }],
      sourceAssetIds: ["asset_standard"]
    },
    selectedSlotIds: ["hero", "core_selling_point"],
    styleReferenceAssetIds: ["asset_style"],
    visualStyle: "clean premium beauty"
  }, "designer_1");
  expect(created.plan.status === "draft", "new plan starts as draft");

  const planned = await generatePlanItems(created.plan.id, "designer_1");
  expect(planned.plan.status === "planned", "generated plan enters planned status");
  expect(planned.items.length === 2, "one item is created for each selected slot");
  expect(planned.items.every((item) => item.chinesePrompt.includes("包装文字不得改写")), "locked prompt constraint exists");
  expect(planned.items.every((item) => /^[\x00-\x7F\s\p{P}]+$/u.test(item.englishAdCopy)), "ad copy is English only");
  expect(planned.items.every((item) => item.promptVersion === 1), "generated prompts begin at version one");

  await expectReject(
    () => savePlanItemPrompt(planned.items[0].id, { chinesePrompt: "换成 05 色号" }, "designer_1"),
    "VALIDATION_ERROR",
    "unknown locked fact is rejected"
  );
  const revised = await savePlanItemPrompt(planned.items[0].id, {
    chinesePrompt: `${planned.items[0].chinesePrompt}，增加柔和高光。`
  }, "designer_1");
  expect(revised.promptVersion === 2 && revised.promptRevisions.length === 2, "prompt revision history is retained");

  const confirmed = await confirmPlan(created.plan.id, "designer_1");
  expect(confirmed.status === "confirmed", "complete plan can be confirmed");
  const detail = await getPromptOptimization(created.plan.id);
  expect(detail.items.length === 2 && detail.plan.status === "confirmed", "plan detail is reloadable");

  const database = await readDatabase();
  expect(database.promptOptimizationPlans.length === 1, "plan is persisted");
  expect(database.promptOptimizationItems.length === 2, "items are persisted");
  expect(database.auditLogs.some((entry) => entry.action === "prompt_optimization.confirmed"), "confirmation is audited");

  async function addGeneratedVersion(id, checks) {
    await updateDatabase((db) => ({
      ...db,
      assets: [{
        id: `asset_${id}`,
        taskId: "task_temuglss",
        type: "generated_output",
        url: `/mock/${id}.png`,
        metadata: { fidelityChecks: checks }
      }, ...db.assets],
      generatedVersions: [{
        id,
        taskId: "task_temuglss",
        assetId: `asset_${id}`,
        promptOptimizationItemId: planned.items[0].id,
        verificationStatus: "pending"
      }, ...db.generatedVersions]
    }));
  }

  const matchingChecks = [
    { key: "package_text", required: true, state: "match", score: 0.99 },
    { key: "logo", required: true, state: "match", score: 0.98 },
    { key: "sku", required: true, state: "match", score: 0.97 },
    { key: "product_count", required: true, state: "match", score: 0.97 },
    { key: "package_shape", required: true, state: "match", score: 0.96 },
    { key: "primary_color", required: true, state: "match", score: 0.96 },
    { key: "english_ad_copy", required: true, state: "match", score: 0.95 },
    { key: "image_quality", required: true, state: "match", score: 0.95 }
  ];
  await addGeneratedVersion("version_pass", matchingChecks);
  const passed = await verifyGeneratedVersion("version_pass", "designer_1");
  expect(passed.report.status === "passed", "matching required checks pass fidelity verification");

  await addGeneratedVersion("version_low_score", matchingChecks.map((check) => ({ ...check, score: 0.7 })));
  const lowScore = await verifyGeneratedVersion("version_low_score", "designer_1");
  expect(lowScore.report.status === "manual_review_required", "Low-confidence matches require manual review");

  await addGeneratedVersion("version_fail", [
    ...matchingChecks.filter((check) => check.key !== "package_text"),
    { key: "package_text", required: true, state: "mismatch", score: 0.2, reason: "03 was changed to 05" }
  ]);
  const failed = await verifyGeneratedVersion("version_fail", "designer_1");
  expect(failed.report.status === "failed", "required mismatch fails fidelity verification");

  await addGeneratedVersion("version_unknown", [
    ...matchingChecks.filter((check) => check.key !== "logo"),
    { key: "logo", required: true, state: "unknown", score: 0.5, reason: "Logo is too small to read" }
  ]);
  const unknown = await verifyGeneratedVersion("version_unknown", "designer_1");
  expect(unknown.report.status === "manual_review_required", "uncertain required checks require manual review");
  await expectReject(
    () => manualApproveVerification("version_unknown", "", "designer_1"),
    "VALIDATION_ERROR",
    "manual approval requires a reason"
  );
  const approved = await manualApproveVerification("version_unknown", "Designer compared the physical sample", "designer_1");
  expect(approved.status === "passed" && approved.manualApproval.reason, "manual approval is recorded with a reason");

  console.log(JSON.stringify({ ok: true, cases: 18, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
