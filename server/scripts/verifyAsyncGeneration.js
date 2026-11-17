const fs = require("fs/promises");
const crypto = require("crypto");
const os = require("os");
const path = require("path");
const { GENERATION_TIMEOUT_MS } = require("../services/generationDeadline");

process.env.STORAGE_DRIVER = "json";
process.env.AI_PROVIDER = "apimart";
process.env.MOCK_GENERATION_DELAY_MS = "80";
process.env.GENERATION_GLOBAL_CONCURRENCY = "12";
process.env.GENERATION_TASK_CONCURRENCY = "6";
process.env.GENERATION_ENQUEUE_RETRY_DELAY_MS = "50";

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(predicate, timeoutMs = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for asynchronous generation state");
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function main() {
  process.env.STORAGE_DIR = await fs.mkdtemp(path.join(os.tmpdir(), "frame-async-generation-"));
  const apimartProvider = require("../providers/apimartProvider");
  const mockProvider = require("./testImageGenerationFixture");
  const originalApimartGenerate = apimartProvider.generate;
  apimartProvider.generate = mockProvider.generate;
  const taskService = require("../services/taskService");
  const auditService = require("../services/auditService");
  const historyService = require("../services/historyService");
  const versionService = require("../services/versionService");
  const generationProvider = require("../providers/generationProvider");
  const generationService = require("../services/generationService");
  const generationRunner = require("../services/generationRunner");
  const productFidelityService = require("../services/productFidelityService");
  const providerRequestSnapshotService = require("../services/providerRequestSnapshotService");
  const { compileIdentityExecutionPackage } = require("../services/canonicalIdentityExecutionPackage");
  const { requestPrompt } = require("../providers/nanoBananaRequestCompiler");
  const { normalizeIdentityFidelityChecks, planFidelityRepair } = require("../services/fidelityRepairPlanner");
  const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
  const { createFailureDiagnostic } = require("../services/generationFailureDiagnostics");
  const actor = { id: "designer-async", role: "designer" };
  for (const [service, methods] of [
    [taskService, ["createTask", "getTaskDetail"]],
    [historyService, ["listHistory"]],
    [generationService, ["createGenerationJob", "getGenerationJob"]],
    [generationRunner, ["retryGenerationSlot"]],
    [versionService, ["selectVersion", "selectVersions", "deleteVersion"]]
  ]) {
    for (const method of methods) {
      const original = service[method];
      service[method] = (...args) => original(...args, actor);
    }
  }

  const previousPipelineDefault = process.env.PROMPT_PIPELINE_DEFAULT;
  const previousIdentityEnabled = process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED;
  process.env.PROMPT_PIPELINE_DEFAULT = "identity_creative_v1";
  process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "true";
  try {
    const directSingleTask = await taskService.createTask({
      title: "Direct single job pipeline isolation", workflowType: "single", imageTypes: ["main"]
    });
    const directSingleJob = await generationService.createGenerationJob(directSingleTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Keep the direct single workflow on its original generation path" },
      modelConfig: { provider: "apimart", model: "gpt-image-2.5-flare" }
    });
    expect(directSingleJob.job.pipelineVersion === "legacy_v5",
      "An unversioned direct single-image job must remain legacy when the global prompt default is identity");
    generationRunner.enqueueGenerationJob(directSingleJob.job.id);
    await waitFor(async () => {
      const detail = await generationService.getGenerationJob(directSingleJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
  } finally {
    if (previousPipelineDefault === undefined) delete process.env.PROMPT_PIPELINE_DEFAULT;
    else process.env.PROMPT_PIPELINE_DEFAULT = previousPipelineDefault;
    if (previousIdentityEnabled === undefined) delete process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED;
    else process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = previousIdentityEnabled;
  }

  const missingInputTask = await taskService.createTask({
    title: "Missing generation input object", workflowType: "single", imageTypes: ["main"]
  });
  const missingInputAssetId = "asset_missing_generation_input";
  await updateDatabase((db) => ({
    ...db,
    assets: [{
      id: missingInputAssetId,
      taskId: missingInputTask.id,
      type: "product_standard",
      storageType: "local",
      objectKey: `frame/tasks/${missingInputTask.id}/sources/${missingInputAssetId}.png`,
      mimeType: "image/png"
    }, ...db.assets]
  }));
  const generationJobsBeforeMissingInput = (await readDatabase()).generationJobs.length;
  let missingInputError;
  try {
    await generationService.createGenerationJob(missingInputTask.id, {
      requestedCount: 1,
      imageType: "main",
      inputAssetIds: [missingInputAssetId],
      prompt: { userPrompt: "Do not submit a missing product image" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
  } catch (error) {
    missingInputError = error;
  }
  expect(missingInputError?.code === "IMAGE_ASSET_UNAVAILABLE",
    "Generation must reject a missing local input object before creating a Job");
  expect(missingInputError?.status === 409,
    "A stale task asset must be reported as a user-recoverable conflict");
  expect(missingInputError?.details?.unavailableAssetIds?.includes(missingInputAssetId),
    "The unavailable asset error must identify the stale task asset");
  expect((await readDatabase()).generationJobs.length === generationJobsBeforeMissingInput,
    "A missing input object must not create a Generation Job");

  async function createIdentityJob(task, input) {
    const assetId = `asset_identity_${task.id}`;
    const planId = `plan_identity_${task.id}`;
    const itemId = `item_identity_${task.id}`;
    const asset = { id: assetId, taskId: task.id, type: "product_white_bg", url: `/mock/${assetId}.png` };
    const identityManifest = [{ assetId, role: "canonical_product_identity", order: 0 }];
    const diversityAssignment = {
      slotInstanceId: "hero:1",
      commercialObjective: "establish_identity",
      narrativeMode: "brand_statement",
      shotScale: "medium_closeup",
      viewAngle: "front",
      compositionFamily: "iconic_asymmetry",
      contactMode: "none"
    };
    const concept = {
      conceptId: "async-identity-concept",
      bigIdea: "Preserve the exact product as the visual anchor",
      visualMetaphor: "The verified silhouette defines the scene"
    };
    const creativePlan = {
      slotType: "hero",
      slotInstanceId: "hero:1",
      slotIndex: 1,
      conceptId: concept.conceptId,
      diversityAssignment,
      layoutIr: { layoutFamily: "iconic_asymmetry" },
      copy: { source: "none", text: null, factRef: null }
    };
    const productIdentityIr = {
      schemaVersion: "product-identity-ir-v2",
      referenceAssets: identityManifest,
      components: [{
        componentId: "product_body",
        name: "Product body",
        geometry: "verified bottle silhouette",
        proportions: "verified proportions",
        material: "verified material",
        color: "verified color",
        evidence: [{ assetId, region: [0, 0, 1, 1], confidence: 0.99 }]
      }, {
        componentId: "product_cap",
        name: "Product cap",
        geometry: "verified cap silhouette",
        proportions: "verified cap proportions",
        material: "verified cap material",
        color: "verified cap color",
        evidence: [{ assetId, region: [0.25, 0, 0.75, 0.25], confidence: 0.99 }]
      }],
      relations: [], textAnchors: [], logoAnchors: [], colorRegions: [], materialRegions: [],
      verifiedFacts: {}, mustPreserve: ["product_body"], allowedChanges: []
    };
    const versions = {
      compilerVersion: "identity-creative-prompt-compiler-v1",
      identitySchemaVersion: "product-identity-ir-v2",
      creativeSchemaVersion: "identity-creative-item-v1",
      layoutSchemaVersion: "layout-ir-v1"
    };
    const plan = {
      id: planId,
      taskId: task.id,
      status: "confirmed",
      pipelineVersion: "identity_creative_v1",
      factsSnapshot: { productName: "Async identity product", skuFacts: [] },
      claimRegistry: [],
      productIdentityIr,
      productVisualIr: { productCount: 1 },
      styleIr: null,
      styleReferenceAssetIds: [],
      conceptSet: { concepts: [concept] },
      diversityAssignments: [diversityAssignment],
      hardRequirementSnapshot: { bySlot: { "hero:1": {} } },
      versionBundle: versions
    };
    const compiled = compileIdentityExecutionPackage({
      plan,
      creativeItem: creativePlan,
      concept,
      assets: [{ ...asset, assetId, role: "canonical_product_identity", order: 0 }],
      hardRequirements: {},
      versions
    });
    await updateDatabase((db) => ({
      ...db,
      assets: [asset, ...db.assets],
      promptOptimizationPlans: [plan, ...db.promptOptimizationPlans],
      promptOptimizationItems: [{
        id: itemId,
        planId,
        taskId: task.id,
        pipelineVersion: "identity_creative_v1",
        slotType: creativePlan.slotType,
        slotInstanceId: creativePlan.slotInstanceId,
        slotIndex: creativePlan.slotIndex,
        conceptId: creativePlan.conceptId,
        diversityAssignment,
        layoutIr: creativePlan.layoutIr,
        copy: creativePlan.copy,
        hardRequirements: {},
        creativePlan,
        ...compiled,
        chinesePrompt: compiled.renderedPromptText,
        negativePrompt: compiled.negativeInstructions.map((instruction) => instruction.text || instruction).join("，"),
        lockedFacts: [...productIdentityIr.mustPreserve],
        standardAssetIds: [assetId],
        styleReferenceAssetIds: [],
        englishAdCopy: "",
        versions,
        promptVersion: 1
      }, ...db.promptOptimizationItems]
    }));
    return generationService.createGenerationJob(task.id, {
      ...input,
      modelConfig: {
        provider: input.modelConfig?.provider || "apimart",
        model: input.modelConfig?.model || "gemini-3-pro-image-preview-official",
        size: input.modelConfig?.size || "1:1",
        resolution: input.modelConfig?.resolution || "2K"
      },
      inputAssetIds: [assetId],
      promptOptimizationItemId: itemId,
      compilerVersion: versions.compilerVersion,
      identitySchemaVersion: versions.identitySchemaVersion,
      prompt: {
        ...input.prompt,
        userPrompt: compiled.renderedPromptText,
        renderedPromptText: compiled.renderedPromptText,
        negativeInstructions: compiled.negativeInstructions.map((instruction) => instruction.text || instruction),
        assetManifest: compiled.assetManifest,
        inputFingerprint: compiled.inputFingerprint
      },
      operationMode: "guided_edit",
      assetRoles: { sourceImageId: assetId, replacementReferenceIds: [], referenceIds: [] },
      lockedElements: ["canonical product identity"],
      allowedChanges: ["creative scene and layout only"]
    });
  }

  const originalIdentityCompileRequest = generationProvider.compileRequest;
  const originalIdentitySnapshotPersistence = providerRequestSnapshotService.persistProviderRequestSnapshot;
  const originalIdentityGenerate = generationProvider.generate;
  const previousIdentityPipelineEnabled = process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED;
  const safeProviderSnapshot = {
    providerContractVersion: "nano-banana-generation-v1",
    provider: "apimart",
    model: "gemini-3-pro-image-preview-official",
    operationMode: "guided_edit",
    size: "1:1",
    resolution: "2K",
    requestedCount: 1,
    promptSha256: "a".repeat(64),
    referenceImages: [{
      role: "canonical_product_identity",
      order: 0,
      mimeType: "image/png",
      width: 1024,
      height: 1024,
      sha256: "b".repeat(64)
    }]
  };
  const preparedIdentityRequest = (input) => {
    const prompt = requestPrompt(input);
    const canonicalAssetId = input.prompt?.assetManifest?.find((entry) => entry.role === "canonical_product_identity")?.assetId;
    const bytes = Buffer.from("mock");
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    return {
      operationMode: "guided_edit",
      body: {
        model: "gemini-3-pro-image-preview-official",
        prompt,
        size: "1:1",
        n: 1,
        resolution: "2K",
        image_urls: [`data:image/png;base64,${bytes.toString("base64")}`]
      },
      qualityControls: {
        referenceImages: [{ assetId: canonicalAssetId, role: "canonical_product_identity", order: 0, sha256 }]
      },
      snapshot: {
        ...safeProviderSnapshot,
        operationMode: "guided_edit",
        promptSha256: crypto.createHash("sha256").update(prompt).digest("hex"),
        referenceImages: [{ ...safeProviderSnapshot.referenceImages[0], sha256 }]
      }
    };
  };
  try {
    process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "true";
    const snapshotTask = await taskService.createTask({
      title: "Persist request snapshot before provider", workflowType: "single", imageTypes: ["main"]
    });
    const snapshotJob = await createIdentityJob(snapshotTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Compile, persist, then submit" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1", resolution: "2K" },
      pipelineVersion: "identity_creative_v1",
      providerContractVersion: "nano-banana-generation-v1"
    });
    const preparedRequest = preparedIdentityRequest(snapshotJob.job);
    generationProvider.compileRequest = async (input) => preparedIdentityRequest(input);
    let orderedProviderCalls = 0;
    generationProvider.generate = async (input) => {
      orderedProviderCalls += 1;
      const current = await readDatabase();
      const audit = current.auditLogs.find((entry) => entry.action === "generation.provider_request_compiled"
        && entry.entityId === snapshotJob.job.id
        && entry.metadata?.slotId === snapshotJob.job.slots[0].id);
      expect(audit?.metadata?.snapshot?.resolution === "2K", "Provider request snapshot must exist before the Provider is invoked");
      expect(JSON.stringify(input.providerRequest?.body) === JSON.stringify(preparedRequest.body),
        "Runner sends the exact request whose sanitized snapshot was persisted");
      return { outputs: [{ body: Buffer.from("snapshot-order.png"), fileName: "snapshot-order.png", mimeType: "image/png" }] };
    };
    generationRunner.enqueueGenerationJob(snapshotJob.job.id);
    const completedSnapshotJob = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(snapshotJob.job.id);
      return ["succeeded", "failed", "manual_review_required"].includes(detail.job.status) ? detail : null;
    });
    expect(completedSnapshotJob.job.status !== "failed" && orderedProviderCalls === 1,
      "A valid identity request persists once, submits once, and enters mandatory fidelity verification");
    expect(completedSnapshotJob.versions[0]?.verificationStatus !== "not_required",
      "Identity fidelity remains mandatory when the legacy environment switch is disabled");
    expect((await taskService.getTaskDetail(snapshotTask.id)).fidelityVerificationEnabled === true,
      "Identity task detail cannot advertise fidelity verification as disabled");
    const persistedSnapshotAudit = (await readDatabase()).auditLogs.find((entry) => entry.action === "generation.provider_request_compiled"
      && entry.entityId === snapshotJob.job.id);
    expect(persistedSnapshotAudit.metadata.attempt === 1, "Snapshot audit identifies the exact slot attempt");
    expect(!/(?:https?:|base64|[A-Za-z]:\\\\|Bearer|token)/i.test(JSON.stringify(persistedSnapshotAudit.metadata.snapshot)),
      "Persisted request snapshot excludes URLs, base64, paths, and credentials");

    const failedVersion = completedSnapshotJob.versions[0];
    const fidelityDb = await readDatabase();
    const failedItem = fidelityDb.promptOptimizationItems.find((item) => item.id === failedVersion.promptOptimizationItemId);
    const failedPlan = fidelityDb.promptOptimizationPlans.find((plan) => plan.id === failedItem.planId);
    const failedResolvedCreative = generationService.assertIdentityGenerationProvenance(snapshotJob.job, fidelityDb)
      .finalRequestContext.resolvedCreative;
    const normalizedFailure = normalizeIdentityFidelityChecks({
      productIdentityIr: failedPlan.productIdentityIr,
      generatedAsset: fidelityDb.assets.find((asset) => asset.id === failedVersion.assetId),
      checks: [{
        anchorId: "product_body", required: true, expected: {}, actual: "body proportion drift",
        status: "failed", confidence: 0.98,
        evidence: [{ assetId: failedVersion.assetId, region: [0.1, 0.1, 0.9, 0.9], confidence: 0.98 }]
      }, {
        anchorId: "product_cap", required: true, expected: {}, actual: "cap matches",
        status: "passed", confidence: 0.97,
        evidence: [{ assetId: failedVersion.assetId, region: [0.3, 0.05, 0.7, 0.3], confidence: 0.97 }]
      }]
    });
    const canonicalRepairPlan = planFidelityRepair({
      report: { status: "failed", failureCategory: "identity_fidelity", checks: normalizedFailure.checks },
      productIdentityIr: failedPlan.productIdentityIr,
      generatedAsset: fidelityDb.assets.find((asset) => asset.id === failedVersion.assetId),
      resolvedCreative: failedResolvedCreative,
      providerCapabilities: { guidedEdit: true }
    });
    let canonicalFailedReport;
    await updateDatabase((db) => {
      canonicalFailedReport = {
        ...db.verificationReports.find((report) => report.versionId === failedVersion.id),
        status: "failed",
        failureCategory: "identity_fidelity",
        checks: normalizedFailure.checks,
        repairPlan: canonicalRepairPlan
      };
      const reportSha256 = productFidelityService.fidelityReportSha256(canonicalFailedReport);
      return {
      ...db,
      verificationReports: db.verificationReports.map((report) => report.versionId === failedVersion.id
        ? canonicalFailedReport : report),
      generatedVersions: db.generatedVersions.map((version) => version.id === failedVersion.id ? {
        ...version, verificationStatus: "failed", verificationReportSha256: reportSha256
      } : version),
      generationJobs: db.generationJobs.map((job) => job.id === snapshotJob.job.id ? {
        ...job,
        slots: job.slots.map((slot) => slot.versionId === failedVersion.id ? {
          ...slot, status: "failed", verificationStatus: "failed", failureCategory: "product_fidelity"
        } : slot)
      } : job)
    };
    });
    const capCheck = canonicalFailedReport.checks.find((check) => check.anchorId === "product_cap");
    const shiftedRepairPlan = {
      ...canonicalRepairPlan,
      failedAnchors: ["product_cap"],
      requestPatch: {
        ...canonicalRepairPlan.requestPatch,
        identityAnchorIds: ["product_cap"],
        evidence: [{ anchorId: "product_cap", evidence: capCheck.evidence }]
      }
    };
    const invalidStoredReports = [
      ["missing required anchor", (report) => ({ ...report, checks: report.checks.filter((check) => check.anchorId !== "product_cap") })],
      ["duplicate anchor", (report) => ({ ...report, checks: [...report.checks, report.checks[0]] })],
      ["unknown anchor", (report) => ({ ...report, checks: [...report.checks, { ...report.checks[0], anchorId: "forged_anchor" }] })],
      ["forged generated asset", (report) => ({ ...report, checks: report.checks.map((check) => check.anchorId === "product_body"
        ? { ...check, evidence: [{ ...check.evidence[0], assetId: "asset_forged" }] } : check) })],
      ["invalid evidence region", (report) => ({ ...report, checks: report.checks.map((check) => check.anchorId === "product_body"
        ? { ...check, evidence: [{ ...check.evidence[0], region: [0.9, 0.1, 0.2, 0.8] }] } : check) })],
      ["low confidence", (report) => ({ ...report, checks: report.checks.map((check) => check.anchorId === "product_body"
        ? { ...check, confidence: 0.2 } : check) })],
      ["non-normalized actual", (report) => ({ ...report, checks: report.checks.map((check) => check.anchorId === "product_body"
        ? Object.fromEntries(Object.entries(check).filter(([key]) => key !== "actual")) : check) })],
      ["synchronized report and repair plan", (report) => ({
        ...report,
        checks: report.checks.map((check) => check.anchorId === "product_body"
          ? { ...check, status: "passed", actual: "body matches" }
          : { ...check, status: "failed", actual: "cap drift" }),
        repairPlan: shiftedRepairPlan
      })]
    ];
    for (const [label, mutateReport] of invalidStoredReports) {
      const before = await readDatabase();
      await updateDatabase((db) => ({
        ...db,
        verificationReports: db.verificationReports.map((report) => report.id === canonicalFailedReport.id
          ? mutateReport(canonicalFailedReport) : report)
      }));
      let reportError;
      try {
        await generationService.createFidelityRepairJob(failedVersion.id, actor);
      } catch (error) {
        reportError = error;
      }
      const after = await readDatabase();
      expect(reportError?.status === 409
        && after.generationJobs.length === before.generationJobs.length
        && after.fidelityRepairContexts.length === before.fidelityRepairContexts.length,
      `Stored report ${label} must fail closed before a repair Job is created`);
      await updateDatabase((db) => ({
        ...db,
        verificationReports: db.verificationReports.map((report) => report.id === canonicalFailedReport.id
          ? canonicalFailedReport : report)
      }));
    }
    const originalVersionTampering = [
      ["pipelineVersion", "legacy_v5"],
      ["compilerVersion", "compiler-forged"],
      ["identitySchemaVersion", "identity-schema-forged"],
      ["providerContractVersion", "provider-contract-forged"]
    ];
    const canonicalOriginalJob = (await readDatabase()).generationJobs.find((job) => job.id === snapshotJob.job.id);
    for (const [field, value] of originalVersionTampering) {
      const before = await readDatabase();
      await updateDatabase((db) => ({
        ...db,
        generationJobs: db.generationJobs.map((job) => job.id === snapshotJob.job.id ? { ...job, [field]: value } : job)
      }));
      let versionError;
      try {
        await generationService.createFidelityRepairJob(failedVersion.id, actor);
      } catch (error) {
        versionError = error;
      }
      const after = await readDatabase();
      expect(versionError?.status === 409
        && after.generationJobs.length === before.generationJobs.length
        && after.fidelityRepairContexts.length === before.fidelityRepairContexts.length,
      `Original Job ${field} drift must fail before repair creation`);
      await updateDatabase((db) => ({
        ...db,
        generationJobs: db.generationJobs.map((job) => job.id === snapshotJob.job.id ? canonicalOriginalJob : job)
      }));
    }
    const paidCallsBeforeRepairRequest = orderedProviderCalls;
    const repairCreated = await generationService.createFidelityRepairJob(failedVersion.id, actor);
    expect(orderedProviderCalls === paidCallsBeforeRepairRequest,
      "Persisting a report and canonical repair job performs zero Provider/network calls until explicit execution");
    expect(repairCreated.job.pipelineVersion === "identity_creative_v1"
      && repairCreated.job.compilerVersion === failedPlan.versionBundle.compilerVersion
      && repairCreated.job.identitySchemaVersion === failedPlan.versionBundle.identitySchemaVersion
      && repairCreated.job.providerContractVersion === "nano-banana-generation-v1",
    "Repair job mirrors the confirmed Plan bundle and registered Provider contract");
    expect(JSON.stringify(repairCreated.job.providerRequestContract) === JSON.stringify(snapshotJob.job.providerRequestContract),
      "Repair job inherits the original server-owned Nano Provider contract");
    expect(repairCreated.job.parentVersionId === failedVersion.id
      && repairCreated.job.fidelityRepairPlan.editableRegion === "product_only"
      && repairCreated.job.fidelityRepairPlan.failedAnchors.join(",") === "product_body",
    "Repair job is bound to the failed version and required failed anchors");
    expect(JSON.stringify(repairCreated.job.allowedChanges) === JSON.stringify(["product_identity_anchor:product_body"])
      && ["scene", "layout", "copy", "suite_diversity"].every((value) => repairCreated.job.lockedElements.includes(value)),
    "Repair Job permissions cannot expand into scene, layout, copy, or suite diversity");
    const repairCreatedAgain = await generationService.createFidelityRepairJob(failedVersion.id, actor);
    expect(repairCreatedAgain.job.id === repairCreated.job.id,
      "The same generated version and report yield one idempotent repair job");
    expect((await readDatabase()).generationJobs.filter((job) => job.repairOfVersionId === failedVersion.id).length === 1,
      "Double-clicking cannot create a second paid repair request");
    const canonicalRepairBinding = (await readDatabase()).fidelityRepairContexts
      .find((binding) => binding.jobId === repairCreated.job.id);
    await updateDatabase((db) => ({
      ...db,
      fidelityRepairContexts: [
        { ...canonicalRepairBinding, id: "duplicate_repair_context" },
        ...db.fidelityRepairContexts
      ]
    }));
    let duplicateRepairContextError;
    try {
      await generationService.createFidelityRepairJob(failedVersion.id, actor);
    } catch (error) {
      duplicateRepairContextError = error;
    }
    expect(duplicateRepairContextError?.status === 409,
      "Duplicate server repair contexts fail closed instead of selecting one mutable binding");
    await updateDatabase((db) => ({
      ...db,
      fidelityRepairContexts: db.fidelityRepairContexts.filter((binding) => binding.id !== "duplicate_repair_context")
    }));
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.filter((job) => job.id !== repairCreated.job.id)
    }));
    let orphanRepairContextError;
    try {
      await generationService.createFidelityRepairJob(failedVersion.id, actor);
    } catch (error) {
      orphanRepairContextError = error;
    }
    expect(orphanRepairContextError?.status === 409,
      "A repair context whose bound repair Job is missing cannot authorize a replacement Job");
    await updateDatabase((db) => ({
      ...db,
      generationJobs: [repairCreated.job, ...db.generationJobs]
    }));
    for (const [field, value] of originalVersionTampering) {
      await updateDatabase((db) => ({
        ...db,
        generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? { ...job, [field]: value } : job)
      }));
      let existingVersionError;
      try {
        await generationService.createFidelityRepairJob(failedVersion.id, actor);
      } catch (error) {
        existingVersionError = error;
      }
      expect(existingVersionError?.status === 409,
        `Existing repair Job ${field} drift must fail during idempotent lookup`);
      await updateDatabase((db) => ({
        ...db,
        generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? repairCreated.job : job)
      }));
    }

    for (const { reportMutation, forgedUpstreamTask } of [
      { reportMutation: "modified", forgedUpstreamTask: false },
      { reportMutation: "deleted", forgedUpstreamTask: false },
      { reportMutation: "deleted with forged upstream task", forgedUpstreamTask: true }
    ]) {
      let pinnedCompileCalls = 0;
      let pinnedPaidCalls = 0;
      generationProvider.compileRequest = async (input) => {
        pinnedCompileCalls += 1;
        return preparedIdentityRequest(input);
      };
      generationProvider.generate = async () => {
        pinnedPaidCalls += 1;
        return { outputs: [{ body: Buffer.from("must-not-use-invalid-report.png"), fileName: "must-not-use-invalid-report.png", mimeType: "image/png" }] };
      };
      await updateDatabase((db) => ({
        ...db,
        verificationReports: reportMutation.startsWith("deleted")
          ? db.verificationReports.filter((report) => report.id !== canonicalFailedReport.id)
          : db.verificationReports.map((report) => report.id === canonicalFailedReport.id ? {
            ...report,
            checks: report.checks.map((check, index) => index === 0 ? { ...check, actual: "tampered after repair creation" } : check)
          } : report),
        generationJobs: forgedUpstreamTask ? db.generationJobs.map((job) => job.id === repairCreated.job.id ? {
          ...job,
          slots: job.slots.map((slot) => ({
            ...slot,
            status: "polling",
            upstreamTaskId: "forged_upstream_task",
            providerStatus: "submitted"
          }))
        } : job) : db.generationJobs
      }));
      generationRunner.enqueueGenerationJob(repairCreated.job.id);
      const invalidPinnedReport = await waitFor(async () => {
        const detail = await generationService.getGenerationJob(repairCreated.job.id);
        return detail.job.status === "failed" ? detail : null;
      });
      expect(pinnedCompileCalls === 0 && pinnedPaidCalls === 0
        && invalidPinnedReport.job.slots[0].statusCode === 409,
      `A ${reportMutation} pinned report fails before initial repair compile or network work`);
      await updateDatabase((db) => ({
        ...db,
        verificationReports: [canonicalFailedReport, ...db.verificationReports.filter((report) => report.id !== canonicalFailedReport.id)],
        generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? repairCreated.job : job)
      }));
    }

    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? {
        ...job,
        prompt: { ...job.prompt, renderedPromptText: `${job.prompt.renderedPromptText}\nRender headline: BUY NOW` }
      } : job)
    }));
    let storedRepairPromptError;
    try {
      await generationService.createFidelityRepairJob(failedVersion.id, actor);
    } catch (error) {
      storedRepairPromptError = error;
    }
    expect(storedRepairPromptError?.status === 409,
      "An idempotent repair lookup revalidates the stored dedicated Prompt instead of trusting the existing Job");
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? {
        ...job, prompt: repairCreated.job.prompt
      } : job)
    }));

    let downgradedRepairCompileCalls = 0;
    let downgradedRepairPaidCalls = 0;
    generationProvider.compileRequest = async (input) => {
      downgradedRepairCompileCalls += 1;
      return preparedIdentityRequest(input);
    };
    generationProvider.generate = async () => {
      downgradedRepairPaidCalls += 1;
      return { outputs: [{ body: Buffer.from("must-not-downgrade.png"), fileName: "must-not-downgrade.png", mimeType: "image/png" }] };
    };
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? {
        ...job,
        pipelineVersion: "legacy_v5",
        operationMode: "generate",
        modelConfig: { ...job.modelConfig, provider: "apimart", model: "gemini-3-pro-image-preview" }
      } : job)
    }));
    generationRunner.enqueueGenerationJob(repairCreated.job.id);
    const downgradedRepair = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(repairCreated.job.id);
      return ["succeeded", "failed", "manual_review_required"].includes(detail.job.status) ? detail : null;
    });
    expect(downgradedRepairCompileCalls === 0 && downgradedRepairPaidCalls === 0,
      "A server-owned identity repair cannot downgrade its pipeline/provider/model/mode before compile or network work");
    expect(downgradedRepair.job.slots[0].statusCode === 409,
      `Downgraded repair retains a structured provenance failure: ${JSON.stringify(downgradedRepair.job.slots[0])}`);
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? {
        ...repairCreated.job,
        status: "queued",
        progress: 0,
        succeededCount: 0,
        failedCount: 0,
        cancelledCount: 0,
        slots: repairCreated.job.slots.map((slot) => ({
          id: slot.id, jobId: slot.jobId, index: slot.index, status: "queued",
          createdAt: slot.createdAt, attemptCount: 0
        }))
      } : job)
    }));

    downgradedRepairCompileCalls = 0;
    downgradedRepairPaidCalls = 0;
    await updateDatabase((db) => ({
      ...db,
      fidelityRepairContexts: db.fidelityRepairContexts.filter((binding) => binding.jobId !== repairCreated.job.id),
      generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? {
        ...job,
        pipelineVersion: "legacy_v5",
        operationMode: "generate",
        modelConfig: { ...job.modelConfig, provider: "apimart", model: "gemini-3-pro-image-preview" }
      } : job)
    }));
    generationRunner.enqueueGenerationJob(repairCreated.job.id);
    const missingContextRepair = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(repairCreated.job.id);
      return ["succeeded", "failed", "manual_review_required"].includes(detail.job.status) ? detail : null;
    });
    expect(missingContextRepair.job.slots[0].statusCode === 409
      && downgradedRepairCompileCalls === 0 && downgradedRepairPaidCalls === 0,
    "A legacy-downgraded repair with retained repair markers but no server context is quarantined before compile or network work");
    await updateDatabase((db) => ({
      ...db,
      fidelityRepairContexts: [canonicalRepairBinding, ...db.fidelityRepairContexts],
      generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? repairCreated.job : job)
    }));

    let tamperedRepairCompileCalls = 0;
    let tamperedRepairPaidCalls = 0;
    generationProvider.compileRequest = async (input) => {
      tamperedRepairCompileCalls += 1;
      return preparedIdentityRequest(input);
    };
    generationProvider.generate = async () => {
      tamperedRepairPaidCalls += 1;
      return { outputs: [{ body: Buffer.from("must-not-repair.png"), fileName: "must-not-repair.png", mimeType: "image/png" }] };
    };
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? {
        ...job,
        fidelityRepairPlan: {
          ...job.fidelityRepairPlan,
          editableRegion: "scene",
          requestPatch: { ...job.fidelityRepairPlan.requestPatch, editableRegion: "scene" }
        }
      } : job)
    }));
    generationRunner.enqueueGenerationJob(repairCreated.job.id);
    const tamperedRepair = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(repairCreated.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(tamperedRepairCompileCalls === 0 && tamperedRepairPaidCalls === 0,
      "Runner rejects a stored repair scope widened to scene before compile, snapshot, or network work");
    expect(tamperedRepair.job.slots[0].statusCode === 409
      && tamperedRepair.job.slots[0].errorMessage.includes("server-owned Prompt Item"),
    `Stored repair tampering retains a structured canonical-context failure: ${JSON.stringify(tamperedRepair.job.slots[0])}`);
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? {
        ...job,
        fidelityRepairPlan: canonicalRepairPlan,
        status: "queued",
        progress: 0,
        succeededCount: 0,
        failedCount: 0,
        cancelledCount: 0,
        slots: job.slots.map((slot) => ({
          id: slot.id, jobId: slot.jobId, index: slot.index, status: "queued",
          createdAt: slot.createdAt, attemptCount: 0
        }))
      } : job)
    }));

    let repairCompileInput;
    let repairCompileCalls = 0;
    let repairSubmissionCalls = 0;
    let repairPollCalls = 0;
    generationProvider.compileRequest = async (input) => {
      repairCompileCalls += 1;
      if (input.fidelityRepairPlan) repairCompileInput = JSON.parse(JSON.stringify(input));
      return preparedIdentityRequest(input);
    };
    generationProvider.generate = async (input) => {
      if (!input.fidelityRepairPlan) {
        return { outputs: [{ body: Buffer.from("identity-repair.png"), fileName: "identity-repair.png", mimeType: "image/png" }] };
      }
      if (!input.upstreamTaskId) {
        repairSubmissionCalls += 1;
        await input.onTaskAccepted({ upstreamTaskId: "upstream_identity_repair", providerStatus: "submitted" });
        const error = new Error("Simulated repair polling interruption");
        Object.assign(error, {
          recoveryPending: true,
          upstreamTaskId: "upstream_identity_repair",
          providerStatus: "processing",
          failureCategory: "network"
        });
        throw error;
      }
      repairPollCalls += 1;
      expect(input.upstreamTaskId === "upstream_identity_repair",
        "Accepted identity repair polling must retain the original upstream task ID");
      return { outputs: [{ body: Buffer.from("identity-repair.png"), fileName: "identity-repair.png", mimeType: "image/png" }] };
    };
    const previousRecoveryDelay = process.env.APIMART_RECOVERY_DELAY_MS;
    process.env.APIMART_RECOVERY_DELAY_MS = "60000";
    const routedRepair = await generationRunner.retryGenerationSlot(
      snapshotJob.job.id,
      snapshotJob.job.slots[0].id,
      actor
    );
    expect(routedRepair.job.id === repairCreated.job.id,
      "The existing explicit retry route is rebound to the canonical identity repair job");
    const acceptedRepair = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(repairCreated.job.id);
      return detail.job.slots[0].status === "waiting_recovery" ? detail : null;
    });
    expect(acceptedRepair.job.slots[0].upstreamTaskId === "upstream_identity_repair"
      && repairSubmissionCalls === 1,
    "Repair acceptance is durable before any polling recovery");
    for (const [field, value] of originalVersionTampering) {
      const compileCallsBeforeTamper = repairCompileCalls;
      const pollCallsBeforeTamper = repairPollCalls;
      await updateDatabase((db) => ({
        ...db,
        generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? { ...job, [field]: value } : job)
      }));
      await generationRunner.retryGenerationSlot(repairCreated.job.id, repairCreated.job.slots[0].id, actor);
      const rejectedPoll = await waitFor(async () => {
        const detail = await generationService.getGenerationJob(repairCreated.job.id);
        return detail.job.status === "failed" ? detail : null;
      });
      expect(rejectedPoll.job.slots[0].statusCode === 409
        && repairCompileCalls === compileCallsBeforeTamper
        && repairPollCalls === pollCallsBeforeTamper,
      `Accepted repair polling rejects ${field} drift before compile or Provider polling`);
      await updateDatabase((db) => ({
        ...db,
        generationJobs: db.generationJobs.map((job) => job.id === repairCreated.job.id ? acceptedRepair.job : job)
      }));
    }
    const reportsBeforeSourceReverify = (await readDatabase()).verificationReports;
    const sourceReverification = await productFidelityService.verifyGeneratedVersion(failedVersion.id, actor.id);
    const reportsAfterSourceReverify = (await readDatabase()).verificationReports;
    expect(sourceReverification.report.id !== canonicalFailedReport.id
      && reportsAfterSourceReverify.some((report) => report.id === canonicalFailedReport.id)
      && reportsAfterSourceReverify.length === reportsBeforeSourceReverify.length + 1,
    "Source re-verification appends a new latest report without deleting the repair's pinned report");
    await generationRunner.retryGenerationSlot(repairCreated.job.id, repairCreated.job.slots[0].id, actor);
    const repaired = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(repairCreated.job.id);
      return ["succeeded", "failed", "manual_review_required"].includes(detail.job.status) ? detail : null;
    });
    if (previousRecoveryDelay === undefined) delete process.env.APIMART_RECOVERY_DELAY_MS;
    else process.env.APIMART_RECOVERY_DELAY_MS = previousRecoveryDelay;
    expect(repairSubmissionCalls === 1 && repairPollCalls === 1 && repaired.job.slots[0].attemptCount === 1,
      `Accepted identity repair resumes one poll without a second paid submission: submissions=${repairSubmissionCalls}, polls=${repairPollCalls}, slot=${JSON.stringify(repaired.job.slots[0])}`);
    expect(repairCompileInput.fidelityRepairPlan.requestPatch.identityAnchorIds.join(",") === "product_body"
      && repairCompileInput.fidelityRepairPlan.editableRegion === "product_only",
    "Runner passes only the canonical structured repair scope to the Nano compiler");
    expect(repairCompileInput.prompt.renderedPromptText.includes("[Structured identity repair]")
      && !repairCompileInput.prompt.renderedPromptText.includes("appendPrompt"),
    "Repair is compiled as one structured request rather than stacking the original Prompt");
    expect(repairCompileInput.fidelityRepairPlan.preservedCreative.compositionFamily === failedResolvedCreative.compositionFamily
      && repairCompileInput.fidelityRepairPlan.preservedCreative.copy.source === failedItem.copy.source,
    "Repair compilation preserves the exact server-owned scene/layout/copy/diversity result");
    const repairSnapshot = (await readDatabase()).auditLogs.find((entry) => entry.action === "generation.provider_request_compiled"
      && entry.entityId === repairCreated.job.id);
    expect(repairSnapshot?.metadata?.attempt === 1,
      "Structured repair follows compile, final gate, sanitized snapshot, then network order");
    await generationRunner.retryGenerationSlot(snapshotJob.job.id, snapshotJob.job.slots[0].id, actor);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(repairSubmissionCalls === 1, "Repeating the explicit action for the same repair plan never pays twice");
    let repairAttemptReuseError;
    try {
      await generationRunner.retryGenerationSlot(repairCreated.job.id, repaired.job.slots[0].id, actor);
    } catch (error) {
      repairAttemptReuseError = error;
    }
    expect(repairAttemptReuseError?.status === 409 && repairAttemptReuseError?.code === "FIDELITY_REPAIR_ATTEMPT_ALREADY_USED",
      "A repair Job cannot be reset into a second paid submission for the same failed version and plan");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(repairSubmissionCalls === 1, "Rejected repair-attempt reuse performs zero additional Provider work");

    const rejectedFinalTask = await taskService.createTask({
      title: "Reject bad final request before snapshot", workflowType: "single", imageTypes: ["main"]
    });
    const rejectedFinalJob = await createIdentityJob(rejectedFinalTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Reject final Nano request before any paid work" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1", resolution: "2K" },
      pipelineVersion: "identity_creative_v1",
      providerContractVersion: "nano-banana-generation-v1"
    });
    generationProvider.compileRequest = async (input) => {
      const request = preparedIdentityRequest(input);
      delete request.body.resolution;
      return request;
    };
    let rejectedFinalProviderCalls = 0;
    generationProvider.generate = async () => {
      rejectedFinalProviderCalls += 1;
      return { outputs: [{ body: Buffer.from("must-not-submit.png"), fileName: "must-not-submit.png", mimeType: "image/png" }] };
    };
    generationRunner.enqueueGenerationJob(rejectedFinalJob.job.id);
    const rejectedFinal = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(rejectedFinalJob.job.id);
      return ["failed", "succeeded", "manual_review_required"].includes(detail.job.status) ? detail : null;
    });
    const rejectedFinalAudit = (await readDatabase()).auditLogs.find((entry) => entry.action === "generation.provider_request_compiled"
      && entry.entityId === rejectedFinalJob.job.id);
    expect(rejectedFinalProviderCalls === 0, "A rejected final request performs zero Provider/network calls");
    expect(!rejectedFinalAudit, "A rejected final request is blocked before sanitized snapshot persistence");
    expect(rejectedFinal.job.status === "failed" && rejectedFinal.job.slots[0].errorCode === "FINAL_REQUEST_REJECTED"
      && rejectedFinal.job.slots[0].statusCode === 409, "Final request rejection retains the structured 409 diagnostics");
    expect(rejectedFinal.job.slots[0].details?.checks?.some((check) => check.check === "nano_contract"
      && Object.prototype.hasOwnProperty.call(check, "expected") && Object.prototype.hasOwnProperty.call(check, "actual")),
    "Persisted final request rejection retains the failed structured checks");
    generationProvider.compileRequest = async (input) => preparedIdentityRequest(input);

    const pollingSnapshotTask = await taskService.createTask({
      title: "Reject stale request snapshot before polling", workflowType: "single", imageTypes: ["main"]
    });
    const pollingSnapshotJob = await createIdentityJob(pollingSnapshotTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Revalidate final Nano request before polling" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1", resolution: "2K" },
      pipelineVersion: "identity_creative_v1",
      providerContractVersion: "nano-banana-generation-v1"
    });
    const pollingRequest = preparedIdentityRequest(pollingSnapshotJob.job);
    await providerRequestSnapshotService.persistProviderRequestSnapshot({
      jobId: pollingSnapshotJob.job.id,
      slotId: pollingSnapshotJob.job.slots[0].id,
      attempt: 1,
      snapshot: { ...pollingRequest.snapshot, promptSha256: "c".repeat(64) }
    });
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id === pollingSnapshotJob.job.id ? {
        ...job,
        slots: job.slots.map((slot) => slot.id === pollingSnapshotJob.job.slots[0].id ? {
          ...slot,
          status: "polling",
          attemptCount: 1,
          upstreamTaskId: "upstream_stale_snapshot",
          providerStatus: "processing"
        } : slot)
      } : job)
    }));
    let staleSnapshotPollCalls = 0;
    generationProvider.generate = async () => {
      staleSnapshotPollCalls += 1;
      return { outputs: [{ body: Buffer.from("must-not-poll.png"), fileName: "must-not-poll.png", mimeType: "image/png" }] };
    };
    generationRunner.enqueueGenerationJob(pollingSnapshotJob.job.id);
    const staleSnapshotPolling = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(pollingSnapshotJob.job.id);
      return detail.job.status === "failed" || staleSnapshotPollCalls > 0 ? detail : null;
    });
    expect(staleSnapshotPollCalls === 0, "A stale persisted request snapshot blocks resumed polling before network work");
    expect(staleSnapshotPolling.job.slots[0].errorCode === "FINAL_REQUEST_REJECTED"
      && staleSnapshotPolling.job.slots[0].details?.checks?.some((check) => check.check === "persisted_snapshot_consistency"),
    "Polling snapshot mismatch retains a structured final-request check");

    const persistenceRaceTask = await taskService.createTask({
      title: "Recheck server context after snapshot persistence", workflowType: "single", imageTypes: ["main"]
    });
    const persistenceRaceJob = await createIdentityJob(persistenceRaceTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Block a server-context race before paid work" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1", resolution: "2K" },
      pipelineVersion: "identity_creative_v1",
      providerContractVersion: "nano-banana-generation-v1"
    });
    providerRequestSnapshotService.persistProviderRequestSnapshot = async (args) => {
      const persisted = await originalIdentitySnapshotPersistence(args);
      await updateDatabase((db) => ({
        ...db,
        promptOptimizationItems: db.promptOptimizationItems.map((item) => item.id === persistenceRaceJob.job.promptOptimizationItemId ? {
          ...item,
          resolvedCreative: { ...item.resolvedCreative, grouping: "paired" }
        } : item)
      }));
      return persisted;
    };
    let persistenceRaceProviderCalls = 0;
    generationProvider.generate = async () => {
      persistenceRaceProviderCalls += 1;
      return { outputs: [{ body: Buffer.from("must-not-race.png"), fileName: "must-not-race.png", mimeType: "image/png" }] };
    };
    generationRunner.enqueueGenerationJob(persistenceRaceJob.job.id);
    const persistenceRace = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(persistenceRaceJob.job.id);
      return detail.job.status === "failed" || persistenceRaceProviderCalls > 0 ? detail : null;
    });
    expect(persistenceRaceProviderCalls === 0, "A server-context race after snapshot persistence is revalidated before Provider work");
    expect(persistenceRace.job.slots[0].statusCode === 409
      && persistenceRace.job.slots[0].errorMessage.includes("confirmed server-owned creative plan"),
    "A post-persistence server-context race retains the canonical provenance mismatch");
    expect((await readDatabase()).auditLogs.some((entry) => entry.action === "generation.provider_request_compiled"
      && entry.entityId === persistenceRaceJob.job.id), "The post-persistence race proves the second gate runs after the audit write");
    providerRequestSnapshotService.persistProviderRequestSnapshot = originalIdentitySnapshotPersistence;

    const persistenceSwitchTask = await taskService.createTask({
      title: "Recheck feature switch after snapshot persistence", workflowType: "single", imageTypes: ["main"]
    });
    const persistenceSwitchJob = await createIdentityJob(persistenceSwitchTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Block a closed feature switch before paid work" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1", resolution: "2K" },
      pipelineVersion: "identity_creative_v1",
      providerContractVersion: "nano-banana-generation-v1"
    });
    const originalPersistenceSwitchProvenance = generationService.assertIdentityGenerationProvenance;
    const originalPersistenceSwitchGenerate = generationProvider.generate;
    let persistenceSwitchPostPersistenceProvenanceObserved = false;
    let persistenceSwitchGateConsumed = false;
    let persistenceSwitchProviderCalls = 0;
    try {
      providerRequestSnapshotService.persistProviderRequestSnapshot = async (args) => {
        const persisted = await originalIdentitySnapshotPersistence(args);
        process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";
        generationService.assertIdentityGenerationProvenance = (...provenanceArgs) => {
          const provenance = originalPersistenceSwitchProvenance(...provenanceArgs);
          if (!persistenceSwitchPostPersistenceProvenanceObserved
            && provenanceArgs[0]?.id === persistenceSwitchJob.job.id) {
            persistenceSwitchPostPersistenceProvenanceObserved = true;
            setImmediate(() => { persistenceSwitchGateConsumed = true; });
          }
          return provenance;
        };
        return persisted;
      };
      generationProvider.generate = async () => {
        persistenceSwitchProviderCalls += 1;
        return { outputs: [{ body: Buffer.from("must-not-switch.png"), fileName: "must-not-switch.png", mimeType: "image/png" }] };
      };
      generationRunner.enqueueGenerationJob(persistenceSwitchJob.job.id);
      await waitFor(() => persistenceSwitchGateConsumed);
      const persistenceSwitch = await generationService.getGenerationJob(persistenceSwitchJob.job.id);
      expect(persistenceSwitchProviderCalls === 0, "A feature switch closed after snapshot persistence blocks Provider work");
      expect(persistenceSwitch.job.slots[0].status === "submitting" && !persistenceSwitch.job.slots[0].failureCategory,
        "The post-persistence feature switch does not rewrite the existing Job into a synthetic failure");
    } finally {
      process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "true";
      providerRequestSnapshotService.persistProviderRequestSnapshot = originalIdentitySnapshotPersistence;
      generationService.assertIdentityGenerationProvenance = originalPersistenceSwitchProvenance;
      generationProvider.generate = originalPersistenceSwitchGenerate;
    }

    const auditsBeforeUnsafeSnapshot = (await readDatabase()).auditLogs.length;
    await providerRequestSnapshotService.persistProviderRequestSnapshot({
      jobId: snapshotJob.job.id,
      slotId: snapshotJob.job.slots[0].id,
      attempt: 2,
      snapshot: { ...safeProviderSnapshot, privateUrl: "https://private.example/image.png" }
    }).then(
      () => { throw new Error("Unsafe Provider request snapshot must fail"); },
      (error) => expect(error.code === "PROVIDER_REQUEST_SNAPSHOT_INVALID", "Unsafe snapshots fail with a deterministic code")
    );
    expect((await readDatabase()).auditLogs.length === auditsBeforeUnsafeSnapshot, "Unsafe snapshots are rejected without an audit write");
    await providerRequestSnapshotService.persistProviderRequestSnapshot({
      jobId: snapshotJob.job.id,
      slotId: snapshotJob.job.slots[0].id,
      attempt: 3,
      snapshot: { ...safeProviderSnapshot, resolution: "1K" }
    }).then(
      () => { throw new Error("A downgraded identity snapshot must fail"); },
      (error) => expect(error.code === "PROVIDER_REQUEST_SNAPSHOT_INVALID", "Snapshot persistence independently requires 2K")
    );
    expect((await readDatabase()).auditLogs.length === auditsBeforeUnsafeSnapshot, "A downgraded snapshot is rejected without an audit write");

    const persistenceFailureTask = await taskService.createTask({
      title: "Snapshot persistence failure", workflowType: "single", imageTypes: ["main"]
    });
    const persistenceFailureJob = await createIdentityJob(persistenceFailureTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Never submit without the audit snapshot" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1", resolution: "2K" },
      pipelineVersion: "identity_creative_v1",
      providerContractVersion: "nano-banana-generation-v1"
    });
    providerRequestSnapshotService.persistProviderRequestSnapshot = async () => {
      const error = new Error("snapshot storage unavailable");
      error.code = "PROVIDER_REQUEST_SNAPSHOT_PERSIST_FAILED";
      error.failureCategory = "validation";
      throw error;
    };
    let callsAfterPersistenceFailure = 0;
    generationProvider.generate = async () => {
      callsAfterPersistenceFailure += 1;
      return { outputs: [] };
    };
    generationRunner.enqueueGenerationJob(persistenceFailureJob.job.id);
    const failedPersistenceJob = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(persistenceFailureJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(callsAfterPersistenceFailure === 0, "Snapshot persistence failure performs zero Provider/network calls");
    expect(failedPersistenceJob.job.slots[0].attemptCount === 1, "Snapshot persistence failure does not start a paid retry");

    providerRequestSnapshotService.persistProviderRequestSnapshot = originalIdentitySnapshotPersistence;
    const noRetryTask = await taskService.createTask({
      title: "No automatic identity retry", workflowType: "single", imageTypes: ["main"]
    });
    const noRetryJob = await createIdentityJob(noRetryTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Fail once without another paid submission" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official", size: "1:1", resolution: "2K" },
      pipelineVersion: "identity_creative_v1",
      providerContractVersion: "nano-banana-generation-v1"
    });
    let identityPaidAttempts = 0;
    generationProvider.generate = async () => {
      identityPaidAttempts += 1;
      const error = new Error("upstream failed");
      error.providerStatus = "failed";
      error.failureCategory = "upstream";
      throw error;
    };
    generationRunner.enqueueGenerationJob(noRetryJob.job.id);
    await waitFor(() => identityPaidAttempts === 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const noRetryResult = await generationService.getGenerationJob(noRetryJob.job.id);
    expect(noRetryResult.job.status === "failed" && noRetryResult.job.slots[0].attemptCount === 1,
      "identity_creative_v1 never schedules an automatic paid retry");
  } finally {
    generationProvider.compileRequest = originalIdentityCompileRequest;
    providerRequestSnapshotService.persistProviderRequestSnapshot = originalIdentitySnapshotPersistence;
    generationProvider.generate = originalIdentityGenerate;
    if (previousIdentityPipelineEnabled === undefined) delete process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED;
    else process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = previousIdentityPipelineEnabled;
  }

  const originalExpiredRevisionGenerate = generationProvider.generate;
  let expiredRevisionProviderCalls = 0;
  let expiredRevisionAborted = false;
  try {
    generationProvider.generate = async ({ signal }) => {
      expiredRevisionProviderCalls += 1;
      await new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => {
          expiredRevisionAborted = true;
          reject(signal.reason);
        }, { once: true });
      });
    };
    const expiredRevisionTask = await taskService.createTask({
      title: "Expired suite revision",
      workflowType: "suite",
      imageTypes: ["main"]
    });
    const expiredRevisionJob = await generationService.createGenerationJob(expiredRevisionTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not invoke the Provider after the revision deadline" },
      modelConfig: { provider: "apimart", model: "gpt-image-2" },
      revisionBudgetMs: 20
    });
    generationRunner.enqueueGenerationJob(expiredRevisionJob.job.id);
    const expiredRevision = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(expiredRevisionJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(expiredRevisionProviderCalls === 1, "A revision budget must start when its Provider execution starts");
    expect(expiredRevisionAborted, "A revision timeout must abort the active Provider operation");
    expect(expiredRevision.job.slots[0].failureCategory === "timeout", "An expired revision must retain timeout classification");
    expect(expiredRevision.job.slots[0].errorMessage === "修改超时（已等待10分钟），请重试", "An expired revision must expose actionable timeout copy");
  } finally {
    generationProvider.generate = originalExpiredRevisionGenerate;
  }

  const originalPipelineGateGenerate = generationProvider.generate;
  const previousPipelineGate = process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED;
  let disabledPipelineProviderCalls = 0;
  try {
    process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "true";
    generationProvider.generate = async () => {
      disabledPipelineProviderCalls += 1;
      return { outputs: [{ body: Buffer.from("disabled-pipeline.png"), fileName: "disabled-pipeline.png", mimeType: "image/png" }] };
    };
    const disabledPipelineTask = await taskService.createTask({
      title: "Disabled identity pipeline", workflowType: "single", imageTypes: ["main"]
    });
    const disabledPipelineJob = await createIdentityJob(disabledPipelineTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not submit after the pipeline switch closes" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" },
      pipelineVersion: "identity_creative_v1"
    });
    process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";
    const disabledPipelineBefore = await generationService.getGenerationJob(disabledPipelineJob.job.id);
    generationRunner.enqueueGenerationJob(disabledPipelineJob.job.id);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const disabledPipeline = await generationService.getGenerationJob(disabledPipelineJob.job.id);
    expect(disabledPipelineProviderCalls === 0, "Disabled pipeline must not invoke the Provider");
    expect(JSON.stringify(disabledPipeline) === JSON.stringify(disabledPipelineBefore), "Disabled pipeline leaves the queued Job and slot unchanged");
    process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "true";
    const recoveredDisabledPipelineTask = await taskService.createTask({
      title: "Recovered disabled identity pipeline", workflowType: "single", imageTypes: ["main"]
    });
    const recoveredDisabledPipelineJob = await createIdentityJob(recoveredDisabledPipelineTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not recover into a disabled pipeline" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" },
      pipelineVersion: "identity_creative_v1"
    });
    process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";
    const recoveredDisabledBefore = await generationService.getGenerationJob(recoveredDisabledPipelineJob.job.id);
    await generationRunner.recoverInterruptedJobs();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const recoveredDisabledPipeline = await generationService.getGenerationJob(recoveredDisabledPipelineJob.job.id);
    expect(disabledPipelineProviderCalls === 0, "Disabled recovered pipeline must not invoke the Provider");
    expect(JSON.stringify(recoveredDisabledPipeline) === JSON.stringify(recoveredDisabledBefore),
      "Disabled startup recovery leaves the existing identity Job unchanged");
  } finally {
    generationProvider.generate = originalPipelineGateGenerate;
    if (previousPipelineGate === undefined) delete process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED;
    else process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = previousPipelineGate;
  }

  const originalSwitchDuringSubmissionGenerate = generationProvider.generate;
  const originalMarkSlotSubmitting = generationService.markSlotSubmitting;
  const previousSwitchDuringSubmission = process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED;
  let switchDuringSubmissionProviderCalls = 0;
  try {
    process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "true";
    generationProvider.generate = async () => {
      switchDuringSubmissionProviderCalls += 1;
      return { outputs: [{ body: Buffer.from("switch-during-submission.png"), fileName: "switch-during-submission.png", mimeType: "image/png" }] };
    };
    const switchDuringSubmissionTask = await taskService.createTask({
      title: "Pipeline closes during submission", workflowType: "single", imageTypes: ["main"]
    });
    const switchDuringSubmissionJob = await createIdentityJob(switchDuringSubmissionTask, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Recheck before Provider submission" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" },
      pipelineVersion: "identity_creative_v1"
    });
    generationService.markSlotSubmitting = async (...args) => {
      const submitted = await originalMarkSlotSubmitting(...args);
      process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = "false";
      return submitted;
    };
    generationRunner.enqueueGenerationJob(switchDuringSubmissionJob.job.id);
    await new Promise((resolve) => setTimeout(resolve, 25));
    const switchDuringSubmission = await generationService.getGenerationJob(switchDuringSubmissionJob.job.id);
    expect(switchDuringSubmissionProviderCalls === 0, "A closed switch between submission and Provider invocation blocks the Provider");
    expect(switchDuringSubmission.job.slots[0].status === "submitting" && !switchDuringSubmission.job.slots[0].failureCategory,
      "A switch closed during submission does not rewrite the Job into a synthetic failure");
  } finally {
    generationProvider.generate = originalSwitchDuringSubmissionGenerate;
    generationService.markSlotSubmitting = originalMarkSlotSubmitting;
    if (previousSwitchDuringSubmission === undefined) delete process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED;
    else process.env.PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED = previousSwitchDuringSubmission;
  }

  const historicalStandaloneTask = await taskService.createTask({
    title: "Historical standalone generation", workflowType: "single", imageTypes: ["main"]
  });
  const historicalStandaloneJob = await generationService.createGenerationJob(historicalStandaloneTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Read a versionless standalone generation job" },
    modelConfig: { provider: "apimart" }
  });
  await updateDatabase((db) => ({
    ...db,
    generationJobs: db.generationJobs.map((job) => {
      if (job.id !== historicalStandaloneJob.job.id) return job;
      const { pipelineVersion, ...versionlessJob } = job;
      return versionlessJob;
    })
  }));
  const historicalStandalone = await generationService.getGenerationJob(historicalStandaloneJob.job.id);
  expect(historicalStandalone.job.pipelineVersion === "legacy_v5", "Historical standalone generation jobs read as legacy_v5");
  expect(!Object.prototype.hasOwnProperty.call(
    (await readDatabase()).generationJobs.find((job) => job.id === historicalStandaloneJob.job.id),
    "pipelineVersion"
  ), "Historical standalone generation reads do not mutate storage");

  const restartExpiredTask = await taskService.createTask({
    title: "Restarted expired revision",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  const restartExpiredJob = await generationService.createGenerationJob(restartExpiredTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Recover as timeout after restart" },
    modelConfig: { provider: "apimart", model: "gpt-image-2" },
    revisionBudgetMs: 10
  });
  await generationService.markSlotSubmitting(restartExpiredJob.job.id, restartExpiredJob.job.slots[0].id);
  await new Promise((resolve) => setTimeout(resolve, 15));
  await generationRunner.recoverInterruptedJobs();
  const restartExpired = await generationService.getGenerationJob(restartExpiredJob.job.id);
  expect(restartExpired.job.slots[0].failureCategory === "timeout", "Restart recovery must retain the revision timeout terminal state");
  expect(restartExpired.job.slots[0].errorMessage === "修改超时（已等待10分钟），请重试", "Restart recovery must expose revision timeout copy");

  const enqueueErrors = [];
  const unhandledEnqueueRejections = [];
  const originalConsoleError = console.error;
  const onUnhandledEnqueueRejection = (error) => unhandledEnqueueRejections.push(error);
  process.on("unhandledRejection", onUnhandledEnqueueRejection);
  console.error = (...args) => enqueueErrors.push(args);
  try {
    const enqueueResult = generationRunner.enqueueGenerationJob("job_missing_fire_and_forget");
    expect(!enqueueResult?.then, "Fire-and-forget enqueue should not expose a rejecting Promise to route callers");
    await waitFor(() => enqueueErrors.length > 0);
    expect(unhandledEnqueueRejections.length === 0, "A failed job expansion must not emit unhandledRejection");
    expect(enqueueErrors.some((args) => String(args[0]).includes("job_missing_fire_and_forget")),
      "A failed job expansion should be logged with its job ID");
  } finally {
    console.error = originalConsoleError;
    process.removeListener("unhandledRejection", onUnhandledEnqueueRejection);
  }

  const expansionRecoveryTask = await taskService.createTask({
    title: "Transient expansion recovery",
    workflowType: "single",
    imageTypes: ["main"]
  });
  const expansionRecoveryJob = await generationService.createGenerationJob(expansionRecoveryTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Recover a persisted job after a temporary storage read failure" },
    modelConfig: { provider: "apimart" }
  });
  const databasePath = path.join(process.env.STORAGE_DIR, "db.json");
  const validDatabase = await fs.readFile(databasePath, "utf8");
  const transientExpansionErrors = [];
  let expansionDatabaseRestored = false;
  console.error = (...args) => transientExpansionErrors.push(args);
  try {
    await fs.writeFile(databasePath, "{temporary-invalid-json", "utf8");
    generationRunner.enqueueGenerationJob(expansionRecoveryJob.job.id);
    await waitFor(() => transientExpansionErrors.length > 0);
    await fs.writeFile(databasePath, validDatabase, "utf8");
    expansionDatabaseRestored = true;
    const recoveredExpansion = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(expansionRecoveryJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(recoveredExpansion.versions.length === 1,
      "A persisted job should start automatically after a transient expansion read failure");
  } finally {
    console.error = originalConsoleError;
    if (!expansionDatabaseRestored) await fs.writeFile(databasePath, validDatabase, "utf8").catch(() => undefined);
  }

  expect(createFailureDiagnostic(Object.assign(new Error("bad request"), { statusCode: 422 })).failureCategory === "validation", "HTTP 422 should be validation");
  expect(createFailureDiagnostic(Object.assign(new Error("payment required"), { statusCode: 402 })).failureCategory === "authentication", "HTTP 402 should be authentication");
  expect(createFailureDiagnostic(new Error("Client network socket disconnected before secure TLS connection was established")).failureCategory === "pre_tls_network", "TLS disconnect before a request is sent should be safe to retry");
  expect(createFailureDiagnostic(Object.assign(new Error("proxy closed"), { failureCategory: "proxy_unavailable" })).failureCategory === "proxy_unavailable", "Proxy preflight should remain actionable");

  const originalConcurrentGenerate = generationProvider.generate;
  const concurrentRelease = deferred();
  const concurrentCalls = new Map();
  const concurrentActive = new Map();
  const concurrentMaxByTask = new Map();
  let concurrentActiveGlobal = 0;
  let concurrentMaxGlobal = 0;
  try {
    generationProvider.generate = async (input) => {
      const taskId = input.task.id;
      const callKey = `${taskId}:${input.slotIndex}`;
      concurrentCalls.set(callKey, (concurrentCalls.get(callKey) || 0) + 1);
      concurrentActiveGlobal += 1;
      concurrentActive.set(taskId, (concurrentActive.get(taskId) || 0) + 1);
      concurrentMaxGlobal = Math.max(concurrentMaxGlobal, concurrentActiveGlobal);
      concurrentMaxByTask.set(taskId, Math.max(
        concurrentMaxByTask.get(taskId) || 0,
        concurrentActive.get(taskId)
      ));
      await concurrentRelease.promise;
      concurrentActiveGlobal -= 1;
      concurrentActive.set(taskId, concurrentActive.get(taskId) - 1);
      return {
        outputs: [{
          body: Buffer.from(`parallel-${callKey}`),
          fileName: `parallel-${input.slotIndex}.png`,
          mimeType: "image/png"
        }]
      };
    };

    const concurrentTasks = [];
    const concurrentJobs = [];
    for (const label of ["A", "B", "C"]) {
      const concurrentTask = await taskService.createTask({
        title: `Parallel suite ${label}`,
        workflowType: "suite",
        imageTypes: ["main"]
      });
      const concurrentJob = await generationService.createGenerationJob(concurrentTask.id, {
        requestedCount: 6,
        imageType: "main",
        prompt: { userPrompt: `Run parallel suite ${label}` },
        modelConfig: { provider: "apimart" }
      });
      concurrentTasks.push(concurrentTask);
      concurrentJobs.push(concurrentJob.job);
    }
    for (const job of concurrentJobs) await generationRunner.enqueueGenerationJob(job.id);
    for (const job of concurrentJobs) await generationRunner.enqueueGenerationJob(job.id);

    await waitFor(() => concurrentActiveGlobal === 12);
    expect(concurrentMaxGlobal === 12, "Runner must expose exactly twelve global slot workers");
    const activeCounts = concurrentTasks.map((item) => concurrentActive.get(item.id) || 0).sort((a, b) => a - b);
    expect(JSON.stringify(activeCounts) === JSON.stringify([0, 6, 6]),
      `Two suites may fill six slots each while the third remains queued: ${JSON.stringify(Object.fromEntries(concurrentActive))}`);

    concurrentRelease.resolve();
    await Promise.all(concurrentJobs.map((job) => waitFor(async () => {
      const detail = await generationService.getGenerationJob(job.id);
      return detail.job.status === "succeeded" ? detail : null;
    })));
    expect([...concurrentCalls.values()].every((count) => count === 1), "Duplicate job enqueue must not run a slot twice");
  } finally {
    concurrentRelease.resolve();
    generationProvider.generate = originalConcurrentGenerate;
  }

  const task = await taskService.createTask({
    title: "Async suite",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  let rejectedTooManyCandidates = false;
  try {
    await generationService.createGenerationJob(task.id, {
      requestedCount: 7,
      imageType: "main",
      prompt: { userPrompt: "Reject more than six candidates" },
      modelConfig: { provider: "apimart" }
    });
  } catch (error) {
    rejectedTooManyCandidates = error.code === "VALIDATION_ERROR";
  }
  expect(rejectedTooManyCandidates, "Suite generation should reject requests above six candidates");

  const jobsBeforeInvalidCounts = (await readDatabase()).generationJobs.length;
  const invalidServiceCounts = [];
  for (const requestedCount of [0, 1.5, "invalid", true, [2], {}, "2"]) {
    const error = await generationService.createGenerationJob(task.id, {
      requestedCount,
      imageType: "main",
      prompt: { userPrompt: "Reject an explicit invalid count" },
      modelConfig: { provider: "apimart" }
    }).then(() => null, (failure) => failure);
    if (error?.status !== 400 || error?.code !== "VALIDATION_ERROR") invalidServiceCounts.push(requestedCount);
  }
  const jobsAfterInvalidCounts = (await readDatabase()).generationJobs.length;
  expect(invalidServiceCounts.length === 0 && jobsAfterInvalidCounts === jobsBeforeInvalidCounts,
    `Service should reject invalid requestedCount values before persistence: ${invalidServiceCounts.join(", ")}`);

  const started = Date.now();
  const created = await generationService.createGenerationJob(task.id, {
    requestedCount: 6,
    imageType: "main",
    prompt: { userPrompt: "Generate six independent candidates" },
    modelConfig: { provider: "apimart" },
    idempotencyKey: "async-suite-contract"
  });
  expect(Date.now() - started < 60, "Creation should return before provider completion");
  expect(created.job.slots.length === 6, "Suite job should expose six slots");
  expect(created.job.slots.every((slot) => slot.status === "queued"), "Every slot should initially be queued");

  const duplicate = await generationService.createGenerationJob(task.id, {
    requestedCount: 6,
    imageType: "main",
    prompt: { userPrompt: "Generate six independent candidates" },
    modelConfig: { provider: "apimart" },
    idempotencyKey: "async-suite-contract"
  });
  expect(duplicate.job.id === created.job.id, "Idempotent submission should reuse the existing job");

  generationRunner.enqueueGenerationJob(created.job.id);
  await waitFor(async () => {
    const detail = await generationService.getGenerationJob(created.job.id);
    const succeeded = detail.job.slots.filter((slot) => slot.status === "succeeded").length;
    return succeeded > 0 ? detail : null;
  });
  const complete = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(created.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(complete.versions.length === 6, "Every successful slot should persist one version");
  expect(new Set(complete.versions.map((version) => version.versionNumber)).size === 1, "Suite candidates should share a version number");
  const reopened = await taskService.getTaskDetail(task.id);
  expect(
    reopened.versions.map((version) => version.candidateIndex).join(",") === "1,2,3,4,5,6",
    "Reopened task versions should use deterministic candidate order"
  );
  expect(complete.versions.every((version) => version.isSaved === true), "New candidates should be saved by default");
  expect(complete.versions.every((version) => version.selectionCount === 0), "New generated versions start with zero adoptions");
  expect((await historyService.listHistory({ taskId: task.id })).length === 6, "Every generated candidate should appear in saved history by default");
  await versionService.selectVersions(complete.versions.slice(0, 2).map((version) => version.id));
  const savedHistory = await historyService.listHistory({ taskId: task.id });
  expect(savedHistory.length === 6, "Selecting candidates should not remove other automatically saved results from history");
  expect(complete.versions.slice(0, 2).every((version) => savedHistory.some((item) => item.versionId === version.id)), "Saved history should contain selected candidates");
  await versionService.deleteVersion(complete.versions[0].id);
  expect((await historyService.listHistory({ taskId: task.id })).length === 5, "Deleting a saved version should remove it from saved history");
  const restored = await versionService.selectVersion(complete.versions[0].id);
  expect(restored.version.status === "generated" && !restored.version.deletedAt, "Saving a deleted version again should restore it");
  expect((await historyService.listHistory({ taskId: task.id })).length === 6, "A restored version should return to saved history");

  const legacyVersion = { ...complete.versions[2], id: "version_legacy_saved", isSelected: false };
  delete legacyVersion.isSaved;
  await updateDatabase((db) => ({ ...db, generatedVersions: [legacyVersion, ...db.generatedVersions] }));
  const compatibleHistory = await historyService.listHistory({ taskId: task.id });
  expect(compatibleHistory.some((item) => item.versionId === legacyVersion.id), "Legacy versions without an explicit save flag should remain visible");

  process.env.MOCK_FAIL_SLOT_INDEX = "2";
  const retryTask = await taskService.createTask({
    title: "Retry suite",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  const retryJob = await generationService.createGenerationJob(retryTask.id, {
    requestedCount: 3,
    imageType: "main",
    prompt: { userPrompt: "Exercise partial failure" },
    modelConfig: { provider: "apimart" }
  });
  generationRunner.enqueueGenerationJob(retryJob.job.id);
  const partial = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(retryJob.job.id);
    return detail.job.status === "partial_failed" ? detail : null;
  });
  const failedSlot = partial.job.slots.find((slot) => slot.status === "failed");
  expect(failedSlot.failureCategory === "unknown", "A failed slot should retain a normalized failure category");
  const failureAudits = await auditService.listAuditLogs({
    action: "generation.failed",
    entityId: retryJob.job.id
  });
  const failureAudit = failureAudits.find((item) => item.metadata?.slotId === failedSlot.id);
  expect(failureAudit, "A failed slot should create a generation.failed audit record");
  expect(failureAudit.metadata.provider === "apimart", "Failure audit should retain the persisted selected provider");
  expect(failureAudit.metadata.failureCategory === "unknown", "Failure audit should retain the normalized category");
  expect(
    !JSON.stringify(failureAudit.metadata).includes("Bearer "),
    "Failure audit metadata must not contain authorization values"
  );
  const preservedIds = partial.versions.map((version) => version.id);
  delete process.env.MOCK_FAIL_SLOT_INDEX;
  await generationRunner.retryGenerationSlot(partial.job.id, failedSlot.id);
  const retried = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(partial.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  expect(preservedIds.every((id) => retried.versions.some((version) => version.id === id)), "Retry must preserve successful sibling versions");
  expect(retried.versions.length === 3, "Retry should add only the missing version");

  const originalTimeoutRetryGenerate = generationProvider.generate;
  let timeoutRetryUpstreamTaskId = null;
  try {
    generationProvider.generate = async (input) => {
      timeoutRetryUpstreamTaskId = input.upstreamTaskId || "";
      return { outputs: [{ body: Buffer.from("fresh-timeout-retry-image"), fileName: "fresh-timeout-retry.png", mimeType: "image/png" }] };
    };
    const timeoutRetryTask = await taskService.createTask({
      title: "Retry accepted timeout as a fresh submission",
      workflowType: "single",
      imageTypes: ["main"]
    });
    const timeoutRetryJob = await generationService.createGenerationJob(timeoutRetryTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "A terminal provider timeout must be retryable" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    const timeoutRetrySlotId = timeoutRetryJob.job.slots[0].id;
    await generationService.markSlotSubmitting(timeoutRetryJob.job.id, timeoutRetrySlotId);
    await generationService.markSlotPolling(timeoutRetryJob.job.id, timeoutRetrySlotId, {
      upstreamTaskId: "task_timeout_retry_original",
      providerStatus: "submitted"
    });
    await generationService.failSlot(timeoutRetryJob.job.id, timeoutRetrySlotId, Object.assign(
      new Error("生成超过 6 分钟，请重试"),
      {
        upstreamTaskId: "task_timeout_retry_original",
        providerStatus: "timeout",
        failureCategory: "timeout"
      }
    ));
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id !== timeoutRetryJob.job.id ? job : {
        ...job,
        slots: job.slots.map((slot) => slot.id !== timeoutRetrySlotId ? slot : {
          ...slot,
          startedAt: new Date(Date.now() - GENERATION_TIMEOUT_MS - 1).toISOString()
        })
      })
    }));
    await generationRunner.retryGenerationSlot(timeoutRetryJob.job.id, timeoutRetrySlotId);
    const timeoutRetried = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(timeoutRetryJob.job.id);
      return ["succeeded", "failed"].includes(detail.job.status) ? detail : null;
    });
    expect(timeoutRetried.job.status === "succeeded",
      "Retrying a terminal timeout must reset the previous generation deadline before submitting a fresh Provider task");
    expect(timeoutRetryUpstreamTaskId === "",
      "Retrying a terminal accepted timeout must submit a fresh Provider task instead of polling the expired task");
    expect(timeoutRetried.job.slots[0].upstreamTaskId !== "task_timeout_retry_original",
      "A fresh timeout retry must not retain the expired upstream task ID");
  } finally {
    generationProvider.generate = originalTimeoutRetryGenerate;
  }

  const originalNetworkRetryGenerate = generationProvider.generate;
  try {
    let receivedTaskId;
    generationProvider.generate = async (input) => {
      receivedTaskId = input.upstreamTaskId;
      return { outputs: [{ body: Buffer.from("recovered-image"), fileName: "recovered.png", mimeType: "image/png" }] };
    };
    const task = await taskService.createTask({ title: "Recover failed accepted network task", workflowType: "single", imageTypes: ["main"] });
    const created = await generationService.createGenerationJob(task.id, {
      requestedCount: 1, imageType: "main", prompt: { userPrompt: "recover" },
      modelConfig: { provider: "apimart", model: "gpt-image-2" }
    });
    const slotId = created.job.slots[0].id;
    await generationService.markSlotSubmitting(created.job.id, slotId);
    await generationService.markSlotPolling(created.job.id, slotId, { upstreamTaskId: "existing-network-task", providerStatus: "processing" });
    await generationService.failSlot(created.job.id, slotId, Object.assign(new Error("task status request failed: other side closed"), {
      upstreamTaskId: "existing-network-task", failureCategory: "unknown"
    }));
    await generationRunner.retryGenerationSlot(created.job.id, slotId);
    await waitFor(async () => (await generationService.getGenerationJob(created.job.id)).job.status === "succeeded");
    expect(receivedTaskId === "existing-network-task", "A historical failed socket query must resume its accepted task instead of submitting again");
  } finally {
    generationProvider.generate = originalNetworkRetryGenerate;
  }

  // Exercise the final Provider -> runner -> job/audit boundary without making a billable external request.
  const originalGenerate = generationProvider.generate;
  let structuredFailure;
  try {
    generationProvider.generate = async () => {
      const error = new Error("APIMart model rejected the request");
      Object.assign(error, {
        provider: "apimart",
        model: "gemini-3-pro-image-preview-official",
        statusCode: 502,
        upstreamTaskId: "task_audit_contract",
        providerStatus: "failed",
        requestStage: "task_status",
        transportCode: "UND_ERR_SOCKET",
        failureCategory: "upstream"
      });
      throw error;
    };
    const diagnosticTask = await taskService.createTask({
      title: "Structured Provider failure",
      workflowType: "single",
      imageTypes: ["main"]
    });
    const diagnosticJob = await generationService.createGenerationJob(diagnosticTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Persist structured Provider diagnostics" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    generationRunner.enqueueGenerationJob(diagnosticJob.job.id);
    structuredFailure = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(diagnosticJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
  } finally {
    generationProvider.generate = originalGenerate;
  }
  const structuredSlot = structuredFailure.job.slots[0];
  expect(structuredSlot.statusCode === 502, "A failed slot should retain the Provider HTTP status");
  expect(structuredSlot.upstreamTaskId === "task_audit_contract", "A failed slot should retain the APIMart task_id");
  expect(structuredSlot.providerStatus === "failed", "A failed slot should retain the APIMart terminal status");
  expect(structuredSlot.requestStage === "task_status" && structuredSlot.transportCode === "UND_ERR_SOCKET",
    "A failed slot should retain the safe request stage and transport code");
  const structuredAudits = await auditService.listAuditLogs({
    action: "generation.failed",
    entityId: structuredFailure.job.id
  });
  const structuredAudit = structuredAudits.find((item) => item.metadata?.slotId === structuredSlot.id);
  expect(structuredAudit?.metadata.statusCode === 502, "Failure audit should retain the Provider HTTP status");
  expect(structuredAudit?.metadata.upstreamTaskId === "task_audit_contract", "Failure audit should retain the APIMart task_id");
  expect(structuredAudit?.metadata.providerStatus === "failed", "Failure audit should retain the APIMart terminal status");
  expect(structuredAudit?.metadata.requestStage === "task_status" && structuredAudit?.metadata.transportCode === "UND_ERR_SOCKET",
    "Failure audit should retain the safe request stage and transport code");

  const downloadFailureTask = await taskService.createTask({
    title: "Retain accepted task after image download failure", workflowType: "single", imageTypes: ["main"]
  });
  const downloadFailureJob = await generationService.createGenerationJob(downloadFailureTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Retrieve the existing image without generating again" },
    modelConfig: { provider: "apimart", model: "gpt-image-2" }
  });
  const downloadFailureSlotId = downloadFailureJob.job.slots[0].id;
  await generationService.markSlotSubmitting(downloadFailureJob.job.id, downloadFailureSlotId);
  await generationService.markSlotPolling(downloadFailureJob.job.id, downloadFailureSlotId, {
    upstreamTaskId: "task_download_recovery", providerStatus: "processing"
  });
  await generationService.failSlot(downloadFailureJob.job.id, downloadFailureSlotId,
    new Error("generated image download target must resolve only to public IP addresses"));
  const downloadFailure = await generationService.getGenerationJob(downloadFailureJob.job.id);
  expect(downloadFailure.job.slots[0].upstreamTaskId === "task_download_recovery",
    "A download error without upstream fields must preserve the accepted task ID for result recovery");
  expect(downloadFailure.job.slots[0].providerStatus === "processing",
    "A download error must retain the last known upstream status without inventing a terminal status");
  const downloadFailureAudits = await auditService.listAuditLogs({
    action: "generation.failed", entityId: downloadFailureJob.job.id
  });
  expect(downloadFailureAudits[0]?.metadata.upstreamTaskId === "task_download_recovery",
    "The download failure audit must retain the accepted task ID");
  expect((await readDatabase()).errorEvents.some((event) => event.jobId === downloadFailureJob.job.id
    && event.upstreamTaskId === "task_download_recovery"),
    "The download failure event must retain the accepted task ID");

  const progressTask = await taskService.createTask({
    title: "Per-image APIMart progress",
    workflowType: "single",
    imageTypes: ["main"]
  });
  const progressJob = await generationService.createGenerationJob(progressTask.id, {
    requestedCount: 2,
    imageType: "main",
    prompt: { userPrompt: "Keep upstream task progress isolated by image" },
    modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
  });
  const [firstProgressSlot, secondProgressSlot] = progressJob.job.slots;
  for (const [slot, upstreamTaskId] of [[firstProgressSlot, "task_progress_1"], [secondProgressSlot, "task_progress_2"]]) {
    await generationService.markSlotSubmitting(progressJob.job.id, slot.id);
    await generationService.markSlotPolling(progressJob.job.id, slot.id, { upstreamTaskId, providerStatus: "submitted" });
  }
  await generationService.markSlotProgress(progressJob.job.id, firstProgressSlot.id, {
    upstreamTaskId: "task_progress_1", providerStatus: "processing", providerProgress: 62
  });
  await generationService.markSlotProgress(progressJob.job.id, secondProgressSlot.id, {
    upstreamTaskId: "task_progress_2", providerStatus: "processing", providerProgress: 29
  });
  let progressDetail = await generationService.getGenerationJob(progressJob.job.id);
  expect(progressDetail.job.slots[0].providerProgress === 62 && progressDetail.job.slots[1].providerProgress === 29,
    "Different APIMart task IDs should persist independent per-image progress");
  await generationService.markSlotProgress(progressJob.job.id, firstProgressSlot.id, {
    upstreamTaskId: "task_progress_2", providerStatus: "processing", providerProgress: 91
  });
  progressDetail = await generationService.getGenerationJob(progressJob.job.id);
  expect(progressDetail.job.slots[0].providerProgress === 62 && progressDetail.job.slots[1].providerProgress === 29,
    "A progress event from another APIMart task ID must not update the slot");
  await generationService.resetSlot(progressJob.job.id, firstProgressSlot.id);
  progressDetail = await generationService.getGenerationJob(progressJob.job.id);
  expect(progressDetail.job.slots[0].providerProgress === undefined,
    "Resetting a slot for a new generation attempt should clear old Provider progress");

  const originalRecoveryGenerate = generationProvider.generate;
  let durableSubmissions = 0;
  let durableResumes = 0;
  try {
    generationProvider.generate = async (input) => {
      if (!input.upstreamTaskId) {
        durableSubmissions += 1;
        await input.onTaskAccepted({ upstreamTaskId: "task_durable_resume", providerStatus: "submitted" });
        await input.onTaskProgress({ upstreamTaskId: "task_durable_resume", providerStatus: "processing", providerProgress: 62 });
        const error = new Error("temporary poll disconnect");
        Object.assign(error, {
          provider: "apimart",
          upstreamTaskId: "task_durable_resume",
          failureCategory: "network",
          recoveryPending: true
        });
        throw error;
      }
      durableResumes += 1;
      return { outputs: [{ body: Buffer.from("resumed-image"), fileName: "resumed.png", mimeType: "image/png" }] };
    };
    const durableTask = await taskService.createTask({
      title: "Durable APIMart recovery",
      workflowType: "single",
      imageTypes: ["main"]
    });
    const durableJob = await generationService.createGenerationJob(durableTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Resume the accepted task without resubmission" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    generationRunner.enqueueGenerationJob(durableJob.job.id);
    const waitingRecovery = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(durableJob.job.id);
      return detail.job.slots[0].status === "waiting_recovery" ? detail : null;
    });
    expect(waitingRecovery.job.slots[0].upstreamTaskId === "task_durable_resume", "Accepted task ID should be durable before recovery");
    expect(waitingRecovery.job.slots[0].providerProgress === 62, "Recovery should retain the last real APIMart progress value");
    await generationRunner.retryGenerationSlot(durableJob.job.id, waitingRecovery.job.slots[0].id);
    const durableComplete = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(durableJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(durableSubmissions === 1 && durableResumes === 1, "Recovery should poll the accepted task without resubmission");
    expect(durableComplete.versions.length === 1, "Recovered task should persist exactly one version");
  } finally {
    generationProvider.generate = originalRecoveryGenerate;
  }

  const originalReplenishmentGenerate = generationProvider.generate;
  let replenishmentSubmissions = 0;
  try {
    generationProvider.generate = async (input) => {
      replenishmentSubmissions += 1;
      const upstreamTaskId = `task_replenishment_${replenishmentSubmissions}`;
      await input.onTaskAccepted({ upstreamTaskId, providerStatus: "submitted" });
      if (replenishmentSubmissions === 1) {
        const error = new Error("APIMart task failed definitively");
        Object.assign(error, {
          provider: "apimart",
          upstreamTaskId,
          providerStatus: "failed",
          failureCategory: "upstream"
        });
        throw error;
      }
      return { outputs: [{ body: Buffer.from("replenished-image"), fileName: "replenished.png", mimeType: "image/png" }] };
    };
    const replenishmentTask = await taskService.createTask({
      title: "Definitive upstream replenishment",
      workflowType: "single",
      imageTypes: ["main"]
    });
    const replenishmentJob = await generationService.createGenerationJob(replenishmentTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Safely replenish a definitive failure" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    generationRunner.enqueueGenerationJob(replenishmentJob.job.id);
    const replenished = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(replenishmentJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(replenishmentSubmissions === 2, "A definitive upstream failure should start one replacement attempt");
    expect(replenished.job.slots.length === 1 && replenished.versions.length === 1, "Replenishment must not exceed requestedCount");
    expect(replenished.job.slots[0].attemptCount === 2, "Replenishment should persist the bounded attempt count");
  } finally {
    generationProvider.generate = originalReplenishmentGenerate;
  }

  const originalDeterministicGenerate = generationProvider.generate;
  let deterministicCalls = 0;
  try {
    generationProvider.generate = async (input) => {
      deterministicCalls += 1;
      await input.onTaskAccepted({
        upstreamTaskId: "task_deterministic_rejection",
        providerStatus: "submitted"
      });
      const error = new Error("The requested option isn't supported by the provider.");
      Object.assign(error, {
        provider: "apimart",
        upstreamTaskId: "task_deterministic_rejection",
        providerStatus: "failed",
        failureCategory: "validation"
      });
      throw error;
    };
    const deterministicTask = await taskService.createTask({
      title: "Deterministic APIMart rejection", workflowType: "single", imageTypes: ["main"]
    });
    const deterministicJob = await generationService.createGenerationJob(deterministicTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not resubmit unsupported options" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    generationRunner.enqueueGenerationJob(deterministicJob.job.id);
    const deterministicDetail = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(deterministicJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(deterministicCalls === 1,
      "A deterministic unsupported option must not create a replacement submission");
    expect(deterministicDetail.job.slots[0].attemptCount === 1,
      "A deterministic unsupported option persists one attempt");
  } finally {
    generationProvider.generate = originalDeterministicGenerate;
  }

  const originalContentPolicyGenerate = generationProvider.generate;
  const originalPolicyMaxAttempts = process.env.APIMART_SLOT_MAX_ATTEMPTS;
  try {
    for (const scenario of [
      { name: "second", successAt: 2, limit: "3", calls: 2 },
      { name: "third", successAt: 3, limit: "3", calls: 3 },
      { name: "exhausted", successAt: 0, limit: "3", calls: 3 },
      { name: "capped", successAt: 0, limit: "5", calls: 3 },
      { name: "mixed", successAt: 0, limit: "5", calls: 3, categories: ["content_policy", "content_policy", "upstream"] },
      { name: "disabled", successAt: 0, limit: "1", calls: 1 }
    ]) {
      process.env.APIMART_SLOT_MAX_ATTEMPTS = scenario.limit;
      let contentPolicyCalls = 0;
      generationProvider.generate = async (input) => {
        contentPolicyCalls += 1;
        const upstreamTaskId = `task_content_policy_${scenario.name}_${contentPolicyCalls}`;
        await input.onTaskAccepted({ upstreamTaskId, providerStatus: "submitted" });
        if (scenario.successAt === contentPolicyCalls) {
          return { outputs: [{ body: Buffer.from("policy-recovered-image"), fileName: "policy-recovered.png", mimeType: "image/png" }] };
        }
        const failureCategory = scenario.categories?.[contentPolicyCalls - 1] || "content_policy";
        const error = new Error(failureCategory === "content_policy"
          ? "输入图片或描述可能触发供应商内容审核，请调整后重试" : "upstream temporarily unavailable");
        Object.assign(error, {
          provider: "apimart", upstreamTaskId, providerStatus: "failed", failureCategory
        });
        throw error;
      };
      const contentPolicyTask = await taskService.createTask({
        title: `Bounded content policy ${scenario.name}`, workflowType: "single", imageTypes: ["main"]
      });
      const contentPolicyJob = await generationService.createGenerationJob(contentPolicyTask.id, {
        requestedCount: 1,
        imageType: "main",
        prompt: { userPrompt: "Preserve the user's input during bounded policy retries" },
        modelConfig: { provider: "apimart", model: "gpt-image-2.5-flare" }
      });
      generationRunner.enqueueGenerationJob(contentPolicyJob.job.id);
      const contentPolicyDetail = await waitFor(async () => {
        const detail = await generationService.getGenerationJob(contentPolicyJob.job.id);
        return ["succeeded", "failed"].includes(detail.job.status) ? detail : null;
      }, 10000);
      const contentPolicySlot = contentPolicyDetail.job.slots[0];
      expect(contentPolicyDetail.job.status === (scenario.successAt ? "succeeded" : "failed"),
        `Policy ${scenario.name} must reach the expected terminal outcome`);
      expect(contentPolicyCalls === scenario.calls && contentPolicySlot.attemptCount === scenario.calls,
        `Policy ${scenario.name} must respect the bounded submission count`);
      expect(contentPolicyDetail.versions.length === (scenario.successAt ? 1 : 0),
        "Policy recovery must create at most the single requested output");
      if (!scenario.successAt) {
        const expectedCategory = scenario.categories?.[scenario.calls - 1] || "content_policy";
        expect(contentPolicySlot.failureCategory === expectedCategory, "Retry exhaustion must retain the final failure category");
      }
      if (!scenario.successAt && !scenario.categories) {
        expect(contentPolicySlot.errorMessage === "输入图片或描述可能触发供应商内容审核，请调整后重试",
          "Policy exhaustion must retain localized actionable copy");
      }
    }
  } finally {
    generationProvider.generate = originalContentPolicyGenerate;
    if (originalPolicyMaxAttempts === undefined) delete process.env.APIMART_SLOT_MAX_ATTEMPTS;
    else process.env.APIMART_SLOT_MAX_ATTEMPTS = originalPolicyMaxAttempts;
  }

  const ambiguousStatusEnvKeys = [
    "AI_PROVIDER", "APIMART_BASE_URL", "APIMART_API_KEY", "APIMART_IMAGE_MODEL",
    "APIMART_TASK_STATUS_PATH", "APIMART_TASK_POLL_INTERVAL_MS", "APIMART_SLOT_MAX_ATTEMPTS",
    "APIMART_DOWNLOAD_IMAGES", "APIMART_PROXY_URL", "OPENAI_PROXY_URL", "FIDELITY_VERIFICATION_ENABLED"
  ];
  const originalAmbiguousStatusEnv = Object.fromEntries(
    ambiguousStatusEnvKeys.map((key) => [key, process.env[key]])
  );
  const originalAmbiguousStatusFetch = global.fetch;
  let ambiguousStatusSubmissions = 0;
  let ambiguousStatusPolls = 0;
  try {
    apimartProvider.generate = originalApimartGenerate;
    Object.assign(process.env, {
      AI_PROVIDER: "apimart",
      APIMART_BASE_URL: "https://api.example.test/v1",
      APIMART_API_KEY: "async-generation-test-key",
      APIMART_IMAGE_MODEL: "gemini-3-pro-image-preview-official",
      APIMART_TASK_STATUS_PATH: "/tasks/{task_id}",
      APIMART_TASK_POLL_INTERVAL_MS: "1",
      APIMART_SLOT_MAX_ATTEMPTS: "2",
      APIMART_DOWNLOAD_IMAGES: "false",
      APIMART_PROXY_URL: "",
      OPENAI_PROXY_URL: "",
      FIDELITY_VERIFICATION_ENABLED: "false"
    });
    const jsonResponse = (body) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => body
    });
    global.fetch = async (url) => {
      if (String(url).includes("/images/generations")) {
        ambiguousStatusSubmissions += 1;
        if (ambiguousStatusSubmissions > 1) {
          return jsonResponse({ data: [{
            b64_json: Buffer.from("replacement-image").toString("base64"), mime_type: "image/png"
          }] });
        }
        return jsonResponse({ data: [{ status: "submitted", task_id: "task_ambiguous_status" }] });
      }
      ambiguousStatusPolls += 1;
      if (ambiguousStatusPolls === 1) {
        return jsonResponse({ data: {
          id: "task_ambiguous_status",
          result: { status: "processing", message: "Queue is active" }
        } });
      }
      if (ambiguousStatusPolls === 2) {
        return jsonResponse({ data: {
          id: "task_ambiguous_status", message: "Status has not propagated"
        } });
      }
      return jsonResponse({ data: {
        id: "task_ambiguous_status",
        status: "completed",
        result: { images: [{
          b64_json: Buffer.from("accepted-task-image").toString("base64"), mime_type: "image/png"
        }] }
      } });
    };
    const ambiguousStatusTask = await taskService.createTask({
      title: "Ambiguous accepted-task status", workflowType: "single", imageTypes: ["main"]
    });
    const ambiguousStatusJob = await generationService.createGenerationJob(ambiguousStatusTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Keep polling the accepted task while status is ambiguous" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    generationRunner.enqueueGenerationJob(ambiguousStatusJob.job.id);
    const ambiguousStatusDetail = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(ambiguousStatusJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(ambiguousStatusSubmissions === 1,
      "Pending or missing status messages must not create a replacement submission");
    expect(ambiguousStatusPolls === 3,
      "The runner must keep polling the accepted task through ambiguous status messages");
    expect(ambiguousStatusDetail.job.slots[0].attemptCount === 1,
      "Ambiguous accepted-task status must stay on the original slot attempt");
  } finally {
    apimartProvider.generate = mockProvider.generate;
    global.fetch = originalAmbiguousStatusFetch;
    for (const [key, value] of Object.entries(originalAmbiguousStatusEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }

  const originalAuthenticationGenerate = generationProvider.generate;
  let authenticationCalls = 0;
  try {
    generationProvider.generate = async () => {
      authenticationCalls += 1;
      const error = new Error("invalid API key");
      Object.assign(error, { provider: "apimart", statusCode: 401, failureCategory: "authentication" });
      throw error;
    };
    const authenticationTask = await taskService.createTask({ title: "Terminal authentication", workflowType: "single", imageTypes: ["main"] });
    const authenticationJob = await generationService.createGenerationJob(authenticationTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not retry authentication" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    generationRunner.enqueueGenerationJob(authenticationJob.job.id);
    await waitFor(async () => {
      const detail = await generationService.getGenerationJob(authenticationJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(authenticationCalls === 1, "Authentication failures must not be retried or replenished");
  } finally {
    generationProvider.generate = originalAuthenticationGenerate;
  }

  const originalRecoveryWindowGenerate = generationProvider.generate;
  const previousRecoveryWindow = process.env.APIMART_TASK_RECOVERY_WINDOW_MS;
  let expiredWindowCalls = 0;
  try {
    process.env.APIMART_TASK_RECOVERY_WINDOW_MS = "1";
    generationProvider.generate = async (input) => {
      expiredWindowCalls += 1;
      await input.onTaskAccepted({ upstreamTaskId: "task_expired_window", providerStatus: "submitted" });
      await new Promise((resolve) => setTimeout(resolve, 5));
      const error = new Error("polling recovery window expired");
      Object.assign(error, { provider: "apimart", upstreamTaskId: "task_expired_window", failureCategory: "network", recoveryPending: true });
      throw error;
    };
    const expiredTask = await taskService.createTask({ title: "Expired recovery window", workflowType: "single", imageTypes: ["main"] });
    const expiredJob = await generationService.createGenerationJob(expiredTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Stop recovery after the configured window" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    generationRunner.enqueueGenerationJob(expiredJob.job.id);
    const expired = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(expiredJob.job.id);
      return detail.job.status === "failed" ? detail : null;
    });
    expect(expiredWindowCalls === 1, "Expired accepted tasks must not be resubmitted");
    expect(expired.job.slots[0].upstreamTaskId === "task_expired_window", "Expired recovery should retain the upstream task ID for audit");
  } finally {
    generationProvider.generate = originalRecoveryWindowGenerate;
    if (previousRecoveryWindow === undefined) delete process.env.APIMART_TASK_RECOVERY_WINDOW_MS;
    else process.env.APIMART_TASK_RECOVERY_WINDOW_MS = previousRecoveryWindow;
  }

  const originalGenerationTimeoutGenerate = generationProvider.generate;
  let generationTimeoutCalls = 0;
  let resumedUpstreamTaskId;
  try {
    generationProvider.generate = async (input) => {
      generationTimeoutCalls += 1;
      resumedUpstreamTaskId = input.upstreamTaskId;
      return { outputs: [{ body: Buffer.from("resumed-timeout-image"), fileName: "resumed-timeout.png", mimeType: "image/png" }] };
    };
    const generationTimeoutTask = await taskService.createTask({
      title: "Accepted APIMart generation timeout", workflowType: "single", imageTypes: ["main"]
    });
    const generationTimeoutJob = await generationService.createGenerationJob(generationTimeoutTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Resume only the accepted task after a user timeout" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    const generationTimeoutSlotId = generationTimeoutJob.job.slots[0].id;
    await generationService.markSlotSubmitting(generationTimeoutJob.job.id, generationTimeoutSlotId);
    await generationService.markSlotPolling(generationTimeoutJob.job.id, generationTimeoutSlotId, {
      upstreamTaskId: "task_generation_timeout",
      providerStatus: "submitted"
    });
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id !== generationTimeoutJob.job.id ? job : {
        ...job,
        slots: job.slots.map((slot) => slot.id !== generationTimeoutSlotId ? slot : {
          ...slot,
          startedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString()
        })
      })
    }));
    generationRunner.enqueueGenerationJob(generationTimeoutJob.job.id);
    const continuedGeneration = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(generationTimeoutJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(generationTimeoutCalls === 1, "An accepted task beyond five minutes continues with one Provider poll");
    expect(resumedUpstreamTaskId === "task_generation_timeout", "Automatic continuation polls the original accepted task ID");
    expect(continuedGeneration.versions.length === 1, "An accepted task persists its late output without manual retry");
  } finally {
    generationProvider.generate = originalGenerationTimeoutGenerate;
  }

  const originalCrossingWarningGenerate = generationProvider.generate;
  let crossingWarningCalls = 0;
  try {
    generationProvider.generate = async (input) => {
      crossingWarningCalls += 1;
      await input.onTaskAccepted({ upstreamTaskId: "task_crossed_warning", providerStatus: "submitted" });
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { outputs: [{ body: Buffer.from("late-accepted-image"), fileName: "late-accepted.png", mimeType: "image/png" }] };
    };
    const crossingTask = await taskService.createTask({
      title: "Accepted task crosses warning boundary", workflowType: "single", imageTypes: ["main"]
    });
    const crossingJob = await generationService.createGenerationJob(crossingTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Keep the accepted task alive after the warning boundary" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    const crossingSlotId = crossingJob.job.slots[0].id;
    await updateDatabase((db) => ({
      ...db,
      generationJobs: db.generationJobs.map((job) => job.id !== crossingJob.job.id ? job : {
        ...job,
        slots: job.slots.map((slot) => slot.id !== crossingSlotId ? slot : {
          ...slot,
          startedAt: new Date(Date.now() - GENERATION_TIMEOUT_MS + 100).toISOString()
        })
      })
    }));
    generationRunner.enqueueGenerationJob(crossingJob.job.id);
    const crossedWarning = await waitFor(async () => {
      const detail = await generationService.getGenerationJob(crossingJob.job.id);
      return detail.job.status === "succeeded" ? detail : null;
    });
    expect(crossingWarningCalls === 1, "crossing five minutes after acceptance must not submit a second task");
    expect(crossedWarning.job.slots[0].upstreamTaskId === "task_crossed_warning", "in-flight continuation keeps the accepted task ID");
  } finally {
    generationProvider.generate = originalCrossingWarningGenerate;
  }

  const previousFidelityEnabled = process.env.FIDELITY_VERIFICATION_ENABLED;
  let pausedPromptTaskId;
  let pausedPromptJobId;
  let pausedPromptVersionId;
  for (const [configuredValue, label] of [[undefined, "missing"], ["false", "false"]]) {
    if (configuredValue === undefined) delete process.env.FIDELITY_VERIFICATION_ENABLED;
    else process.env.FIDELITY_VERIFICATION_ENABLED = configuredValue;
    const pausedTask = await taskService.createTask({
      title: `Paused prompt fidelity (${label})`, workflowType: "single", imageTypes: ["hero"]
    });
    const pausedJob = await generationService.createGenerationJob(pausedTask.id, {
      requestedCount: 1,
      imageType: "hero",
      prompt: { userPrompt: "Save without automatic fidelity verification" },
      modelConfig: { provider: "apimart" },
      promptOptimizationItemId: `prompt_item_paused_${label}`
    });
    const pausedSlotId = pausedJob.job.slots[0].id;
    await generationService.markSlotRunning(pausedJob.job.id, pausedSlotId);
    await generationService.markSlotSaving(pausedJob.job.id, pausedSlotId);
    const reportsBefore = (await readDatabase()).verificationReports.length;
    const paused = await generationService.completeSlot(pausedJob.job.id, pausedSlotId, {
      body: Buffer.from(`paused-${label}`), fileName: `paused-${label}.png`, mimeType: "image/png"
    });
    const reportsAfter = (await readDatabase()).verificationReports.length;
    expect(paused.job.status === "succeeded", `Paused prompt fidelity (${label}) must finish the job immediately`);
    expect(paused.job.slots[0].status === "succeeded", `Paused prompt fidelity (${label}) must finish the slot immediately`);
    expect(paused.version.verificationStatus === "not_required", `Paused prompt fidelity (${label}) must mark the version not required`);
    expect(reportsAfter === reportsBefore, `Paused prompt fidelity (${label}) must not create a report`);
    if (label === "false") {
      pausedPromptTaskId = pausedTask.id;
      pausedPromptJobId = paused.job.id;
      pausedPromptVersionId = paused.version.id;
    }
  }
  process.env.FIDELITY_VERIFICATION_ENABLED = "false";
  expect((await generationService.getGenerationJob(pausedPromptJobId)).fidelityVerificationEnabled === false, "Generation detail must expose paused fidelity state");
  expect((await taskService.getTaskDetail(pausedPromptTaskId)).fidelityVerificationEnabled === false, "Task detail must expose paused fidelity state");
  expect((await versionService.selectVersion(pausedPromptVersionId)).version.isSelected === true, "Paused fidelity must allow selecting a not-required version");
  process.env.FIDELITY_VERIFICATION_ENABLED = "true";
  expect((await generationService.getGenerationJob(pausedPromptJobId)).fidelityVerificationEnabled === true, "Generation detail must expose re-enabled fidelity state");
  expect((await taskService.getTaskDetail(pausedPromptTaskId)).fidelityVerificationEnabled === true, "Task detail must expose re-enabled fidelity state");
  let enabledNotRequiredError;
  try {
    await versionService.selectVersion(pausedPromptVersionId);
  } catch (error) {
    enabledNotRequiredError = error;
  }
  expect(enabledNotRequiredError?.code === "FIDELITY_NOT_PASSED", "Enabled fidelity must reject a historical not-required version");
  if (previousFidelityEnabled === undefined) delete process.env.FIDELITY_VERIFICATION_ENABLED;
  else process.env.FIDELITY_VERIFICATION_ENABLED = previousFidelityEnabled;

  const originalFutureRetryGenerate = generationProvider.generate;
  let futureRetryCalls = 0;
  try {
    generationProvider.generate = async (input) => {
      if (input.task.id === futureRetryTask.id) futureRetryCalls += 1;
      return { outputs: [{ body: Buffer.from("too-early"), fileName: "too-early.png", mimeType: "image/png" }] };
    };
    const futureRetryTask = await taskService.createTask({
      title: "Future retry remains delayed",
      workflowType: "single",
      imageTypes: ["main"]
    });
    const futureRetryJob = await generationService.createGenerationJob(futureRetryTask.id, {
      requestedCount: 1,
      imageType: "main",
      prompt: { userPrompt: "Do not bypass a persisted retry delay" },
      modelConfig: { provider: "apimart", model: "gemini-3-pro-image-preview-official" }
    });
    const futureRetryAt = new Date(Date.now() + 60_000).toISOString();
    await generationService.queueSlotAttempt(
      futureRetryJob.job.id,
      futureRetryJob.job.slots[0].id,
      Object.assign(new Error("rate limited"), { provider: "apimart", failureCategory: "rate_limit" }),
      futureRetryAt
    );
    await generationRunner.recoverInterruptedJobs();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const delayed = await generationService.getGenerationJob(futureRetryJob.job.id);
    expect(futureRetryCalls === 0, "Restart recovery must not bypass a persisted future retry time");
    expect(delayed.job.slots[0].status === "queued" && delayed.job.slots[0].nextRetryAt === futureRetryAt,
      "A future retry remains queued with its persisted schedule");
  } finally {
    generationProvider.generate = originalFutureRetryGenerate;
  }

  const interruptedTask = await taskService.createTask({
    title: "Interrupted single",
    workflowType: "single",
    imageTypes: ["main"]
  });
  const interrupted = await generationService.createGenerationJob(interruptedTask.id, {
    requestedCount: 1,
    imageType: "main",
    prompt: { userPrompt: "Exercise startup recovery" },
    modelConfig: { provider: "apimart" }
  });
  await generationService.markSlotRunning(interrupted.job.id, interrupted.job.slots[0].id);
  const recoveredIds = await generationRunner.recoverInterruptedJobs();
  const recovered = await generationService.getGenerationJob(interrupted.job.id);
  expect(recoveredIds.includes(interrupted.job.id), "Recovery should report interrupted jobs");
  expect(recovered.job.status === "failed", "An interrupted one-slot job should become retryable failed state");
  expect(recovered.job.slots[0].errorCode === "RUNNER_INTERRUPTED", "Recovered slot should explain the interruption");

  const interruptedSuiteTask = await taskService.createTask({
    title: "Interrupted suite",
    workflowType: "suite",
    imageTypes: ["main"]
  });
  const interruptedSuite = await generationService.createGenerationJob(interruptedSuiteTask.id, {
    requestedCount: 3,
    imageType: "main",
    prompt: { userPrompt: "Exercise queued-slot startup recovery" },
    modelConfig: { provider: "apimart" }
  });
  await generationService.markSlotRunning(interruptedSuite.job.id, interruptedSuite.job.slots[0].id);
  await generationRunner.recoverInterruptedJobs();
  const recoveredSuite = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(interruptedSuite.job.id);
    return detail.job.status === "partial_failed" ? detail : null;
  });
  expect(recoveredSuite.job.slots.filter((slot) => slot.status === "succeeded").length === 2, "Recovery should resume queued sibling slots");
  expect(recoveredSuite.job.slots.filter((slot) => slot.status === "failed").length === 1, "Recovery should fail only the interrupted slot");

  const verifyingTask = await taskService.createTask({ title: "Interrupted fidelity verification", workflowType: "single", imageTypes: ["hero"] });
  const verifyingJob = await generationService.createGenerationJob(verifyingTask.id, {
    requestedCount: 1,
    imageType: "hero",
    prompt: { userPrompt: "Resume fidelity verification" },
    modelConfig: { provider: "apimart" },
    promptOptimizationItemId: "prompt_item_recovery"
  });
  const verifyingSlotId = verifyingJob.job.slots[0].id;
  await generationService.markSlotRunning(verifyingJob.job.id, verifyingSlotId);
  await generationService.markSlotSaving(verifyingJob.job.id, verifyingSlotId);
  await updateDatabase((db) => ({
    ...db,
    assets: [
      { id: "asset_recovery_standard", taskId: verifyingTask.id, url: "/mock/standard.png" },
      { id: "asset_recovery_generated", taskId: verifyingTask.id, url: "/mock/generated.png", metadata: {} },
      ...db.assets
    ],
    promptOptimizationItems: [{
      id: "prompt_item_recovery", taskId: verifyingTask.id,
      standardAssetIds: ["asset_recovery_standard"], lockedFacts: ["FRAME"], englishAdCopy: "Beauty That Speaks"
    }, ...db.promptOptimizationItems],
    generatedVersions: [{
      id: "version_recovery", taskId: verifyingTask.id, jobId: verifyingJob.job.id,
      assetId: "asset_recovery_generated", promptOptimizationItemId: "prompt_item_recovery", verificationStatus: "pending"
    }, ...db.generatedVersions],
    generationJobs: db.generationJobs.map((job) => job.id === verifyingJob.job.id ? {
      ...job,
      slots: job.slots.map((slot) => slot.id === verifyingSlotId ? {
        ...slot, status: "verifying", assetId: "asset_recovery_generated", versionId: "version_recovery"
      } : slot)
    } : job)
  }));
  process.env.FIDELITY_VERIFICATION_ENABLED = "true";
  await generationRunner.recoverInterruptedJobs();
  const resumedVerification = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(verifyingJob.job.id);
    return detail.job.status === "manual_review_required" ? detail : null;
  });
  expect(resumedVerification.versions[0].verificationStatus === "manual_review_required", "Restart recovery should finish pending fidelity verification");
  expect(resumedVerification.job.slots[0].status === "manual_review_required", "Unclear fidelity evidence must not count as a successful slot");
  expect(resumedVerification.job.progress === 100, "Recovered verification should finish the generation job");

  process.env.FIDELITY_VERIFICATION_ENABLED = "false";
  const pausedRecoveryTask = await taskService.createTask({ title: "Paused fidelity recovery", workflowType: "single", imageTypes: ["hero"] });
  const pausedRecoveryJob = await generationService.createGenerationJob(pausedRecoveryTask.id, {
    requestedCount: 1,
    imageType: "hero",
    prompt: { userPrompt: "Finish stored output without fidelity verification" },
    modelConfig: { provider: "apimart" },
    promptOptimizationItemId: "prompt_item_paused_recovery"
  });
  const pausedRecoverySlotId = pausedRecoveryJob.job.slots[0].id;
  await generationService.markSlotRunning(pausedRecoveryJob.job.id, pausedRecoverySlotId);
  await generationService.markSlotSaving(pausedRecoveryJob.job.id, pausedRecoverySlotId);
  await updateDatabase((db) => ({
    ...db,
    assets: [
      { id: "asset_paused_recovery", taskId: pausedRecoveryTask.id, url: "/mock/paused-recovery.png", metadata: {} },
      ...db.assets
    ],
    generatedVersions: [{
      id: "version_paused_recovery", taskId: pausedRecoveryTask.id, jobId: pausedRecoveryJob.job.id,
      assetId: "asset_paused_recovery", promptOptimizationItemId: "prompt_item_paused_recovery", verificationStatus: "pending"
    }, ...db.generatedVersions],
    generationJobs: db.generationJobs.map((job) => job.id === pausedRecoveryJob.job.id ? {
      ...job,
      slots: job.slots.map((slot) => slot.id === pausedRecoverySlotId ? {
        ...slot,
        status: "verifying",
        assetId: "asset_paused_recovery",
        versionId: "version_paused_recovery",
        upstreamTaskId: "upstream_paused_recovery"
      } : slot)
    } : job)
  }));
  const reportsBeforePausedRecovery = (await readDatabase()).verificationReports.length;
  await generationRunner.recoverInterruptedJobs();
  const resumedWithoutVerification = await waitFor(async () => {
    const detail = await generationService.getGenerationJob(pausedRecoveryJob.job.id);
    return detail.job.status === "succeeded" ? detail : null;
  });
  const reportsAfterPausedRecovery = (await readDatabase()).verificationReports.length;
  expect(resumedWithoutVerification.versions[0].verificationStatus === "not_required", "Paused recovery must mark verification not required");
  expect(resumedWithoutVerification.job.slots[0].status === "succeeded", "Paused recovery must finish the slot");
  expect(resumedWithoutVerification.job.slots[0].assetId === "asset_paused_recovery", "Paused recovery must retain the asset ID");
  expect(resumedWithoutVerification.job.slots[0].versionId === "version_paused_recovery", "Paused recovery must retain the version ID");
  expect(resumedWithoutVerification.job.slots[0].upstreamTaskId === "upstream_paused_recovery", "Paused recovery must retain the upstream task ID");
  expect(reportsAfterPausedRecovery === reportsBeforePausedRecovery, "Paused recovery must not create a report");
  if (previousFidelityEnabled === undefined) delete process.env.FIDELITY_VERIFICATION_ENABLED;
  else process.env.FIDELITY_VERIFICATION_ENABLED = previousFidelityEnabled;

  console.log(JSON.stringify({ ok: true, cases: 100 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
