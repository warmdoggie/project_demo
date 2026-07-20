const fs = require("fs/promises");
const os = require("os");
const path = require("path");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function expectReject(action, code, message) {
  try {
    await action();
  } catch (error) {
    expect(error?.code === code, `${message}: expected ${code}, received ${error?.code}`);
    return error;
  }
  throw new Error(`${message}: expected rejection`);
}

async function main() {
  process.env.STORAGE_DRIVER = "json";
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-prompt-optimization-"));
  process.env.PROMPT_AGENT_PROVIDER = "mock";

  const { ensureDatabase, readDatabase, updateDatabase } = require("../repositories/storageRepository");
  const promptAgent = require("../agents/temuPromptAgent");
  const { validateCompiledSuite } = require("../services/promptQualityGate");
  const {
    analyzePromptOptimization,
    confirmPlan,
    createPromptOptimization,
    generatePlanItems,
    getPromptOptimization,
    reviewPromptOptimization,
    savePlanItemPrompt,
    startItemGeneration
  } = require("../services/promptOptimizationService");

  await ensureDatabase();
  await updateDatabase((db) => ({
    ...db,
    tasks: [{ id: "task_temugloss", title: "Velvet Lip Gloss", workflowType: "suite", imageTypes: ["main"] }],
    assets: [
      { id: "asset_standard", taskId: "task_temugloss", type: "product_standard", url: "/mock/standard.png" },
      { id: "asset_style", taskId: "task_temugloss", type: "reference_layout", url: "/mock/style.png" }
    ]
  }));

  await expectReject(() => createPromptOptimization({
    taskId: "task_temugloss",
    productFacts: { productName: "Velvet Lip Gloss", sourceAssetIds: ["asset_standard"] },
    selectedSlotIds: ["hero"],
    visualStyle: "x".repeat(5001)
  }, "designer_1"), "INPUT_TOO_LARGE", "Oversized non-fact planner input is rejected before persistence");

  const created = await createPromptOptimization({
    taskId: "task_temugloss",
    productFacts: {
      productName: "Velvet Lip Gloss",
      brand: "FRAME",
      packageText: ["FRAME", "03"],
      skus: [{ id: "03", label: "03 Rose" }],
      claims: ["High shine finish"],
      dimensions: "120 × 20 × 20 mm",
      sourceAssetIds: ["asset_standard"]
    },
    suiteSlots: [
      { slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero" },
      { slotInstanceId: "suite_slot_02", slotIndex: 2, slotType: "core_selling_point" },
      { slotInstanceId: "suite_slot_03", slotIndex: 3, slotType: "dimensions" },
      { slotInstanceId: "suite_slot_04", slotIndex: 4, slotType: "multi_angle" }
    ],
    styleReferenceAssetIds: ["asset_style"],
    visualStyle: "clean premium beauty"
  }, "designer_1");
  expect(created.plan.status === "draft", "New plan starts as draft");
  expect(created.plan.suiteSlots.length === 4, "Ordered slot instances persist on the plan");
  await expectReject(() => generatePlanItems(created.plan.id, "designer_1"), "PLAN_NOT_REVIEWED", "Planning is blocked before analysis and review");
  const analyzed = await analyzePromptOptimization(created.plan.id, "designer_1");
  expect(analyzed.plan.status === "analyzed", "Visual analysis requires review");
  expect(analyzed.plan.productVisualIr && analyzed.plan.styleIr, "Analysis persists Product and Style IR");
  expect(analyzed.plan.claimRegistry.every((claim) => claim.status === "pending"), "Claims remain pending after model analysis");
  expect(analyzed.plan.claimRegistry.every((claim) => claim.copyCandidates[0]?.status === "suggested"), "Copy candidates remain suggestions");
  await expectReject(() => generatePlanItems(created.plan.id, "designer_1"), "PLAN_NOT_REVIEWED", "Planning is blocked before explicit review");
  const reviewed = await reviewPromptOptimization(created.plan.id, {
    verifiedClaimIds: [analyzed.plan.claimRegistry[0].claimId],
    approvedCopies: [{ claimId: analyzed.plan.claimRegistry[0].claimId, copyId: "copy_001", text: "HIGH SHINE FINISH" }]
  }, "designer_1");
  expect(reviewed.plan.status === "reviewed", "Approved facts unlock planning");

  const originalPlanSlots = promptAgent.planSlots;
  let plannerCalls = 0;
  let plannedSlotIds = [];
  promptAgent.planSlots = async (input) => {
    plannerCalls += 1;
    plannedSlotIds = input.slots.map((slot) => slot.id);
    return originalPlanSlots(input);
  };
  const planned = await generatePlanItems(created.plan.id, "designer_1");
  promptAgent.planSlots = originalPlanSlots;

  expect(planned.plan.status === "planned", "Generated plan enters planned status");
  expect(planned.items.length === 4, "One item is created for each selected slot");
  expect(new Set(planned.items.map((item) => item.slotInstanceId)).size === 4, "Prompt items bind to unique slot instances");
  expect(planned.items.every((item, index) => item.slotIndex === index + 1), "Prompt items retain suite order");
  expect(plannerCalls === 1, "Planner and hybrid slots share one model request");
  expect(plannedSlotIds.sort().join(",") === "core_selling_point,hero,multi_angle", "Deterministic slots bypass Qwen");
  expect(planned.items.every((item) => item.chinesePrompt.includes("【产品一致性】")), "Compiled consistency policy is present");
  expect(planned.items.every((item) => /^[\x00-\x7F\s\p{P}]+$/u.test(item.englishAdCopy)), "Advertising copy remains English-only");
  expect(planned.items.every((item) => item.promptVersion === 1), "Generated prompts begin at version one");
  expect(planned.items.every((item) => item.objective), "Every compiled item keeps a review title");
  expect(planned.items.find((item) => item.slotId === "dimensions").creativePlan === null, "Deterministic slots compile without Creative IR");
  expect(planned.items.find((item) => item.slotId === "dimensions").chinesePrompt.includes("120 × 20 × 20 mm"), "Deterministic required facts are injected");
  expect(planned.items.find((item) => item.slotId === "core_selling_point").chinesePrompt.includes("HIGH SHINE FINISH"), "Approved copy reaches the compiler");
  expect(planned.plan.agentRun.resolvedModel === "mock", "Planner model provenance is persisted");
  expect(planned.plan.planningRuns[0].status === "ready", "Successful run is auditable");
  expect(planned.plan.agentRun.usage.available === false, "Missing usage remains unavailable rather than zero");

  const creativeItems = planned.items.filter((item) => item.creativePlan).slice(0, 2);
  const homogeneous = creativeItems.map((item) => ({ ...item, creativePlan: { ...creativeItems[0].creativePlan, slotId: item.slotId } }));
  await expectReject(() => Promise.resolve(validateCompiledSuite(homogeneous)), "VALIDATION_ERROR", "Homogeneous creative suites are rejected");

  promptAgent.planSlots = async () => ({ items: [] });
  await expectReject(() => generatePlanItems(created.plan.id, "designer_1"), "VALIDATION_ERROR", "Failed regeneration is rejected");
  promptAgent.planSlots = originalPlanSlots;
  const afterFailure = await getPromptOptimization(created.plan.id);
  expect(afterFailure.items.length === 4, "Failed regeneration retains usable items");
  expect(afterFailure.items.every((item) => item.promptVersion === 1), "Failed regeneration retains prompt versions");
  expect(afterFailure.plan.planningRuns[0].status === "failed", "Failed run is auditable");
  expect(afterFailure.plan.planningRuns[0].validationErrors[0].details.expected === 3, "Failed run retains sanitized expected planner count");
  expect(afterFailure.plan.planningRuns[0].validationErrors[0].details.received === 0, "Failed run retains sanitized received planner count");
  expect(!JSON.stringify(afterFailure.plan.planningRuns[0]).includes("Authorization"), "Run record contains no headers");

  const assetLossPlan = await createPromptOptimization({
    taskId: "task_temugloss",
    productFacts: { productName: "Velvet Lip Gloss", brand: "FRAME", sourceAssetIds: ["asset_standard"] },
    selectedSlotIds: ["hero"]
  }, "designer_1");
  const analyzedAssetLossPlan = await analyzePromptOptimization(assetLossPlan.plan.id, "designer_1");
  await reviewPromptOptimization(assetLossPlan.plan.id, { verifiedClaimIds: [], approvedCopies: [] }, "designer_1");
  await updateDatabase((db) => ({ ...db, assets: db.assets.filter((asset) => asset.id !== "asset_standard") }));
  let paidPlannerCalls = 0;
  promptAgent.planSlots = async () => { paidPlannerCalls += 1; return originalPlanSlots(...arguments); };
  await expectReject(() => generatePlanItems(assetLossPlan.plan.id, "designer_1"), "ASSET_REQUIRED", "Lost standard assets fail before provider selection");
  promptAgent.planSlots = originalPlanSlots;
  expect(paidPlannerCalls === 0, "Asset preflight failure must make zero planner calls");
  await updateDatabase((db) => ({ ...db, assets: [{ id: "asset_standard", taskId: "task_temugloss", type: "product_standard", url: "/mock/standard.png" }, ...db.assets] }));

  await expectReject(
    () => savePlanItemPrompt(planned.items[0].id, { chinesePrompt: "Replace locked facts" }, "designer_1"),
    "VALIDATION_ERROR",
    "Edits that remove locked facts are rejected"
  );
  const revised = await savePlanItemPrompt(planned.items[0].id, { chinesePrompt: `${planned.items[0].chinesePrompt}\n增加柔和高光。` }, "designer_1");
  expect(revised.promptVersion === 2 && revised.promptRevisions.length === 2, "Prompt revision history is retained");

  const confirmed = await confirmPlan(created.plan.id, "designer_1");
  expect(confirmed.status === "confirmed", "Complete plan can be confirmed");
  const detail = await getPromptOptimization(created.plan.id);
  expect(detail.items.length === 4 && detail.plan.status === "confirmed", "Plan detail is reloadable");

  process.env.AI_PROVIDER = "gemini";
  const revisedGeneration = await startItemGeneration(revised.id, {}, "designer_1");
  expect(revisedGeneration.job.prompt.userPrompt.includes("增加柔和高光"), "Saved prompt revisions must reach image generation");
  const generated = await startItemGeneration(planned.items[1].id, {}, "designer_1");
  expect(generated.job.modelConfig.provider === "gemini", "Image generation keeps its independent provider");
  expect(generated.job.prompt.userPrompt === planned.items[1].renderedPromptText, "Generation receives compiled prompt text");
  expect(planned.items[1].negativeInstructions.length > 0, "Compiled item retains structured negative instructions");
  const repeated = await startItemGeneration(planned.items[1].id, {}, "designer_1");
  expect(repeated.job.id === generated.job.id, "Initial generation remains idempotent");
  const regenerated = await startItemGeneration(planned.items[1].id, { regenerate: true }, "designer_1");
  expect(regenerated.job.id !== generated.job.id, "Explicit regeneration creates a new attempt");

  await updateDatabase((db) => ({
    ...db,
    promptOptimizationItems: db.promptOptimizationItems.map((item) => item.id === planned.items[1].id
      ? { ...item, versions: { ...item.versions, providerAdapterVersion: "legacy-adapter-v0" } }
      : item)
  }));
  await expectReject(() => startItemGeneration(planned.items[1].id, { regenerate: true }, "designer_1"), "PROMPT_PLAN_STALE", "Version changes invalidate a compiled item");
  await updateDatabase((db) => ({
    ...db,
    promptOptimizationItems: db.promptOptimizationItems.map((item) => item.id === planned.items[1].id
      ? { ...item, versions: planned.items[1].versions }
      : item)
  }));

  await updateDatabase((db) => ({
    ...db,
    promptOptimizationPlans: db.promptOptimizationPlans.map((plan) => plan.id === created.plan.id
      ? { ...plan, factsSnapshot: { ...plan.factsSnapshot, brand: "CHANGED" } }
      : plan)
  }));
  await expectReject(() => startItemGeneration(planned.items[1].id, { regenerate: true }, "designer_1"), "PROMPT_PLAN_STALE", "Changed facts invalidate the compiled plan");

  const database = await readDatabase();
  expect(database.promptOptimizationPlans.length === 2, "Plans are persisted");
  expect(database.promptOptimizationItems.length === 4, "Compiled items are persisted");
  expect(database.auditLogs.some((entry) => entry.action === "prompt_optimization.confirmed"), "Confirmation is audited");

  console.log(JSON.stringify({ ok: true, cases: 40, storageDir: process.env.STORAGE_DIR }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
