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

  const { ensureDatabase, readDatabase } = require("../repositories/storageRepository");
  const {
    confirmPlan,
    createPromptOptimization,
    generatePlanItems,
    getPromptOptimization,
    savePlanItemPrompt
  } = require("../services/promptOptimizationService");

  await ensureDatabase();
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

  console.log(JSON.stringify({ ok: true, cases: 12, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
