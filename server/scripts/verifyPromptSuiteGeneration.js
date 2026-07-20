const fs = require("fs/promises");
const os = require("os");
const path = require("path");

let cases = 0;
function expect(condition, message) {
  cases += 1;
  if (!condition) throw new Error(message);
}

async function expectReject(action, code, message) {
  try {
    await action();
  } catch (error) {
    expect(error?.code === code, `${message}: expected ${code}, received ${error?.code}`);
    return;
  }
  throw new Error(`${message}: expected rejection`);
}

async function main() {
  process.env.STORAGE_DRIVER = "json";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-prompt-suite-generation-"));
  process.env.PROMPT_AGENT_PROVIDER = "mock";
  process.env.AI_PROVIDER = "mock";

  const { ensureDatabase, updateDatabase } = require("../repositories/storageRepository");
  const {
    analyzePromptOptimization,
    confirmPlan,
    createPromptOptimization,
    generatePlanItems,
    reviewPromptOptimization
  } = require("../services/promptOptimizationService");
  const { startPromptSuiteGeneration } = require("../services/promptSuiteGenerationService");

  await ensureDatabase();
  await updateDatabase((db) => ({
    ...db,
    tasks: [{ id: "task_suite", title: "Six Slot Lip Color", platform: "TEMU", workflowType: "suite", imageTypes: [] }],
    assets: [{ id: "asset_standard", taskId: "task_suite", type: "product_standard", url: "/mock/standard.png" }]
  }));

  const created = await createPromptOptimization({
    taskId: "task_suite",
    productFacts: {
      productName: "Six Slot Lip Color",
      brand: "FRAME",
      claims: ["Visible color payoff"],
      dimensions: "10 ml; 12 × 24 × 85 mm",
      sourceAssetIds: ["asset_standard"]
    },
    suiteSlots: [
      { slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero" },
      { slotInstanceId: "suite_slot_02", slotIndex: 2, slotType: "core_selling_point" },
      { slotInstanceId: "suite_slot_03", slotIndex: 3, slotType: "usage_scene" },
      { slotInstanceId: "suite_slot_04", slotIndex: 4, slotType: "product_detail" },
      { slotInstanceId: "suite_slot_05", slotIndex: 5, slotType: "comparison" },
      { slotInstanceId: "suite_slot_06", slotIndex: 6, slotType: "dimensions" }
    ]
  }, "designer_1");

  await expectReject(
    () => startPromptSuiteGeneration(created.plan.id, {}, "designer_1"),
    "PLAN_NOT_CONFIRMED",
    "Draft plans cannot start suite generation"
  );

  const analyzed = await analyzePromptOptimization(created.plan.id, "designer_1");
  const claim = analyzed.plan.claimRegistry[0];
  await reviewPromptOptimization(created.plan.id, {
    verifiedClaimIds: [claim.claimId],
    approvedCopies: [{ claimId: claim.claimId, copyId: "copy_suite", text: "VISIBLE COLOR" }]
  }, "designer_1");
  const planned = await generatePlanItems(created.plan.id, "designer_1");
  await confirmPlan(created.plan.id, "designer_1");

  const result = await startPromptSuiteGeneration(created.plan.id, {}, "designer_1");
  expect(result.jobs.length === 6, "Confirmed suite must start six jobs");
  expect(result.jobs.every((entry) => entry.job.requestedCount === 1), "Each slot job must request exactly one output");
  expect(new Set(result.jobs.map((entry) => entry.job.id)).size === 6, "Slots must not share a Generation Job");
  expect(new Set(result.jobs.map((entry) => entry.job.canvasSlotId)).size === 6, "Jobs must bind to distinct slot instances");
  expect(result.jobs.every((entry) => entry.job.promptOptimizationItemId), "Every job must retain its Prompt item");
  expect(
    result.jobs.every((entry) => entry.job.prompt.negativeInstructions.some((item) => item.code === "NO_SUITE_CONTACT_SHEET")),
    "Every job must retain the contact-sheet guard"
  );
  expect(result.jobs.map((entry) => entry.slotIndex).join(",") === "1,2,3,4,5,6", "Suite jobs must retain display order");

  const repeated = await startPromptSuiteGeneration(created.plan.id, {}, "designer_1");
  expect(
    repeated.jobs.every((entry, index) => entry.job.id === result.jobs[index].job.id),
    "Initial suite start must be idempotent per slot"
  );

  const regenerated = await startPromptSuiteGeneration(created.plan.id, { regenerateSlotIds: ["suite_slot_03"] }, "designer_1");
  expect(regenerated.jobs.length === 1, "Targeted regeneration must start only the selected position");
  expect(regenerated.jobs[0].slotInstanceId === "suite_slot_03", "Targeted regeneration must retain position identity");
  const originalThird = result.jobs.find((entry) => entry.slotInstanceId === "suite_slot_03");
  expect(regenerated.jobs[0].job.id !== originalThird.job.id, "Targeted regeneration must create a new attempt");
  expect(planned.items.length === 6, "Fixture must compile one Prompt item per position");

  await updateDatabase((db) => ({
    ...db,
    promptOptimizationItems: db.promptOptimizationItems.filter((item) => item.slotInstanceId !== "suite_slot_06")
  }));
  await expectReject(
    () => startPromptSuiteGeneration(created.plan.id, {}, "designer_1"),
    "PLAN_INCOMPLETE",
    "Incomplete suites cannot start"
  );

  console.log(JSON.stringify({ ok: true, cases, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
