const fs = require("fs/promises");
const os = require("os");
const path = require("path");

let cases = 0;
function expect(condition, message) {
  cases += 1;
  if (!condition) throw new Error(message);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
  process.env.VISUAL_ANALYZER_PROVIDER = "mock";
  process.env.CREATIVE_PLANNER_PROVIDER = "mock";
  process.env.COPY_AGENT_PROVIDER = "mock";
  process.env.AI_PROVIDER = "mock";
  process.env.TOS_API_KEY = "prompt-suite-tos-contract-key";
  process.env.PROMPT_PIPELINE_DEFAULT = "legacy_v5";
  process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";

  const { ensureDatabase, readDatabase, updateDatabase } = require("../repositories/storageRepository");
  const generationService = require("../services/generationService");
  const { compileIdentityExecutionPackage } = require("../services/canonicalIdentityExecutionPackage");
  const promptOptimizationService = require("../services/promptOptimizationService");
  const promptSuiteGenerationService = require("../services/promptSuiteGenerationService");
  const actor = { id: "designer_1", role: "designer" };
  const asActor = (service, method, arity) => (...input) => service[method](...input.slice(0, arity), actor);
  const analyzePromptOptimization = asActor(promptOptimizationService, "analyzePromptOptimization", 1);
  const confirmPlan = asActor(promptOptimizationService, "confirmPlan", 1);
  const createPromptOptimization = asActor(promptOptimizationService, "createPromptOptimization", 1);
  const generatePlanItems = asActor(promptOptimizationService, "generatePlanItems", 1);
  const reviewPromptOptimization = asActor(promptOptimizationService, "reviewPromptOptimization", 2);
  const savePlanItemPrompt = asActor(promptOptimizationService, "savePlanItemPrompt", 2);
  const startPromptSuiteGeneration = asActor(promptSuiteGenerationService, "startPromptSuiteGeneration", 2);
  let buildPromptSuiteTaskView;
  try {
    ({ buildPromptSuiteTaskView } = require("../services/promptSuiteTaskView"));
  } catch (error) {
    buildPromptSuiteTaskView = undefined;
  }

  await ensureDatabase();
  expect(typeof buildPromptSuiteTaskView === "function", "Task detail exposes a Prompt-suite projection builder");
  const projected = buildPromptSuiteTaskView({
    items: [
      { id: "item_1", slotInstanceId: "suite_slot_01", slotIndex: 1, slotType: "hero" },
      { id: "item_2", slotInstanceId: "suite_slot_02", slotIndex: 2, slotType: "usage_scene" }
    ],
    jobs: [
      { id: "job_old", promptOptimizationItemId: "item_1", canvasSlotId: "suite_slot_01", createdAt: "2026-01-01", status: "succeeded", slots: [{ id: "slot_old", status: "succeeded", index: 1 }] },
      { id: "job_latest", promptOptimizationItemId: "item_1", canvasSlotId: "suite_slot_01", createdAt: "2026-01-02", status: "failed", slots: [{ id: "slot_latest", status: "failed", index: 1, errorMessage: "model denied" }] },
      { id: "job_second", promptOptimizationItemId: "item_2", canvasSlotId: "suite_slot_02", createdAt: "2026-01-01", status: "succeeded", slots: [{ id: "slot_second", status: "succeeded", index: 1 }] }
    ],
    versions: [
      { id: "version_old", jobId: "job_old", slotId: "slot_old", assetId: "asset_old" },
      { id: "version_second", jobId: "job_second", slotId: "slot_second", assetId: "asset_second", verificationStatus: "passed", verificationScore: 0.98 }
    ]
  });
  expect(projected.entries.map((entry) => entry.slotIndex).join(",") === "1,2", "Prompt-suite projection preserves canvas order");
  expect(projected.entries[0].jobId === "job_latest" && projected.entries[0].status === "failed", "Prompt-suite projection selects the latest attempt and retains failure state");
  expect(projected.entries[0].versionId === null && projected.entries[1].versionId === "version_second", "Prompt-suite projection maps versions only from each latest Job");
  expect(projected.entries[1].verificationStatus === "passed" && projected.entries[1].verificationScore === 0.98, "Prompt-suite projection carries fidelity status and score into the canvas");
  const identityAsset = { id: "asset_standard", taskId: "task_suite", type: "product_standard", url: "/mock/standard.png" };
  const identityReference = { assetId: "asset_standard", role: "canonical_product_identity", order: 0 };
  const identityConcept = { conceptId: "identity-contract", bigIdea: "Exact product identity", visualMetaphor: "The product anchors the scene" };
  const identityAssignment = { slotInstanceId: "hero:1", viewAngle: "front", compositionFamily: "single_focus", contactMode: "none" };
  const identityCreativePlan = {
    slotType: "hero", slotInstanceId: "hero:1", slotIndex: 1, conceptId: identityConcept.conceptId,
    diversityAssignment: identityAssignment, layoutIr: { layoutFamily: "single_focus" },
    copy: { source: "none", text: null, factRef: null }
  };
  const identityVersions = {
    compilerVersion: "identity-creative-compiler-v1",
    identitySchemaVersion: "product-identity-ir-v2",
    creativeSchemaVersion: "identity-creative-item-v1",
    layoutSchemaVersion: "layout-ir-v1"
  };
  const identityPlan = {
    id: "plan_identity_contract", taskId: "task_suite", status: "confirmed", pipelineVersion: "identity_creative_v1",
    creativeRevision: 2,
    suiteSlots: [{ slotInstanceId: "hero:1", slotIndex: 1, slotType: "hero", userDirection: "" }],
    factsSnapshot: { productName: "Six Slot Lip Color", skuFacts: [] }, claimRegistry: [],
    productIdentityIr: {
      schemaVersion: "product-identity-ir-v2", referenceAssets: [identityReference],
      components: [{ componentId: "product_body", name: "Product body", geometry: "verified pack", proportions: "verified proportions", material: "verified material", color: "verified color", evidence: [{ assetId: "asset_standard", region: [0, 0, 1, 1] }] }],
      relations: [], textAnchors: [], logoAnchors: [], colorRegions: [], materialRegions: [], verifiedFacts: {},
      mustPreserve: ["product_body"], allowedChanges: []
    },
    productVisualIr: { productCount: 1 }, styleIr: null, styleReferenceAssetIds: [],
    conceptSet: { concepts: [identityConcept] }, diversityAssignments: [identityAssignment],
    hardRequirementSnapshot: { bySlot: { "hero:1": {} } }, versionBundle: identityVersions
  };
  const identityCompiled = compileIdentityExecutionPackage({
    plan: identityPlan,
    creativeItem: identityCreativePlan,
    concept: identityConcept,
    assets: [{ ...identityAsset, ...identityReference }],
    hardRequirements: {},
    versions: identityVersions
  });
  const identityItem = {
    id: "item_identity_contract", planId: identityPlan.id, taskId: "task_suite", pipelineVersion: "identity_creative_v1",
    creativeRevision: 2,
    slotType: "hero", slotInstanceId: "hero:1", slotIndex: 1, conceptId: identityConcept.conceptId,
    diversityAssignment: identityAssignment, layoutIr: identityCreativePlan.layoutIr, copy: identityCreativePlan.copy,
    hardRequirements: {}, creativePlan: identityCreativePlan, ...identityCompiled,
    chinesePrompt: identityCompiled.renderedPromptText,
    negativePrompt: identityCompiled.negativeInstructions.map((instruction) => instruction.text || instruction).join("，"),
    lockedFacts: ["product_body"], standardAssetIds: ["asset_standard"], styleReferenceAssetIds: [], englishAdCopy: "",
    promptVersion: 1
  };
  await updateDatabase((db) => ({
    ...db,
    tasks: [{ id: "task_suite", title: "Six Slot Lip Color", platform: "TEMU", workflowType: "suite", imageTypes: [], ownerUserId: actor.id, ownershipState: "owned" }],
    assets: [identityAsset],
    promptOptimizationPlans: [identityPlan],
    promptOptimizationItems: [
      { ...identityItem, id: "item_identity_stale", creativeRevision: 1, status: "stale" },
      identityItem
    ]
  }));

  process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "true";
  const versionedJobInput = {
    requestedCount: 1,
    imageType: "main",
    inputAssetIds: ["asset_standard"],
    promptOptimizationItemId: "item_identity_contract",
    prompt: {
      userPrompt: identityCompiled.renderedPromptText,
      renderedPromptText: identityCompiled.renderedPromptText,
      negativeInstructions: identityCompiled.negativeInstructions.map((instruction) => instruction.text || instruction),
      assetManifest: identityCompiled.assetManifest,
      inputFingerprint: identityCompiled.inputFingerprint
    },
    pipelineVersion: "identity_creative_v1",
    compilerVersion: "identity-creative-compiler-v1",
    identitySchemaVersion: "product-identity-ir-v2",
    providerContractVersion: "nano-banana-generation-v1",
    operationMode: "guided_edit",
    assetRoles: { sourceImageId: "asset_standard", replacementReferenceIds: [], referenceIds: [] },
    lockedElements: ["canonical product identity"],
    allowedChanges: ["creative scene and layout only"],
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1", resolution: "2K" }
  };
  const { job: versionedJob } = await generationService.createGenerationJob("task_suite", versionedJobInput, actor);
  expect(versionedJob.modelConfig.resolution === "2K", "Generation jobs preserve model resolution");
  expect(versionedJob.pipelineVersion === "identity_creative_v1", "Generation jobs preserve the selected pipeline version");
  expect(versionedJob.compilerVersion === "identity-creative-compiler-v1", "Generation jobs preserve the compiler version");
  expect(versionedJob.identitySchemaVersion === "product-identity-ir-v2", "Generation jobs preserve the identity schema version");
  expect(versionedJob.providerContractVersion === "nano-banana-generation-v1", "Generation jobs preserve the provider contract version");
  const currentRevisionSuite = await startPromptSuiteGeneration(identityPlan.id, {}, "designer_1");
  expect(currentRevisionSuite.jobs.length === 1
    && currentRevisionSuite.jobs[0].job.promptOptimizationItemId === identityItem.id,
  "Identity suite generation ignores auditable stale Prompt Items and uses only the confirmed current revision");
  process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";
  await expectReject(
    () => generationService.createGenerationJob("task_suite", versionedJobInput, actor),
    "PIPELINE_DISABLED",
    "Disabled identity pipeline rejects new generation jobs"
  );
  const jobsBeforeUnsupportedPipeline = (await readDatabase()).generationJobs.length;
  await expectReject(
    () => generationService.createGenerationJob("task_suite", {
      ...versionedJobInput,
      pipelineVersion: "typo",
      operationMode: "generate"
    }, actor),
    "UNSUPPORTED_PIPELINE",
    "Unsupported pipeline rejects direct generation job creation"
  );
  expect((await readDatabase()).generationJobs.length === jobsBeforeUnsupportedPipeline,
    "Unsupported pipeline creates no generation job");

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
  const reviewInput = {
    verifiedClaimIds: [claim.claimId],
    approvedCopies: [{ claimId: claim.claimId, copyId: "copy_suite", text: "VISIBLE COLOR" }]
  };
  await reviewPromptOptimization(created.plan.id, reviewInput, "designer_1");
  let planned = await generatePlanItems(created.plan.id, "designer_1");
  const analysisExecutionIds = planned.plan.promptExecutions
    .filter((execution) => execution.kind === "analysis")
    .map((execution) => execution.id);
  await reviewPromptOptimization(created.plan.id, {
    ...reviewInput,
    reviewedObservations: {
      product: ["外形：人工确认的细长圆柱形管身"],
      style: ["构图：人工确认的居中商业构图"]
    }
  }, "designer_1");
  planned = await generatePlanItems(created.plan.id, "designer_1");
  expect(planned.items.every((item) => item.promptVersion === 2),
    "Returning to saved analysis after Prompt generation creates a new Prompt revision");
  expect(planned.plan.promptExecutions.filter((execution) => execution.kind === "analysis").map((execution) => execution.id).join(",") === analysisExecutionIds.join(","),
    "Editing saved analysis regenerates Prompts without rerunning product analysis");
  const savedSuiteItem = await savePlanItemPrompt(planned.items[0].id, {
    chinesePrompt: `${planned.items[0].chinesePrompt}\n${planned.items[0].englishAdCopy}`
  }, "designer_1");
  planned.items = planned.items.map((item) => item.id === savedSuiteItem.id ? savedSuiteItem : item);
  await confirmPlan(created.plan.id, "designer_1");

  await updateDatabase((db) => ({
    ...db,
    assets: db.assets.map((asset) => asset.id === identityAsset.id ? {
      ...asset,
      storageType: "local",
      objectKey: `frame/tasks/task_suite/sources/${asset.id}.png`
    } : asset)
  }));
  const jobsBeforeMissingSuiteInput = (await readDatabase()).generationJobs.length;
  await expectReject(
    () => startPromptSuiteGeneration(created.plan.id, {}, "designer_1"),
    "IMAGE_ASSET_UNAVAILABLE",
    "A suite with a missing shared product image stops before Provider submission"
  );
  expect((await readDatabase()).generationJobs.length === jobsBeforeMissingSuiteInput,
    "A missing shared product image creates no partial suite Jobs");
  await updateDatabase((db) => ({
    ...db,
    assets: db.assets.map((asset) => asset.id === identityAsset.id ? identityAsset : asset)
  }));

  await expectReject(
    () => startPromptSuiteGeneration(created.plan.id, {
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    }, "designer_1"),
    "IMAGE_MODEL_WORKFLOW_UNSUPPORTED",
    "Legacy Prompt suites reject Nano Banana instead of mixing the old Prompt chain with the new image model"
  );
  const result = await startPromptSuiteGeneration(created.plan.id, {}, "designer_1");
  expect(result.jobs.length === 6, "Confirmed suite must start six jobs");
  expect(result.jobs.every((entry) => entry.job.modelConfig.provider === "tos"
    && entry.job.modelConfig.model === "tos:gpt-image-2.5-flare"),
  "Legacy Prompt suite jobs use TOS GPT Image 2.5 Flare by default when tos.run is configured");
  expect(result.jobs.every((entry) => entry.job.requestedCount === 1), "Each slot job must request exactly one output");
  expect(new Set(result.jobs.map((entry) => entry.job.id)).size === 6, "Slots must not share a Generation Job");
  expect(new Set(result.jobs.map((entry) => entry.job.canvasSlotId)).size === 6, "Jobs must bind to distinct slot instances");
  expect(result.jobs.every((entry) => entry.job.promptOptimizationItemId), "Every job must retain its Prompt item");
  expect(result.jobs.every((entry) => entry.job.pipelineVersion === "legacy_v5"), "Every new suite job persists the legacy pipeline version");
  expect(result.jobs.every((entry) => entry.job.compilerVersion === "prompt-compiler-v5"), "Every suite job persists its compiler version");
  expect(result.jobs.every((entry) => entry.job.providerContractVersion === "apimart-gemini-v1"), "Every suite job persists its provider contract version");
  for (const entry of result.jobs) {
    const item = planned.items.find((candidate) => candidate.id === entry.job.promptOptimizationItemId);
    expect(item, "Every suite job maps to its compiled Prompt item");
    expect(entry.job.prompt.userPrompt.includes(item.englishAdCopy), "Suite generation receives the exact English ad copy");
    expect(entry.job.prompt.userPrompt.includes("不得出现中文广告文字或其他未授权新增文字"), "Suite generation forbids Chinese and unapproved added text");
    expect((entry.job.prompt.userPrompt.match(new RegExp(escapeRegExp(item.englishAdCopy), "g")) || []).length === 1, "Suite generation appends exact English copy once");
    expect(!entry.job.prompt.userPrompt.includes(item.englishAdCopyChineseMeaning), "Suite generation excludes the Chinese copy meaning");
  }
  expect(
    result.jobs.every((entry) => entry.job.prompt.negativeInstructions.some((item) => item.code === "NO_SUITE_CONTACT_SHEET")),
    "Every job must retain the contact-sheet guard"
  );
  expect(result.jobs.map((entry) => entry.slotIndex).join(",") === "1,2,3,4,5,6", "Suite jobs must retain display order");

  await updateDatabase((db) => ({
    ...db,
    generationJobs: db.generationJobs.map((job) => {
      if (job.id !== result.jobs[0].job.id) return job;
      const { pipelineVersion, ...legacyJob } = job;
      return legacyJob;
    })
  }));
  const repeated = await startPromptSuiteGeneration(created.plan.id, {}, "designer_1");
  expect(
    repeated.jobs.every((entry, index) => entry.job.id === result.jobs[index].job.id),
    "Initial suite start must be idempotent per slot"
  );
  expect(repeated.jobs[0].job.pipelineVersion === "legacy_v5", "Historical generation jobs without a pipeline version read as legacy_v5");

  const failedFirstJobId = result.jobs[0].job.id;
  await updateDatabase((db) => ({
    ...db,
    generationJobs: db.generationJobs.map((job) => job.id === failedFirstJobId ? {
      ...job,
      status: "failed",
      slots: job.slots.map((slot) => ({ ...slot, status: "failed", failureCategory: "authentication" }))
    } : job)
  }));
  const retriedFailed = await startPromptSuiteGeneration(created.plan.id, {}, "designer_1");
  expect(retriedFailed.jobs[0].job.id !== failedFirstJobId, "A persisted failed Prompt slot starts a new generation attempt");
  expect(retriedFailed.jobs[0].job.pipelineVersion === "legacy_v5", "An explicit suite-start request retries through the legacy pipeline");
  expect(retriedFailed.jobs.slice(1).every((entry, index) => entry.job.id === result.jobs[index + 1].job.id), "Non-failed Prompt slots retain their idempotent jobs");
  const repeatedRetry = await startPromptSuiteGeneration(created.plan.id, {}, "designer_1");
  expect(repeatedRetry.jobs[0].job.id === retriedFailed.jobs[0].job.id, "A refreshed suite reuses the latest non-failed retry instead of the original failed Job");

  const thirdItem = planned.items.find((item) => item.slotInstanceId === "suite_slot_03");
  await updateDatabase((db) => ({
    ...db,
    verificationReports: [{
      id: "verification_failed_third", promptOptimizationItemId: thirdItem.id, status: "failed",
      createdAt: "2026-07-22T00:00:00.000Z",
      checks: [{ key: "package_shape", required: true, state: "mismatch", reason: "瓶身曲线与标准图不一致" }]
    }, ...db.verificationReports]
  }));
  const regenerated = await startPromptSuiteGeneration(created.plan.id, { regenerateSlotIds: ["suite_slot_03"] }, "designer_1");
  expect(regenerated.jobs.length === 1, "Targeted regeneration must start only the selected position");
  expect(regenerated.jobs[0].slotInstanceId === "suite_slot_03", "Targeted regeneration must retain position identity");
  const originalThird = result.jobs.find((entry) => entry.slotInstanceId === "suite_slot_03");
  expect(regenerated.jobs[0].job.id !== originalThird.job.id, "Targeted regeneration must create a new attempt");
  expect(regenerated.jobs[0].job.prompt.userPrompt.includes("瓶身曲线与标准图不一致"), "Fidelity retry Prompt includes the failed check repair requirement");
  expect(regenerated.jobs[0].job.prompt.userPrompt.includes("继续严格遵守全部产品锁定事实"), "Fidelity repair must retain every locked product fact");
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
