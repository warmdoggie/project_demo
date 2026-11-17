const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const crypto = require("crypto");
const { isDeepStrictEqual } = require("util");
const { appendAuditLog } = require("./auditService");
const { appendErrorEvent } = require("./errorEventService");
const { publishErrorEvent } = require("./errorEventStream");
const { createFailureDiagnostic } = require("./generationFailureDiagnostics");
const { createSlots, patchSlot, summarizeSlots } = require("./generationState");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { isFidelityVerificationEnabled } = require("../config/fidelityVerificationPolicy");
const { fidelityReportSha256, verifyGeneratedVersion } = require("./productFidelityService");
const { verifyPrecisionVersion } = require("./precisionFidelityService");
const { createObjectStorage } = require("../storage/objectStorage");
const { extensionForMimeType, generationVersionKey } = require("../storage/objectKeys");
const { storedAssetUrl } = require("../storage/storedObjectUrls");
const { isImageAssetAvailable } = require("./referenceAssetAvailability");
const { downloadGeneratedImage } = require("../providers/openaiCompatibleProvider");
const { assertPipelineCreationEnabled } = require("./promptPipelineRegistry");
const { DEFAULT_IMAGE_MODEL_ID, assertSelectableImageModel } = require("../config/imageModelCatalog");
const { getApimartPrecisionContract } = require("../providers/apimartPrecisionContract");
const {
  NANO_BANANA_MODELS,
  nanoNegativeInstructionTexts,
  requestPrompt,
  requireNanoResolution,
  requireNanoSize
} = require("../providers/nanoBananaRequestCompiler");
const {
  assertCanonicalIdentityPromptItem,
  compileCanonicalIdentityRepairExecutionPackage
} = require("./canonicalIdentityExecutionPackage");
const { forbiddenPhraseValues } = require("./identityCreativeForbidPolicy");
const { identityAnchorCatalog, planFidelityRepair } = require("./fidelityRepairPlanner");
const {
  normalizeActor,
  ownershipInconsistent,
  requireOwnerRead,
  requireOwnerWrite
} = require("./workspaceAccessService");

const { SLOT_CATALOG } = require("./temuSlotCatalog");

const IMAGE_TYPES = new Set(["main", "selling_point", "scene", "model", "detail", "sku", ...SLOT_CATALOG.map((slot) => slot.id)]);
const PROVIDER_DIAGNOSTIC_KEYS = Object.freeze([
  "provider", "model", "modelFamily", "editMode", "upstreamTaskId", "providerLatencyMs", "storageType"
]);
const objectStorage = createObjectStorage();

function pickProviderDiagnostics(metadata = {}, storageType) {
  const source = { ...metadata, storageType: metadata.storageType || storageType };
  return Object.fromEntries(PROVIDER_DIAGNOSTIC_KEYS
    .filter((key) => source[key] !== undefined && source[key] !== "")
    .map((key) => [key, source[key]]));
}

function normalizeString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function normalizeStringArray(value) {
  return Array.isArray(value) ? value.map(normalizeString).filter(Boolean) : [];
}

function normalizeEditRegion(value) {
  if (!value || typeof value !== "object") return undefined;
  const region = {
    x: Number(value.x), y: Number(value.y), width: Number(value.width), height: Number(value.height)
  };
  if (Object.values(region).some((number) => !Number.isFinite(number) || number < 0 || number > 1)
    || region.width === 0 || region.height === 0
    || region.x + region.width > 1 || region.y + region.height > 1) {
    throw createHttpError(400, "VALIDATION_ERROR", "editRegion must stay within the normalized image bounds");
  }
  return region;
}

function normalizeAssetRoles(value = {}) {
  return {
    sourceImageId: normalizeString(value.sourceImageId),
    replacementReferenceIds: normalizeStringArray(value.replacementReferenceIds),
    referenceIds: normalizeStringArray(value.referenceIds)
  };
}

function normalizeNegativeInstructions(value) {
  return Array.isArray(value) ? value.map((item) => ({
    code: normalizeString(item?.code),
    text: normalizeString(item?.text || item)
  })).filter((item) => item.text) : [];
}

function normalizeAssetManifest(value) {
  return Array.isArray(value) ? value.map((item, index) => ({
    assetId: normalizeString(item?.assetId),
    role: normalizeString(item?.role),
    order: Number.isInteger(item?.order) ? item.order : index
  })).filter((item) => item.assetId).sort((left, right) => left.order - right.order) : [];
}

function identityProvenanceMismatch(reason) {
  throw createHttpError(409, "IDENTITY_PROVENANCE_MISMATCH",
    "Identity generation must match the confirmed server-owned Prompt Item", { reason });
}

function identityProviderRequestContract(jobLike) {
  const contract = jobLike?.providerRequestContract;
  if (!contract || typeof contract !== "object" || Array.isArray(contract)) {
    identityProvenanceMismatch("server-owned Provider request contract is missing");
  }
  const normalized = {
    providerContractVersion: normalizeString(contract.providerContractVersion),
    provider: normalizeString(contract.provider),
    model: normalizeString(contract.model),
    size: normalizeString(contract.size),
    resolution: normalizeString(contract.resolution),
    requestedCount: Number(contract.requestedCount),
    operationMode: normalizeString(contract.operationMode)
  };
  if (Object.keys(contract).length !== Object.keys(normalized).length
    || normalized.providerContractVersion !== "nano-banana-generation-v1"
    || normalized.provider !== "apimart"
    || !NANO_BANANA_MODELS.has(normalized.model.toLowerCase())
    || requireNanoSize(normalized.size) !== normalized.size
    || requireNanoResolution(normalized.resolution) !== normalized.resolution
    || normalized.requestedCount !== 1
    || normalized.operationMode !== "guided_edit") {
    identityProvenanceMismatch("server-owned Provider request contract is invalid");
  }
  return normalized;
}

function createIdentityProviderRequestContract(jobLike) {
  const model = normalizeString(jobLike?.modelConfig?.model);
  if (!NANO_BANANA_MODELS.has(model.toLowerCase())) {
    identityProvenanceMismatch("identity model is not an approved Nano Banana model");
  }
  return {
    providerContractVersion: "nano-banana-generation-v1",
    provider: "apimart",
    model,
    size: requireNanoSize(jobLike?.modelConfig?.size),
    resolution: requireNanoResolution(jobLike?.modelConfig?.resolution),
    requestedCount: 1,
    operationMode: "guided_edit"
  };
}

function strictIdentityManifest(value, label) {
  if (!Array.isArray(value)) identityProvenanceMismatch(`${label} is missing`);
  return value.map((entry) => {
    const normalized = {
      assetId: normalizeString(entry?.assetId),
      role: normalizeString(entry?.role),
      order: entry?.order
    };
    if (!normalized.assetId || !normalized.role || !Number.isInteger(normalized.order) || normalized.order < 0) {
      identityProvenanceMismatch(`${label} is invalid`);
    }
    return normalized;
  });
}

function sameIdentityValue(left, right) {
  return isDeepStrictEqual(left, right);
}

function identityRepairIdempotencyKey(versionId, planId) {
  return `identity-fidelity-repair:${versionId}:${planId}`;
}

function identityRepairPermissions(productIdentityIr, repairPlan) {
  const failed = new Set(repairPlan.failedAnchors);
  return {
    allowedChanges: repairPlan.failedAnchors.map((anchorId) => `product_identity_anchor:${anchorId}`),
    lockedElements: [
      "scene", "layout", "copy", "suite_diversity",
      ...identityAnchorCatalog(productIdentityIr).map((entry) => entry.anchorId).filter((anchorId) => !failed.has(anchorId))
    ]
  };
}

function canonicalIdentityJobVersionBundle(plan) {
  const bundle = {
    pipelineVersion: "identity_creative_v1",
    compilerVersion: normalizeString(plan?.versionBundle?.compilerVersion),
    identitySchemaVersion: normalizeString(plan?.versionBundle?.identitySchemaVersion),
    providerContractVersion: "nano-banana-generation-v1"
  };
  if (!bundle.compilerVersion || !bundle.identitySchemaVersion) {
    identityProvenanceMismatch("confirmed identity Plan version bundle is incomplete");
  }
  return bundle;
}

function canonicalIdentityRepairVersionBundle(plan) {
  return {
    pipelineVersion: "identity_creative_v1",
    ...clone(plan.versionBundle),
    providerContractVersion: "nano-banana-generation-v1"
  };
}

function fidelityRepairBindingForSource(db, versionId) {
  const matches = (db.fidelityRepairContexts || []).filter((candidate) => (
    candidate.repairJobKind === "identity_fidelity_repair" && candidate.sourceVersionId === versionId
  ));
  if (matches.length > 1 || (matches[0] && !db.generationJobs.some((job) => job.id === matches[0].jobId))) {
    throw createHttpError(409, "FIDELITY_REPAIR_CONTEXT_INVALID",
      "Identity fidelity repair context is duplicated or its bound Job is missing");
  }
  return matches[0];
}

function fidelityRepairBindingForJob(db, jobId) {
  const matches = (db.fidelityRepairContexts || []).filter((candidate) => candidate.jobId === jobId);
  if (matches.length > 1) identityProvenanceMismatch("Generation Job has duplicate server-owned repair contexts");
  return matches[0];
}

function canonicalIdentityRepairContext(db, versionId, repairBinding, options = {}) {
  const version = db.generatedVersions.find((candidate) => candidate.id === versionId);
  const originalJob = db.generationJobs.find((candidate) => candidate.id === version?.jobId);
  const item = db.promptOptimizationItems.find((candidate) => candidate.id === version?.promptOptimizationItemId);
  const plan = db.promptOptimizationPlans.find((candidate) => candidate.id === item?.planId);
  const pinnedReport = repairBinding?.pinnedReportSnapshot;
  const report = repairBinding
    ? pinnedReport
    : db.verificationReports.find((candidate) => candidate.id === version?.verificationReportId);
  const livePinnedReport = repairBinding
    ? db.verificationReports.find((candidate) => candidate.id === repairBinding.pinnedReportId)
    : report;
  const canonicalVersionBundle = plan ? canonicalIdentityRepairVersionBundle(plan) : null;
  if (!version || !report || !originalJob || !item || !plan
    || originalJob.pipelineVersion !== "identity_creative_v1"
    || item.pipelineVersion !== "identity_creative_v1"
    || plan.pipelineVersion !== "identity_creative_v1"
    || version.taskId !== originalJob.taskId || item.taskId !== version.taskId || plan.taskId !== version.taskId
    || report.promptOptimizationItemId !== item.id
    || report.status !== "failed" || report.failureCategory !== "identity_fidelity") {
    throw createHttpError(409, "FIDELITY_REPAIR_CONTEXT_INVALID",
      "Identity fidelity repair requires a current failed server-owned report and generation context");
  }
  if (repairBinding) {
    const expectedJobVersionBundle = canonicalIdentityRepairVersionBundle(plan);
    const requireLivePinnedReport = options.requireLivePinnedReport !== false;
    if (repairBinding.repairJobKind !== "identity_fidelity_repair"
      || repairBinding.sourceVersionId !== version.id
      || repairBinding.promptOptimizationItemId !== item.id
      || repairBinding.planId !== plan.id
      || repairBinding.pinnedReportId !== report.id
      || !normalizeString(repairBinding.pinnedReportSha256)
      || fidelityReportSha256(report) !== repairBinding.pinnedReportSha256
      || (requireLivePinnedReport && (!livePinnedReport
        || fidelityReportSha256(livePinnedReport) !== repairBinding.pinnedReportSha256))
      || !sameIdentityValue(repairBinding.canonicalVersionBundle, expectedJobVersionBundle)
      || !sameIdentityValue(repairBinding.canonicalProviderRequestContract, originalJob.providerRequestContract)) {
      throw createHttpError(409, "FIDELITY_REPAIR_CONTEXT_INVALID",
        "Pinned identity fidelity repair context no longer matches canonical server state");
    }
  } else if (!normalizeString(version.verificationReportSha256)
    || fidelityReportSha256(report) !== version.verificationReportSha256) {
    throw createHttpError(409, "FIDELITY_REPAIR_CONTEXT_INVALID",
      "Identity fidelity report no longer matches its server-owned verification snapshot");
  }
  const trusted = assertIdentityGenerationProvenance(originalJob, db);
  const repairPlan = planFidelityRepair({
    report,
    productIdentityIr: trusted.finalRequestContext.productIdentityIr,
    generatedAsset: db.assets.find((asset) => asset.id === version.assetId),
    resolvedCreative: trusted.finalRequestContext.resolvedCreative,
    providerCapabilities: { guidedEdit: originalJob.operationMode === "guided_edit" }
  });
  if (repairPlan.repairMode !== "guided_edit"
    || !sameIdentityValue(report.repairPlan, repairPlan)) {
    throw createHttpError(409, "FIDELITY_REPAIR_CONTEXT_INVALID",
      "Persisted fidelity repair plan no longer matches canonical server state");
  }
  const repairExecution = compileCanonicalIdentityRepairExecutionPackage(db, plan, item, repairPlan);
  const repairPermissions = identityRepairPermissions(plan.productIdentityIr, repairPlan);
  return {
    version, report, originalJob, item, plan, trusted, repairPlan, repairExecution, repairPermissions,
    canonicalVersionBundle
  };
}

function strictIdentityNegativeInstructionTexts(value) {
  if (!Array.isArray(value) || value.some((entry) => (
    typeof entry !== "string" || !entry.trim() || entry !== entry.trim()
  ))) {
    identityProvenanceMismatch("Generation Job negativeInstructions must be an exact string array");
  }
  return [...value];
}

function assertIdentityGenerationProvenance(jobLike, db) {
  const repairBinding = fidelityRepairBindingForJob(db, jobLike?.id);
  const hasRepairMarkers = Boolean(jobLike?.repairOfVersionId
    || jobLike?.fidelityRepairReportId || jobLike?.fidelityRepairPlan);
  if (!repairBinding && hasRepairMarkers) {
    identityProvenanceMismatch("Fidelity repair Job is missing its server-owned repair context");
  }
  if (!repairBinding && jobLike?.pipelineVersion !== "identity_creative_v1") return null;
  if (repairBinding && (repairBinding.repairJobKind !== "identity_fidelity_repair"
    || repairBinding.canonicalPipelineVersion !== "identity_creative_v1"
    || jobLike?.pipelineVersion !== repairBinding.canonicalPipelineVersion)) {
    identityProvenanceMismatch("Fidelity repair Job pipeline does not match its server-owned repair context");
  }
  const itemId = normalizeString(jobLike.promptOptimizationItemId);
  const item = itemId && db.promptOptimizationItems?.find((candidate) => candidate.id === itemId);
  if (!item || item.taskId !== jobLike.taskId || item.pipelineVersion !== "identity_creative_v1") {
    identityProvenanceMismatch("Prompt Item is missing or belongs to another pipeline/task");
  }
  const plan = db.promptOptimizationPlans?.find((candidate) => candidate.id === item.planId);
  if (!plan || plan.taskId !== jobLike.taskId || plan.status !== "confirmed"
    || plan.pipelineVersion !== "identity_creative_v1" || !plan.productIdentityIr) {
    identityProvenanceMismatch("confirmed identity Plan is missing");
  }
  const rebuilt = assertCanonicalIdentityPromptItem(db, plan, item);
  const canonicalJobVersionBundle = canonicalIdentityJobVersionBundle(plan);
  const actualJobVersionBundle = Object.fromEntries(Object.keys(canonicalJobVersionBundle)
    .map((field) => [field, normalizeString(jobLike[field])]));
  if (!sameIdentityValue(actualJobVersionBundle, canonicalJobVersionBundle)) {
    identityProvenanceMismatch("Generation Job version bundle does not match its confirmed Plan and Provider registry");
  }
  let canonicalExecution = rebuilt.canonical;
  let fidelityRepairPlan;
  const { creativeItem, hardRequirements } = rebuilt;
  if (repairBinding || hasRepairMarkers) {
    const acceptedUpstreamTask = jobLike.slots?.some((slot) => normalizeString(slot?.upstreamTaskId)
      && db.auditLogs?.some((entry) => entry.action === "generation.provider_request_compiled"
        && entry.entityId === jobLike.id
        && entry.metadata?.slotId === slot.id
        && entry.metadata?.attempt === Number(slot.attemptCount)
        && entry.metadata?.snapshot));
    const repairContext = canonicalIdentityRepairContext(
      db,
      repairBinding.sourceVersionId,
      repairBinding,
      { requireLivePinnedReport: !acceptedUpstreamTask }
    );
    const expectedKey = identityRepairIdempotencyKey(repairContext.version.id, repairContext.plan.id);
    if (jobLike.parentVersionId !== repairContext.version.id
      || jobLike.fidelityRepairReportId !== repairContext.report.id
      || jobLike.idempotencyKey !== expectedKey
      || item.id !== repairContext.item.id
      || !sameIdentityValue(jobLike.fidelityRepairPlan, repairContext.repairPlan)
      || !sameIdentityValue(normalizeStringArray(jobLike.allowedChanges), repairContext.repairPermissions.allowedChanges)
      || !sameIdentityValue(normalizeStringArray(jobLike.lockedElements), repairContext.repairPermissions.lockedElements)) {
      identityProvenanceMismatch("Fidelity repair Job does not match its current failed anchor report");
    }
    canonicalExecution = repairContext.repairExecution;
    fidelityRepairPlan = repairContext.repairPlan;
  }
  const providerRequestContract = identityProviderRequestContract(jobLike);
  const actualProviderRequestContract = {
    providerContractVersion: normalizeString(jobLike.providerContractVersion),
    provider: normalizeString(jobLike.modelConfig?.provider),
    model: normalizeString(jobLike.modelConfig?.model),
    size: normalizeString(jobLike.modelConfig?.size),
    resolution: normalizeString(jobLike.modelConfig?.resolution),
    requestedCount: Number(jobLike.requestedCount),
    operationMode: normalizeString(jobLike.operationMode)
  };
  if (!sameIdentityValue(actualProviderRequestContract, providerRequestContract)) {
    identityProvenanceMismatch("Generation Job model configuration does not match its server-owned Provider request contract");
  }

  const identityManifest = strictIdentityManifest(plan.productIdentityIr.referenceAssets, "ProductIdentityIR referenceAssets");
  const styleAssetIds = normalizeStringArray(plan.styleReferenceAssetIds);
  const expectedManifest = [
    ...identityManifest,
    ...styleAssetIds.map((assetId, index) => ({
      assetId,
      role: "style_reference",
      order: identityManifest.length + index
    }))
  ];
  const canonical = expectedManifest.filter((entry) => entry.role === "canonical_product_identity");
  if (canonical.length !== 1
    || identityManifest.some((entry) => !["canonical_product_identity", "product_identity_detail"].includes(entry.role))
    || new Set(expectedManifest.map((entry) => entry.assetId)).size !== expectedManifest.length) {
    identityProvenanceMismatch("server-owned reference linkage is invalid");
  }

  const itemManifest = strictIdentityManifest(canonicalExecution.assetManifest, "canonical Prompt Item assetManifest");
  if (!sameIdentityValue(itemManifest, expectedManifest)
    || !sameIdentityValue(normalizeStringArray(item.standardAssetIds), identityManifest.map((entry) => entry.assetId))
    || !sameIdentityValue(normalizeStringArray(item.styleReferenceAssetIds), styleAssetIds)) {
    identityProvenanceMismatch("Prompt Item assets do not match its Plan");
  }
  if (expectedManifest.some((entry) => !db.assets?.some((asset) => asset.id === entry.assetId && asset.taskId === jobLike.taskId))) {
    identityProvenanceMismatch("a server-owned reference asset is unavailable");
  }

  const jobManifest = strictIdentityManifest(jobLike.prompt?.assetManifest, "Generation Job assetManifest");
  const expectedInputAssetIds = expectedManifest.map((entry) => entry.assetId);
  const expectedAssetRoles = {
    sourceImageId: canonical[0].assetId,
    replacementReferenceIds: [],
    referenceIds: expectedManifest.filter((entry) => entry.role !== "canonical_product_identity").map((entry) => entry.assetId)
  };
  if (!sameIdentityValue(jobManifest, itemManifest)
    || !sameIdentityValue(normalizeStringArray(jobLike.inputAssetIds), expectedInputAssetIds)
    || !sameIdentityValue(normalizeAssetRoles(jobLike.assetRoles), expectedAssetRoles)
    || jobLike.operationMode !== "guided_edit") {
    identityProvenanceMismatch("Generation Job reference roles do not match its Prompt Item");
  }
  const renderedPromptText = normalizeString(canonicalExecution.renderedPromptText);
  const negativeInstructionTexts = nanoNegativeInstructionTexts(canonicalExecution.negativeInstructions);
  const jobNegativeInstructionTexts = strictIdentityNegativeInstructionTexts(jobLike.prompt?.negativeInstructions);
  if (!normalizeString(canonicalExecution.inputFingerprint)
    || normalizeString(jobLike.prompt?.inputFingerprint) !== normalizeString(canonicalExecution.inputFingerprint)
    || !renderedPromptText
    || normalizeString(jobLike.prompt?.userPrompt) !== renderedPromptText
    || normalizeString(jobLike.prompt?.renderedPromptText) !== renderedPromptText
    || !sameIdentityValue(jobNegativeInstructionTexts, negativeInstructionTexts)) {
    identityProvenanceMismatch("Generation Job prompt provenance does not match its Prompt Item");
  }
  const expectedProviderPrompt = requestPrompt({
    pipelineVersion: "identity_creative_v1",
    prompt: { renderedPromptText, negativeInstructions: negativeInstructionTexts }
  });
  const itemResolvedCreative = canonicalExecution.resolvedCreative;
  const itemCopy = creativeItem.copy;

  return {
    inputAssetIds: [...expectedInputAssetIds],
    prompt: {
      ...jobLike.prompt,
      userPrompt: renderedPromptText,
      renderedPromptText,
      negativeInstructions: [...negativeInstructionTexts],
      assetManifest: expectedManifest.map((entry) => ({ ...entry })),
      inputFingerprint: normalizeString(canonicalExecution.inputFingerprint)
    },
    assetRoles: {
      sourceImageId: expectedAssetRoles.sourceImageId,
      replacementReferenceIds: [],
      referenceIds: [...expectedAssetRoles.referenceIds]
    },
    finalRequestContext: {
      productIdentityIr: clone(plan.productIdentityIr),
      ...(fidelityRepairPlan ? { fidelityRepairPlan: clone(fidelityRepairPlan) } : {}),
      resolvedCreative: {
        ...clone(itemResolvedCreative),
        forbidden: clone(forbiddenPhraseValues(Array.isArray(hardRequirements.forbidden) ? hardRequirements.forbidden : [])),
        copy: clone(itemCopy)
      },
      assetManifest: expectedManifest.map((entry) => ({ ...entry })),
      suiteContext: {
        expectedPromptSha256: crypto.createHash("sha256").update(expectedProviderPrompt).digest("hex"),
        expectedNegativeInstructions: [...negativeInstructionTexts],
        expectedProviderRequestContract: clone(providerRequestContract),
        identityCoverage: clone(canonicalExecution.identityCoverage),
        currentSlotInstanceId: normalizeString(item.slotInstanceId),
        diversityAssignment: clone(creativeItem.diversityAssignment),
        assignments: clone(plan.diversityAssignments),
        constraintDecisions: clone(canonicalExecution.constraintDecisions)
      }
    }
  };
}

function normalizeInput(task, input = {}) {
  const imageType = normalizeString(input.imageType) || task.imageTypes?.[0] || "main";
  if (!IMAGE_TYPES.has(imageType)) throw createHttpError(400, "VALIDATION_ERROR", "imageType is not supported");
  const requestedCount = input.requestedCount === undefined
    ? (task.workflowType === "suite" ? 6 : 1)
    : input.requestedCount;
  if (!Number.isInteger(requestedCount) || requestedCount < 1 || requestedCount > 6) {
    throw createHttpError(400, "VALIDATION_ERROR", "requestedCount must be an integer from 1 to 6");
  }
  const slotInputAssetIds = Array.isArray(input.slotInputAssetIds)
    ? input.slotInputAssetIds.map((assetIds) => normalizeStringArray(assetIds))
    : undefined;
  if (slotInputAssetIds && (slotInputAssetIds.length !== requestedCount || slotInputAssetIds.some((assetIds) => !assetIds.length))) {
    throw createHttpError(400, "VALIDATION_ERROR", "slotInputAssetIds must contain one or more asset IDs for every requested output");
  }
  const prompt = input.prompt && typeof input.prompt === "object" ? input.prompt : {};
  if (!normalizeString(prompt.userPrompt)) throw createHttpError(400, "VALIDATION_ERROR", "prompt.userPrompt is required");
  const operationMode = normalizeString(input.operationMode) || "generate";
  // Direct generation jobs predate the prompt-pipeline rollout. They must remain on the
  // legacy contract unless a pipeline-aware caller explicitly versions the request.
  const pipelineVersion = normalizeString(input.pipelineVersion) || "legacy_v5";
  const assetRoles = normalizeAssetRoles(input.assetRoles);
  const editRegion = normalizeEditRegion(input.editRegion);
  const lockedElements = normalizeStringArray(input.lockedElements);
  const allowedChanges = normalizeStringArray(input.allowedChanges);
  if (["exact_edit", "guided_edit"].includes(operationMode)) {
    const identityGuidedEdit = pipelineVersion === "identity_creative_v1" && operationMode === "guided_edit";
    if (!identityGuidedEdit && task.workflowType !== "precision") {
      throw createHttpError(409, "WORKFLOW_TYPE_MISMATCH", `${operationMode} requires a precision task`);
    }
    if (!assetRoles.sourceImageId || !lockedElements.length || !allowedChanges.length) {
      throw createHttpError(400, "VALIDATION_ERROR", `${operationMode} requires source, locked elements, and allowed changes`);
    }
  }
  return {
    imageType,
    requestedCount,
    inputAssetIds: normalizeStringArray(input.inputAssetIds),
    slotInputAssetIds,
    prompt: {
      userPrompt: normalizeString(prompt.userPrompt),
      renderedPromptText: normalizeString(prompt.renderedPromptText),
      negativeInstructions: normalizeNegativeInstructions(prompt.negativeInstructions),
      assetManifest: normalizeAssetManifest(prompt.assetManifest),
      inputFingerprint: normalizeString(prompt.inputFingerprint),
      systemInstruction: normalizeString(prompt.systemInstruction),
      negativePrompt: normalizeString(prompt.negativePrompt),
      preservedElements: normalizeStringArray(prompt.preservedElements),
      assistScopes: normalizeStringArray(prompt.assistScopes)
    },
    modelConfig: {
      provider: operationMode === "exact_edit"
        ? "apimart"
        : normalizeString(input.modelConfig?.provider) || normalizeString(process.env.AI_PROVIDER) || "apimart",
      model: operationMode === "exact_edit"
        ? normalizeString(process.env.APIMART_IMAGE_MODEL) || DEFAULT_IMAGE_MODEL_ID
        : normalizeString(input.modelConfig?.model) || DEFAULT_IMAGE_MODEL_ID,
      size: normalizeString(input.modelConfig?.size) || "1:1",
      resolution: normalizeString(input.modelConfig?.resolution),
      quality: normalizeString(input.modelConfig?.quality) || "high",
      seed: Number.isFinite(Number(input.modelConfig?.seed)) ? Number(input.modelConfig.seed) : undefined,
      ...(normalizeString(input.modelConfig?.outputFormat)
        ? { outputFormat: normalizeString(input.modelConfig.outputFormat).toLowerCase() }
        : {}),
      ...(normalizeString(input.modelConfig?.background)
        ? { background: normalizeString(input.modelConfig.background).toLowerCase() }
        : {})
    },
    parentVersionId: normalizeString(input.parentVersionId),
    canvasSlotId: normalizeString(input.canvasSlotId),
    promptOptimizationItemId: normalizeString(input.promptOptimizationItemId),
    pipelineVersion,
    compilerVersion: normalizeString(input.compilerVersion),
    identitySchemaVersion: normalizeString(input.identitySchemaVersion),
    providerContractVersion: normalizeString(input.providerContractVersion),
    idempotencyKey: normalizeString(input.idempotencyKey),
    operationMode,
    precisionOperationId: normalizeString(input.precisionOperationId),
    assetRoles,
    editRegion,
    lockedElements,
    allowedChanges,
    revisionBudgetMs: Number.isFinite(Number(input.revisionBudgetMs)) && Number(input.revisionBudgetMs) > 0
      ? Number(input.revisionBudgetMs) : undefined,
    createdBy: normalizeString(input.createdBy)
  };
}

function nextVersionNumber(versions, jobs, taskId, imageType, parentVersionId) {
  if (parentVersionId) {
    const original = versions.find((version) => version.id === parentVersionId);
    if (original) {
      return Math.max(
        0,
        ...versions
          .filter((version) => version.taskId === taskId
            && version.imageType === imageType
            && version.slotId === original.slotId)
          .map((version) => Number(version.versionNumber) || 0),
        ...jobs
          .filter((job) => job.taskId === taskId
            && job.imageType === imageType
            && job.canvasSlotId === original.slotId)
          .map((job) => Number(job.versionNumber) || 0)
      ) + 1;
    }
  }
  return Math.max(0, ...versions
    .filter((version) => version.taskId === taskId && version.imageType === imageType)
    .map((version) => Number(version.versionNumber) || 0)) + 1;
}

function withSummary(job, slots) {
  return { ...job, slots, ...summarizeSlots(slots) };
}

function taskStatusFor(job) {
  if (job.status === "succeeded") return "generated";
  if (job.status === "manual_review_required") return "generation_manual_review_required";
  if (job.status === "partial_failed") return "generation_partial_failed";
  if (job.status === "failed") return "generation_failed";
  if (["partial_cancelled", "cancelled"].includes(job.status)) return "cancelled";
  return "generating";
}

function taskStatusAfterJobUpdate(db, task, updatedJob) {
  if (!task.sidebarHiddenAt && !task.generationCancellationRequestedAt) return taskStatusFor(updatedJob);
  const jobs = db.generationJobs.map((job) => job.id === updatedJob.id ? updatedJob : job)
    .filter((job) => job.taskId === task.id);
  const terminalStatuses = new Set([
    "succeeded", "manual_review_required", "partial_failed", "failed", "partial_cancelled", "cancelled"
  ]);
  return jobs.length > 0 && jobs.every((job) => terminalStatuses.has(job.status)) ? "cancelled" : "cancelling";
}

function syncRevisionState(db, jobId, status, resultVersionId) {
  const matched = db.revisionRequests.find((item) => item.jobId === jobId);
  if (!matched) return db;
  const revisionRequests = db.revisionRequests.map((item) => item.jobId === jobId
    ? { ...item, status, resultVersionId: resultVersionId || item.resultVersionId, completedAt: new Date().toISOString() }
    : item);
  const related = revisionRequests.filter((item) => item.batchId === matched.batchId);
  const terminal = related.filter((item) => ["done", "failed"].includes(item.status));
  let batchStatus = "running";
  if (terminal.length === related.length) {
    const done = related.filter((item) => item.status === "done").length;
    batchStatus = done === related.length ? "done" : done === 0 ? "failed" : "partial_failed";
  }
  return {
    ...db,
    revisionRequests,
    revisionBatches: db.revisionBatches.map((batch) => batch.id === matched.batchId
      ? { ...batch, status: batchStatus, completedAt: batchStatus === "running" ? undefined : new Date().toISOString() }
      : batch)
  };
}

async function createGenerationJob(taskId, input, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const task = db.tasks.find((item) => item.id === taskId);
  if (!task) throw createHttpError(404, "NOT_FOUND", "Task was not found");
  requireOwnerWrite(actor, task.ownerUserId);
  let normalized = normalizeInput(task, { ...input, createdBy: actor.id });
  assertPipelineCreationEnabled(normalized.pipelineVersion);
  const selectedModel = normalized.operationMode === "exact_edit"
    ? { provider: "apimart", id: normalized.modelConfig.model }
    : assertSelectableImageModel({
      provider: normalized.modelConfig.provider,
      model: normalized.modelConfig.model,
      pipelineVersion: normalized.pipelineVersion,
      background: normalized.modelConfig.background
    });
  if (normalized.operationMode === "exact_edit" && normalized.modelConfig.provider !== "apimart") {
    throw createHttpError(400, "VALIDATION_ERROR", "Precision exact-edit provider must be apimart");
  }
  if (normalized.operationMode === "exact_edit" && !getApimartPrecisionContract(normalized).enabled) {
    throw createHttpError(409, "PROVIDER_CAPABILITY_UNSUPPORTED", "Provider does not support this precision edit");
  }
  normalized = {
    ...normalized,
    modelConfig: { ...normalized.modelConfig, provider: selectedModel.provider, model: selectedModel.id }
  };
  if (normalized.pipelineVersion === "identity_creative_v1") {
    const providerRequestContract = createIdentityProviderRequestContract(normalized);
    normalized = {
      ...normalized,
      providerRequestContract,
      providerContractVersion: providerRequestContract.providerContractVersion,
      operationMode: providerRequestContract.operationMode,
      requestedCount: providerRequestContract.requestedCount,
      modelConfig: {
        ...normalized.modelConfig,
        provider: providerRequestContract.provider,
        model: providerRequestContract.model,
        size: providerRequestContract.size,
        resolution: providerRequestContract.resolution
      }
    };
    normalized = { ...normalized, ...assertIdentityGenerationProvenance({
      taskId,
      ...normalized,
      prompt: { ...normalized.prompt, negativeInstructions: input?.prompt?.negativeInstructions }
    }, db) };
  }
  if (task.clientSubmissionId && !normalized.idempotencyKey) {
    throw createHttpError(400, "VALIDATION_ERROR", "idempotencyKey is required for a workspace task submission");
  }
  const slotAssetIds = [...new Set((normalized.slotInputAssetIds || []).flat())];
  const invalidAssets = [...new Set([...normalized.inputAssetIds, ...slotAssetIds])].filter((id) => !db.assets.some((asset) => (
    asset.id === id && asset.taskId === taskId && asset.deletionPending !== true
  )));
  if (invalidAssets.length) throw createHttpError(400, "VALIDATION_ERROR", "inputAssetIds must belong to the task", { invalidAssetIds: invalidAssets });
  const unmappedSlotAssets = slotAssetIds.filter((id) => !normalized.inputAssetIds.includes(id));
  if (unmappedSlotAssets.length) {
    throw createHttpError(400, "VALIDATION_ERROR", "slotInputAssetIds must reference inputAssetIds", { invalidSlotAssetIds: unmappedSlotAssets });
  }
  const inputAssets = [...new Set([...normalized.inputAssetIds, ...slotAssetIds])]
    .map((id) => db.assets.find((asset) => asset.id === id));
  const availability = await Promise.all(inputAssets.map((asset) => isImageAssetAvailable(asset)));
  const unavailableAssetIds = inputAssets.filter((asset, index) => !availability[index]).map((asset) => asset.id);
  if (unavailableAssetIds.length) {
    throw createHttpError(409, "IMAGE_ASSET_UNAVAILABLE", "产品图文件已失效，请重新上传后再生成", {
      unavailableAssetIds
    });
  }
  if (["exact_edit", "guided_edit"].includes(normalized.operationMode)) {
    const roleIds = [normalized.assetRoles.sourceImageId, ...normalized.assetRoles.replacementReferenceIds, ...normalized.assetRoles.referenceIds];
    if (roleIds.some((id) => !normalized.inputAssetIds.includes(id))) {
      throw createHttpError(400, "VALIDATION_ERROR", `Every ${normalized.operationMode} asset role must appear in inputAssetIds`);
    }
  }
  const now = new Date().toISOString();
  const id = createId("job");
  const job = withSummary({
    id,
    taskId,
    workflowType: task.workflowType,
    imageType: normalized.imageType,
    inputAssetIds: normalized.inputAssetIds,
    slotInputAssetIds: normalized.slotInputAssetIds,
    prompt: normalized.prompt,
    modelConfig: normalized.modelConfig,
    parentVersionId: normalized.parentVersionId || undefined,
    canvasSlotId: normalized.canvasSlotId || undefined,
    promptOptimizationItemId: normalized.promptOptimizationItemId || undefined,
    pipelineVersion: normalized.pipelineVersion,
    compilerVersion: normalized.compilerVersion || undefined,
    identitySchemaVersion: normalized.identitySchemaVersion || undefined,
    providerContractVersion: normalized.providerContractVersion || undefined,
    providerRequestContract: normalized.providerRequestContract || undefined,
    idempotencyKey: normalized.idempotencyKey || undefined,
    operationMode: normalized.operationMode,
    precisionOperationId: normalized.precisionOperationId || undefined,
    assetRoles: normalized.assetRoles,
    editRegion: normalized.editRegion,
    lockedElements: normalized.lockedElements,
    allowedChanges: normalized.allowedChanges,
    revisionBudgetMs: normalized.revisionBudgetMs,
    versionNumber: nextVersionNumber(
      db.generatedVersions, db.generationJobs, taskId, normalized.imageType, normalized.parentVersionId
    ),
    createdBy: normalized.createdBy,
    createdAt: now
  }, createSlots(id, normalized.requestedCount, normalized.slotInputAssetIds));

  let queuedJob;
  await updateDatabase((current) => {
    const currentTask = current.tasks.find((item) => item.id === taskId);
    if (!currentTask) throw createHttpError(404, "NOT_FOUND", "Task was not found");
    requireOwnerWrite(actor, currentTask.ownerUserId);
    if (currentTask.stoppedGenerationKeys?.includes(normalized.idempotencyKey)) {
      throw createHttpError(409, "CONVERSATION_TURN_STOPPED", "本轮生成已停止，请重新发送要求");
    }
    if (currentTask.sidebarHiddenAt) {
      throw createHttpError(409, "TASK_SIDEBAR_HIDDEN", "Task was paused and removed from the sidebar");
    }
    const pendingAssetIds = normalized.inputAssetIds.filter((assetId) => (
      current.assets.find((asset) => asset.id === assetId)?.deletionPending === true
    ));
    if (pendingAssetIds.length) {
      throw createHttpError(409, "ASSET_DELETION_PENDING", "An input image is pending permanent deletion", { pendingAssetIds });
    }
    if (normalized.parentVersionId) {
      const parentVersion = current.generatedVersions.find((version) => version.id === normalized.parentVersionId);
      if (!parentVersion || parentVersion.status === "deletion_pending") {
        throw createHttpError(409, "VERSION_DELETION_PENDING", "The parent image is pending permanent deletion");
      }
    }
    const existing = normalized.idempotencyKey && current.generationJobs.find((item) => (
      item.taskId === taskId && item.idempotencyKey === normalized.idempotencyKey
    ));
    if (existing) {
      queuedJob = existing;
      return current;
    }
    assertIdentityGenerationProvenance(job, current);
    queuedJob = job;
    return appendAuditLog({
      ...current,
      tasks: current.tasks.map((item) => item.id === taskId
        ? {
          ...item,
          status: "generating",
          submissionStatus: "queued",
          generationCancellationRequestedAt: undefined,
          generationCancellationRequestedBy: undefined,
          updatedAt: now
        }
        : item),
      generationJobs: [job, ...current.generationJobs]
    }, {
      actorId: job.createdBy,
      action: "generation.queued",
      entityType: "generationJob",
      entityId: id,
      metadata: { taskId, requestedCount: job.requestedCount },
      createdAt: now
    });
  });
  return { job: queuedJob };
}

async function createFidelityRepairJob(versionId, actorInput) {
  const actor = normalizeActor(actorInput);
  const initial = await readDatabase();
  const sourceVersion = initial.generatedVersions.find((candidate) => candidate.id === versionId);
  if (sourceVersion?.status === "deletion_pending") {
    throw createHttpError(409, "VERSION_DELETION_PENDING", "This image is pending permanent deletion");
  }
  const sourceJob = sourceVersion && initial.generationJobs.find((candidate) => candidate.id === sourceVersion.jobId);
  if (sourceJob) assertPipelineCreationEnabled(sourceJob.pipelineVersion || "legacy_v5");
  const initialBinding = fidelityRepairBindingForSource(initial, versionId);
  const initialContext = canonicalIdentityRepairContext(initial, versionId, initialBinding);
  const task = initial.tasks.find((candidate) => candidate.id === initialContext.version.taskId);
  if (!task) ownershipInconsistent(actor, "Generated version parent task is missing");
  requireOwnerWrite(actor, task.ownerUserId);
  if (task.sidebarHiddenAt) {
    throw createHttpError(409, "TASK_SIDEBAR_HIDDEN", "Task was paused and removed from the sidebar");
  }
  assertPipelineCreationEnabled("identity_creative_v1");
  let result;
  await updateDatabase((db) => {
    const existingBinding = fidelityRepairBindingForSource(db, versionId);
    const context = canonicalIdentityRepairContext(db, versionId, existingBinding);
    if (context.version.status === "deletion_pending") {
      throw createHttpError(409, "VERSION_DELETION_PENDING", "This image is pending permanent deletion");
    }
    const currentTask = db.tasks.find((candidate) => candidate.id === context.version.taskId);
    if (!currentTask) ownershipInconsistent(actor, "Generated version parent task is missing");
    requireOwnerWrite(actor, currentTask.ownerUserId);
    if (currentTask.sidebarHiddenAt) {
      throw createHttpError(409, "TASK_SIDEBAR_HIDDEN", "Task was paused and removed from the sidebar");
    }
    const idempotencyKey = identityRepairIdempotencyKey(versionId, context.plan.id);
    const existing = db.generationJobs.find((candidate) => candidate.idempotencyKey === idempotencyKey);
    if (existing) {
      if (existing.repairOfVersionId !== versionId
        || existing.fidelityRepairReportId !== context.report.id
        || !sameIdentityValue(existing.fidelityRepairPlan, context.repairPlan)
        || existing.pipelineVersion !== context.originalJob.pipelineVersion
        || !sameIdentityValue(existing.providerRequestContract, context.originalJob.providerRequestContract)) {
        throw createHttpError(409, "FIDELITY_REPAIR_CONTEXT_INVALID",
          "Existing identity fidelity repair job does not match canonical server state");
      }
      assertIdentityGenerationProvenance(existing, db);
      result = existing;
      return db;
    }
    const now = new Date().toISOString();
    const id = createId("job");
    const original = context.originalJob;
    const canonicalJobVersionBundle = canonicalIdentityJobVersionBundle(context.plan);
    const repairJob = withSummary({
      id,
      taskId: original.taskId,
      workflowType: original.workflowType,
      imageType: original.imageType,
      inputAssetIds: [...original.inputAssetIds],
      prompt: {
        ...clone(original.prompt),
        userPrompt: context.repairExecution.renderedPromptText,
        renderedPromptText: context.repairExecution.renderedPromptText,
        negativeInstructions: nanoNegativeInstructionTexts(context.repairExecution.negativeInstructions),
        assetManifest: clone(context.repairExecution.assetManifest),
        inputFingerprint: context.repairExecution.inputFingerprint
      },
      modelConfig: clone(original.modelConfig),
      parentVersionId: versionId,
      canvasSlotId: original.canvasSlotId,
      promptOptimizationItemId: original.promptOptimizationItemId,
      ...canonicalJobVersionBundle,
      providerRequestContract: clone(original.providerRequestContract),
      idempotencyKey,
      operationMode: original.operationMode,
      assetRoles: clone(original.assetRoles),
      editRegion: original.editRegion,
      lockedElements: [...context.repairPermissions.lockedElements],
      allowedChanges: [...context.repairPermissions.allowedChanges],
      revisionBudgetMs: original.revisionBudgetMs,
      versionNumber: nextVersionNumber(
        db.generatedVersions, db.generationJobs, original.taskId, original.imageType, versionId
      ),
      createdBy: actor.id,
      repairOfVersionId: versionId,
      fidelityRepairReportId: context.report.id,
      fidelityRepairPlan: clone(context.repairPlan),
      createdAt: now
    }, createSlots(id, 1));
    const repairBinding = {
      id: createId("fidelity_repair_context"),
      jobId: repairJob.id,
      repairJobKind: "identity_fidelity_repair",
      sourceVersionId: context.version.id,
      promptOptimizationItemId: context.item.id,
      planId: context.plan.id,
      pinnedReportId: context.report.id,
      pinnedReportSha256: fidelityReportSha256(context.report),
      pinnedReportSnapshot: clone(context.report),
      canonicalPipelineVersion: "identity_creative_v1",
      canonicalVersionBundle: clone(context.canonicalVersionBundle),
      canonicalProviderRequestContract: clone(original.providerRequestContract),
      createdAt: now
    };
    const dbWithRepairBinding = {
      ...db,
      fidelityRepairContexts: [repairBinding, ...db.fidelityRepairContexts]
    };
    assertIdentityGenerationProvenance(repairJob, dbWithRepairBinding);
    result = repairJob;
    return appendAuditLog({
      ...dbWithRepairBinding,
      tasks: db.tasks.map((candidate) => candidate.id === currentTask.id
        ? {
          ...candidate,
          status: "generating",
          generationCancellationRequestedAt: undefined,
          generationCancellationRequestedBy: undefined,
          updatedAt: now
        }
        : candidate),
      generationJobs: [repairJob, ...db.generationJobs]
    }, {
      actorId: actor.id,
      action: "verification.repair_requested",
      entityType: "generationJob",
      entityId: repairJob.id,
      metadata: {
        taskId: repairJob.taskId,
        versionId,
        verificationReportId: context.report.id,
        failedAnchors: [...context.repairPlan.failedAnchors]
      },
      createdAt: now
    });
  });
  return { job: result };
}

async function updateSlot(jobId, slotId, status, extra = {}) {
  let updatedJob;
  await updateDatabase((db) => {
    const job = db.generationJobs.find((item) => item.id === jobId);
    if (!job) throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
    const slot = job.slots.find((item) => item.id === slotId);
    if (!slot) throw createHttpError(404, "NOT_FOUND", "Generation slot was not found");
    if (slot.status === "cancelled") {
      updatedJob = job;
      return db;
    }
    const extraPatch = typeof extra === "function" ? extra(slot) : extra;
    const slots = patchSlot(job.slots, slotId, { status, ...extraPatch });
    updatedJob = withSummary(job, slots);
    const nextDb = {
      ...db,
      generationJobs: db.generationJobs.map((item) => item.id === jobId ? updatedJob : item),
      tasks: db.tasks.map((item) => item.id === job.taskId ? {
        ...item, status: taskStatusAfterJobUpdate(db, item, updatedJob), updatedAt: new Date().toISOString()
      } : item)
    };
    return status === "failed" ? syncRevisionState(nextDb, jobId, "failed") : nextDb;
  });
  return updatedJob;
}

const markSlotRunning = (jobId, slotId) => updateSlot(jobId, slotId, "running", { startedAt: new Date().toISOString(), errorMessage: undefined });
async function markSlotSubmitting(jobId, slotId) {
  let updatedJob = null;
  await updateDatabase((db) => {
    const job = db.generationJobs.find((item) => item.id === jobId);
    if (!job) throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
    const slot = job.slots.find((item) => item.id === slotId);
    if (!slot) throw createHttpError(404, "NOT_FOUND", "Generation slot was not found");
    if (slot.status !== "queued") return db;
    const slots = patchSlot(job.slots, slotId, {
      status: "submitting",
      attemptCount: Number(slot.attemptCount || 0) + 1,
      startedAt: slot.startedAt || new Date().toISOString(),
      errorMessage: undefined,
      failureCategory: undefined,
      completedAt: undefined
    });
    updatedJob = withSummary(job, slots);
    return {
      ...db,
      generationJobs: db.generationJobs.map((item) => item.id === jobId ? updatedJob : item),
      tasks: db.tasks.map((item) => item.id === job.taskId ? {
        ...item, status: taskStatusAfterJobUpdate(db, item, updatedJob), updatedAt: new Date().toISOString()
      } : item)
    };
  });
  return updatedJob;
}
const markSlotPolling = (jobId, slotId, taskState = {}) => updateSlot(jobId, slotId, "polling", (slot) => ({
  upstreamTaskId: taskState.upstreamTaskId,
  providerStatus: taskState.providerStatus || "submitted",
  providerProgress: slot.upstreamTaskId === taskState.upstreamTaskId ? slot.providerProgress : undefined,
  pollErrorCount: 0,
  nextRetryAt: undefined,
  lastPolledAt: new Date().toISOString()
}));
async function markSlotProgress(jobId, slotId, taskState = {}) {
  let result;
  await updateDatabase((db) => {
    const job = db.generationJobs.find((item) => item.id === jobId);
    if (!job) throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
    const slot = job.slots.find((item) => item.id === slotId);
    if (!slot) throw createHttpError(404, "NOT_FOUND", "Generation slot was not found");
    const progress = taskState.providerProgress;
    if (slot.status !== "polling"
      || slot.upstreamTaskId !== taskState.upstreamTaskId
      || !Number.isInteger(progress) || progress < 0 || progress > 100) {
      result = job;
      return db;
    }
    const slots = patchSlot(job.slots, slotId, {
      status: "polling",
      providerStatus: taskState.providerStatus || slot.providerStatus,
      providerProgress: progress,
      lastPolledAt: new Date().toISOString()
    });
    result = withSummary(job, slots);
    return {
      ...db,
      generationJobs: db.generationJobs.map((item) => item.id === jobId ? result : item)
    };
  });
  return result;
}
const markSlotWaitingRecovery = (jobId, slotId, error, nextRetryAt) => {
  const diagnostic = createFailureDiagnostic(error);
  return updateSlot(jobId, slotId, "waiting_recovery", (slot) => ({
    upstreamTaskId: diagnostic.upstreamTaskId || slot.upstreamTaskId,
    providerStatus: diagnostic.providerStatus || slot.providerStatus,
    failureCategory: diagnostic.failureCategory,
    lastErrorMessage: diagnostic.errorMessage,
    errorMessage: diagnostic.errorMessage,
    pollErrorCount: Number(slot.pollErrorCount || 0) + 1,
    nextRetryAt,
    lastPolledAt: new Date().toISOString()
  }));
};
const markSlotSaving = (jobId, slotId) => updateSlot(jobId, slotId, "saving");

// A failed slot is the boundary between transient Provider errors and durable, administrator-visible diagnostics.
async function failSlot(jobId, slotId, error, context = {}) {
  let updatedJob;
  let recordedErrorEvent;
  await updateDatabase((db) => {
    const job = db.generationJobs.find((item) => item.id === jobId);
    if (!job) throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
    const slot = job.slots.find((item) => item.id === slotId);
    if (!slot) throw createHttpError(404, "NOT_FOUND", "Generation slot was not found");
    if (slot.status === "cancelled") {
      updatedJob = job;
      return db;
    }
    const diagnostic = createFailureDiagnostic(error, {
      provider: job.modelConfig?.provider,
      model: job.modelConfig?.model,
      elapsedMs: context.elapsedMs
    });
    if (!diagnostic.upstreamTaskId && slot.upstreamTaskId) diagnostic.upstreamTaskId = slot.upstreamTaskId;
    if (!diagnostic.providerStatus && slot.providerStatus) diagnostic.providerStatus = slot.providerStatus;
    const completedAt = new Date().toISOString();
    const slots = patchSlot(job.slots, slotId, {
      status: "failed",
      errorMessage: diagnostic.errorMessage,
      failureCategory: diagnostic.failureCategory,
      statusCode: diagnostic.statusCode,
      errorCode: diagnostic.errorCode,
      details: diagnostic.details,
      requestStage: diagnostic.requestStage,
      transportCode: diagnostic.transportCode,
      upstreamTaskId: diagnostic.upstreamTaskId,
      providerStatus: diagnostic.providerStatus,
      completedAt
    });
    updatedJob = withSummary(job, slots);
    const nextDb = syncRevisionState({
      ...db,
      generationJobs: db.generationJobs.map((item) => item.id === jobId ? updatedJob : item),
      tasks: db.tasks.map((item) => item.id === job.taskId ? {
        ...item, status: taskStatusAfterJobUpdate(db, item, updatedJob), updatedAt: completedAt
      } : item)
    }, jobId, "failed");
    // Persist the same sanitized diagnostic in the audit trail; entityId is the jobId used by audit-log filtering.
    const auditedDb = appendAuditLog(nextDb, {
      actorId: job.createdBy,
      action: "generation.failed",
      entityType: "generationJob",
      entityId: jobId,
      metadata: { taskId: job.taskId, slotId, ...diagnostic },
      createdAt: completedAt
    });
    const updatedDb = appendErrorEvent(auditedDb, {
      source: "generation",
      severity: "error",
      error,
      actorId: job.createdBy,
      errorCode: diagnostic.errorCode || "GENERATION_FAILED",
      taskId: job.taskId,
      jobId,
      slotId,
      provider: diagnostic.provider,
      model: diagnostic.model,
      statusCode: diagnostic.statusCode,
      failureCategory: diagnostic.failureCategory,
      upstreamTaskId: diagnostic.upstreamTaskId,
      providerStatus: diagnostic.providerStatus
    }, { now: completedAt });
    recordedErrorEvent = updatedDb.errorEvents[0];
    return updatedDb;
  });
  publishErrorEvent(recordedErrorEvent);
  return updatedJob;
}
const resetSlot = (jobId, slotId) => updateSlot(jobId, slotId, "queued", {
  upstreamTaskId: undefined,
  providerStatus: undefined,
  providerProgress: undefined,
  failureCategory: undefined,
  lastErrorMessage: undefined,
  errorMessage: undefined,
  pollErrorCount: 0,
  nextRetryAt: undefined,
  completedAt: undefined
});
const queueSlotAttempt = async (jobId, slotId, error, nextRetryAt) => {
  const diagnostic = createFailureDiagnostic(error);
  let updatedJob = null;
  await updateDatabase((db) => {
    const job = db.generationJobs.find((item) => item.id === jobId);
    if (!job) throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
    const slot = job.slots.find((item) => item.id === slotId);
    if (!slot) throw createHttpError(404, "NOT_FOUND", "Generation slot was not found");
    if (slot.status === "cancelled") return db;
    const task = db.tasks.find((item) => item.id === job.taskId);
    if (!task) throw createHttpError(404, "NOT_FOUND", "Task was not found");
    const cancellationRequested = Boolean(task.sidebarHiddenAt || task.generationCancellationRequestedAt);
    const slots = patchSlot(job.slots, slotId, cancellationRequested ? {
      status: "cancelled",
      cancelledAt: new Date().toISOString(),
      cancellationReason: task.sidebarHiddenAt ? "sidebar_removal" : "user_request",
      nextRetryAt: undefined
    } : {
      status: "queued",
      upstreamTaskId: undefined,
      providerStatus: undefined,
      providerProgress: undefined,
      failureCategory: diagnostic.failureCategory,
      lastErrorMessage: diagnostic.errorMessage,
      errorMessage: undefined,
      pollErrorCount: 0,
      nextRetryAt,
      completedAt: undefined
    });
    const summarizedJob = withSummary(job, slots);
    if (!cancellationRequested) updatedJob = summarizedJob;
    return {
      ...db,
      generationJobs: db.generationJobs.map((item) => item.id === jobId ? summarizedJob : item),
      tasks: db.tasks.map((item) => item.id === task.id ? {
        ...item,
        status: taskStatusAfterJobUpdate(db, item, summarizedJob),
        updatedAt: new Date().toISOString()
      } : item)
    };
  });
  return updatedJob;
};

async function finishPromptVerification(jobId, slotId, versionId, assetId) {
  const verification = await verifyGeneratedVersion(versionId, jobId);
  const completedAt = new Date().toISOString();
  const verificationStatus = verification.report.status;
  const slotStatus = verificationStatus === "passed" ? "succeeded" : verificationStatus;
  const failedChecks = verification.report.checks.filter((check) => (
    check.state === "mismatch" || check.status === "failed"
  ));
  const finalJob = await updateSlot(jobId, slotId, slotStatus, {
    assetId,
    versionId,
    verificationStatus,
    verificationReportId: verification.report.id,
    verificationScore: verification.report.score,
    failureCategory: slotStatus === "failed" ? "product_fidelity" : undefined,
    errorMessage: slotStatus === "failed"
      ? `产品保真失败：${failedChecks.map((check) => check.reason || check.anchorId || check.key).join("；")}`
      : undefined,
    completedAt
  });
  await updateDatabase((db) => appendAuditLog(db, {
    actorId: finalJob.createdBy,
    action: slotStatus === "succeeded" ? "generation.succeeded" : `verification.${verificationStatus}`,
    entityType: "generationJob",
    entityId: jobId,
    metadata: { taskId: finalJob.taskId, verificationStatus, verificationReportId: verification.report.id },
    createdAt: completedAt
  }));
  return { job: finalJob, version: verification.version, verification };
}

async function finishPrecisionVerification(jobId, slotId, versionId, assetId) {
  const verification = await verifyPrecisionVersion(versionId, jobId);
  const completedAt = new Date().toISOString();
  const finalJob = await updateSlot(jobId, slotId, "succeeded", { assetId, versionId, completedAt });
  await updateDatabase((db) => appendAuditLog(db, {
    actorId: finalJob.createdBy,
    action: "generation.succeeded",
    entityType: "generationJob",
    entityId: jobId,
    metadata: { taskId: finalJob.taskId, operationMode: finalJob.operationMode },
    createdAt: completedAt
  }));
  return { job: finalJob, version: verification.version, verification };
}

async function finishWithoutVerification(jobId, slotId) {
  let result;
  await updateDatabase((db) => {
    const job = db.generationJobs.find((candidate) => candidate.id === jobId);
    const slot = job?.slots.find((candidate) => candidate.id === slotId);
    const version = db.generatedVersions.find((candidate) => candidate.id === slot?.versionId);
    const asset = db.assets.find((candidate) => candidate.id === slot?.assetId);
    if (!job || !slot || slot.status !== "verifying" || !version || !asset) {
      throw createHttpError(409, "VERIFICATION_CONTEXT_MISSING", "Pending fidelity verification context is incomplete");
    }
    const completedAt = new Date().toISOString();
    const slots = patchSlot(job.slots, slotId, {
      status: "succeeded",
      verificationStatus: "not_required",
      failureCategory: undefined,
      errorMessage: undefined,
      lastErrorMessage: undefined,
      completedAt
    });
    const updatedJob = withSummary(job, slots);
    const updatedVersion = { ...version, verificationStatus: "not_required" };
    const nextDb = syncRevisionState({
      ...db,
      tasks: db.tasks.map((item) => item.id === job.taskId
        ? { ...item, status: taskStatusAfterJobUpdate(db, item, updatedJob), updatedAt: completedAt }
        : item),
      generatedVersions: db.generatedVersions.map((candidate) => candidate.id === version.id ? updatedVersion : candidate),
      generationJobs: db.generationJobs.map((candidate) => candidate.id === jobId ? updatedJob : candidate)
    }, jobId, "done", version.id);
    result = { job: updatedJob, version: updatedVersion, asset };
    return appendAuditLog(nextDb, {
      actorId: job.createdBy,
      action: "generation.succeeded",
      entityType: "generationJob",
      entityId: jobId,
      metadata: { taskId: job.taskId, verificationStatus: "not_required" },
      createdAt: completedAt
    });
  });
  return result;
}

async function resumeSlotVerification(jobId, slotId) {
  const db = await readDatabase();
  const detail = buildGenerationJobDetail(db, jobId);
  const slot = detail.job.slots.find((candidate) => candidate.id === slotId);
  if (!slot || slot.status !== "verifying" || !slot.versionId || !slot.assetId) {
    throw createHttpError(409, "VERIFICATION_CONTEXT_MISSING", "Pending fidelity verification context is incomplete");
  }
  if (!isFidelityVerificationEnabled({ pipelineVersion: detail.job.pipelineVersion || "legacy_v5" }, process.env)) return finishWithoutVerification(jobId, slotId);
  return finishPromptVerification(jobId, slotId, slot.versionId, slot.assetId);
}

async function retryPromptVerification(versionId, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const version = db.generatedVersions.find((candidate) => candidate.id === versionId);
  if (!version) throw createHttpError(404, "NOT_FOUND", "Generated version was not found");
  if (version.status === "deletion_pending") {
    throw createHttpError(409, "VERSION_DELETION_PENDING", "This image is pending permanent deletion");
  }
  const task = db.tasks.find((candidate) => candidate.id === version.taskId);
  if (!task) ownershipInconsistent(actor, "Generated version parent task is missing");
  requireOwnerWrite(actor, task.ownerUserId);
  if (!version?.promptOptimizationItemId || !version.jobId || !version.assetId) {
    throw createHttpError(409, "VERIFICATION_CONTEXT_MISSING", "Generated version cannot be reverified");
  }
  const job = db.generationJobs.find((candidate) => candidate.id === version.jobId);
  const slot = job?.slots.find((candidate) => candidate.versionId === versionId);
  if (!job || !slot) {
    throw createHttpError(409, "VERIFICATION_CONTEXT_MISSING", "Generation slot cannot be reverified");
  }
  return finishPromptVerification(job.id, slot.id, version.id, version.assetId);
}

async function persistGeneratedOutput({ job, slot, output }) {
  const assetId = createId("asset");
  const versionId = createId("version");
  let image = output;
  if (!Buffer.isBuffer(image?.body)) {
    const downloadUrl = String(image?.downloadUrl || (/^https?:\/\//i.test(String(image?.url || "")) ? image.url : "")).trim();
    if (!downloadUrl) throw new Error("Generated output must include image bytes or a download URL");
    image = {
      ...image,
      ...await downloadGeneratedImage(downloadUrl, { prefix: String(image.metadata?.provider || "generated") })
    };
  }

  const maxBytes = Math.max(1, Number(process.env.GENERATED_IMAGE_MAX_BYTES) || 30 * 1024 * 1024);
  if (!image.body.length) throw new Error("Generated output body must not be empty");
  if (image.body.length > maxBytes) throw new Error("Generated output exceeds the size limit");
  const mimeType = String(image.mimeType || "image/png").split(";")[0].trim().toLowerCase();
  const extension = extensionForMimeType(mimeType);
  const objectKey = generationVersionKey({
    taskId: job.taskId,
    generationJobId: job.id,
    slotId: job.canvasSlotId || slot.id,
    versionId,
    extension
  });
  const storageType = process.env.NODE_ENV === "production"
    ? "oss"
    : String(process.env.OBJECT_STORAGE_DRIVER || "local").toLowerCase();
  const url = storedAssetUrl(assetId);
  await objectStorage.putObject({
    key: objectKey,
    body: image.body,
    contentType: mimeType,
    metadata: Object.fromEntries(["provider", "model"]
      .filter((key) => image.metadata?.[key])
      .map((key) => [key, image.metadata[key]])),
    ifAbsent: true
  });
  return {
    assetFields: {
      id: assetId,
      storageType,
      bucket: process.env.OSS_BUCKET || (storageType === "local" ? "local" : ""),
      objectKey,
      fileName: image.fileName || `generated.${extension}`,
      mimeType,
      size: image.body.length,
      url,
      thumbnailUrl: url,
      width: image.width,
      height: image.height,
      metadata: image.metadata || {}
    },
    versionId
  };
}

function completedSlotResult(db, job, slot) {
  if (!slot?.assetId || !slot?.versionId) return null;
  const asset = db.assets.find((item) => item.id === slot.assetId);
  const version = db.generatedVersions.find((item) => item.id === slot.versionId);
  return asset && version ? { job, asset, version } : null;
}

async function completeSlot(jobId, slotId, output) {
  const initialDb = await readDatabase();
  const initialJob = initialDb.generationJobs.find((item) => item.id === jobId);
  const initialSlot = initialJob?.slots.find((item) => item.id === slotId);
  const initialTask = initialDb.tasks.find((item) => item.id === initialJob?.taskId);
  if (!initialJob || !initialSlot || !initialTask) {
    throw createHttpError(404, "NOT_FOUND", "Generation slot context was not found");
  }
  const existingResult = completedSlotResult(initialDb, initialJob, initialSlot);
  if (existingResult) return existingResult;
  if (initialSlot.status !== "saving" || initialSlot.assetId || initialSlot.versionId) {
    throw createHttpError(409, "GENERATION_SLOT_NOT_SAVING", "Generation slot is not ready to persist output");
  }
  const requiresVerification = Boolean(initialJob.promptOptimizationItemId || initialJob.precisionOperationId);
  const shouldVerify = requiresVerification && isFidelityVerificationEnabled({ pipelineVersion: initialJob.pipelineVersion || "legacy_v5" }, process.env);
  const persisted = await persistGeneratedOutput({ job: initialJob, slot: initialSlot, output });
  let result;
  let lostRaceResult;
  try {
    await updateDatabase((db) => {
      const job = db.generationJobs.find((item) => item.id === jobId);
      const slot = job?.slots.find((item) => item.id === slotId);
      const task = db.tasks.find((item) => item.id === job?.taskId);
      if (!job || !slot || !task) throw createHttpError(404, "NOT_FOUND", "Generation slot context was not found");
      if (slot.status !== "saving" || slot.assetId || slot.versionId) {
        lostRaceResult = completedSlotResult(db, job, slot);
        if (lostRaceResult) return db;
        throw createHttpError(409, "GENERATION_SLOT_NOT_SAVING", "Generation slot is not ready to persist output");
      }
      const now = new Date().toISOString();
      const asset = {
        ...persisted.assetFields,
        taskId: job.taskId,
        type: "generated_output",
        sortOrder: slot.index - 1,
        createdAt: now
      };
      const version = {
        id: persisted.versionId, taskId: job.taskId, jobId, slotId: job.canvasSlotId || slotId,
        parentVersionId: job.parentVersionId, versionNumber: job.versionNumber,
        candidateIndex: slot.index, sortOrder: slot.index - 1, imageType: job.imageType,
        assetId: asset.id, status: "generated", isSelected: false, selectionCount: 0, isSaved: true,
        title: `${task.title} V${job.versionNumber}-${slot.index}`,
        promptSnapshot: job.prompt,
        promptOptimizationItemId: job.promptOptimizationItemId,
        precisionItemId: db.precisionOperations.find((operation) => operation.id === job.precisionOperationId)?.precisionItemId,
        precisionOperationId: job.precisionOperationId,
        providerDiagnostics: job.precisionOperationId
          ? pickProviderDiagnostics(asset.metadata, asset.storageType)
          : undefined,
        verificationStatus: requiresVerification ? shouldVerify ? "pending" : "not_required" : undefined,
        createdAt: now
      };
      const completionStatus = shouldVerify ? "verifying" : "succeeded";
      const slots = patchSlot(job.slots, slotId, {
        status: completionStatus,
        assetId: asset.id,
        versionId: version.id,
        completedAt: completionStatus === "succeeded" ? now : undefined
      });
      const updatedJob = withSummary(job, slots);
      result = { job: updatedJob, asset, version };
      const nextDb = {
        ...db,
        tasks: db.tasks.map((item) => item.id === job.taskId ? {
          ...item, status: taskStatusAfterJobUpdate(db, item, updatedJob), updatedAt: now
        } : item),
        assets: [asset, ...db.assets],
        generatedVersions: [version, ...db.generatedVersions],
        generationJobs: db.generationJobs.map((item) => item.id === jobId ? updatedJob : item)
      };
      const revisionDb = updatedJob.status === "succeeded" ? syncRevisionState(nextDb, jobId, "done", version.id) : nextDb;
      if (updatedJob.status !== "succeeded") return revisionDb;
      return appendAuditLog(revisionDb, {
        actorId: job.createdBy,
        action: "generation.succeeded",
        entityType: "generationJob",
        entityId: jobId,
        metadata: { taskId: job.taskId },
        createdAt: now
      });
    });
  } catch (originalError) {
    try {
      await objectStorage.deleteObject({ key: persisted.assetFields.objectKey });
    } catch (error) {
      console.error("Generated object rollback failed", { key: persisted.assetFields.objectKey, error, originalError });
    }
    throw originalError;
  }
  if (lostRaceResult) {
    await objectStorage.deleteObject({ key: persisted.assetFields.objectKey });
    return lostRaceResult;
  }
  if (shouldVerify && result.version.promptOptimizationItemId) {
    result = { ...result, ...await finishPromptVerification(jobId, slotId, result.version.id, result.asset.id) };
  }
  if (shouldVerify && result.version.precisionOperationId) {
    result = { ...result, ...await finishPrecisionVerification(jobId, slotId, result.version.id, result.asset.id) };
  }
  return result;
}

function buildGenerationJobDetail(db, id) {
  const job = db.generationJobs.find((item) => item.id === id);
  if (!job) throw createHttpError(404, "NOT_FOUND", "Generation job was not found");
  const versions = db.generatedVersions.filter((version) => version.jobId === id).sort((a, b) => a.candidateIndex - b.candidateIndex);
  return {
    job: job.pipelineVersion ? job : { ...job, pipelineVersion: "legacy_v5" },
    versions,
    assets: db.assets.filter((asset) => versions.some((version) => version.assetId === asset.id)),
    fidelityVerificationEnabled: isFidelityVerificationEnabled({ pipelineVersion: job.pipelineVersion || "legacy_v5" }, process.env)
  };
}

async function getGenerationJob(id, actorInput) {
  const actor = normalizeActor(actorInput);
  const db = await readDatabase();
  const detail = buildGenerationJobDetail(db, id);
  const job = detail.job;
  const task = db.tasks.find((item) => item.id === job.taskId);
  if (!task) ownershipInconsistent(actor, "Generation job parent task is missing");
  requireOwnerRead(actor, task.ownerUserId);
  if (detail.versions.some((version) => version.taskId !== job.taskId)) {
    ownershipInconsistent(actor, "Generation job version relationship is inconsistent");
  }
  if (detail.versions.some((version) => {
    const asset = db.assets.find((item) => item.id === version.assetId);
    return !asset || asset.taskId !== job.taskId;
  })) {
    ownershipInconsistent(actor, "Generation job asset relationship is inconsistent");
  }
  return detail;
}

module.exports = {
  assertIdentityGenerationProvenance, canonicalIdentityRepairContext, completeSlot, createFidelityRepairJob, createGenerationJob, failSlot, getGenerationJob,
  markSlotPolling, markSlotProgress, markSlotRunning, markSlotSaving, markSlotSubmitting,
  markSlotWaitingRecovery, queueSlotAttempt, resetSlot, resumeSlotVerification,
  persistGeneratedOutput, retryPromptVerification
};
