const crypto = require("node:crypto");
const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { sanitizeVisualResearchModelMeta, validateVisualResearchObservation } = require("../visualResearch/observationSchema");
const { buildVisualResearchEvidenceIndex, validateVisualResearchSynthesis, validateVisualResearchText } = require("../visualResearch/synthesisSchema");
const {
  SECTION_KEYS,
  compileResearchConstraintPack,
  createVisualResearchKnowledgeArtifact,
  isCriticalResearchRule,
  validateResearchConstraintPack,
  validateVisualResearchKnowledge
} = require("../visualResearch/constraintAdapter");
const { createArtifactAuthorityFromEnv } = require("../visualOntology/artifactAuthority");
const { contentDigest, SHA256_PATTERN } = require("../visualOntology/artifactSchema");
const { getOntologyCatalog, VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { OBSERVATION_SCHEMA_VERSION } = require("../visualResearch/observationSchema");
const { resolveVisualResearchProviderContract: resolveProviderContractFromCatalog } = require("../config/visualResearchProviderCatalog");
const {
  MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION,
  MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION,
  PRIMARY_REQUESTS_PER_OBSERVATION,
  createVisualResearchQuote,
  isExecutableVisualResearchQuote,
  normalizePersistedProviderContract,
  quoteDigest
} = require("../visualResearch/providerQuote");
const { createVisualAnnotationProjectService } = require("./visualAnnotationProjectService");

const CLAIM_LEASE_MS = 5 * 60 * 1000;
const DECISIONS = new Set(["accepted", "edited", "rejected", "uncertain"]);
const SAFE_FAILURE_CATEGORIES = new Set([
  "authentication", "configuration", "invalid_request", "invalid_response", "network",
  "not_found", "provider", "rate_limit", "timeout", "unavailable", "unknown"
]);
const PRIVATE_LOCATION = /(?:\b(?:https?|file):\/\/|\b[A-Za-z]:[\\/]|(?:^|\s)\/[\w.-]+)/i;
const RESTRICTED_CREDENTIAL_VALUE = /\bauthorization\s*:\s*bearer\b|\bbearer\s+[A-Za-z0-9._~+\/-]{4,}/i;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function visualResearchObservationDigest(run) {
  const evidence = (run?.samples || []).map((sample) => ({
    sampleId: sample.sampleId,
    status: sample.status,
    observation: sample.observation || null,
    failure: sample.failure || null,
    exclusion: sample.exclusion || null
  }));
  return crypto.createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
}

function nowDate(clock) {
  const value = clock();
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("clock must return a valid date");
  return date;
}

function requireActor(actor) {
  if (!text(actor?.id)) throw createHttpError(401, "UNAUTHORIZED", "Login is required");
  return actor;
}

function assertAccess(run, actor) {
  const normalized = requireActor(actor);
  if (normalized.role !== "admin" && normalized.id !== run.ownerUserId) {
    throw createHttpError(403, "VISUAL_RESEARCH_FORBIDDEN", "Visual research access is not allowed");
  }
}

function assertOwnerAction(run, actor) {
  const normalized = requireActor(actor);
  if (normalized.id !== run.ownerUserId) {
    throw createHttpError(403, "VISUAL_RESEARCH_OWNER_REQUIRED", "Only the visual research owner may author decisions or publish knowledge");
  }
}

function assertMutable(run) {
  if (run.status === "published") {
    throw createHttpError(409, "VISUAL_RESEARCH_PUBLISHED_IMMUTABLE", "Published visual research runs are immutable");
  }
}

function confirmationRequired(confirm) {
  if (confirm !== true) {
    throw createHttpError(400, "VISUAL_RESEARCH_CONFIRMATION_REQUIRED", "Explicit confirmation is required");
  }
}

function annotationContext(sample) {
  const manifest = sample.manifestSample || {};
  const flags = sample.contextFlags || {};
  return {
    category: manifest.normalizedCategory,
    slotId: manifest.slot,
    hasCopy: Boolean(flags.hasCopy),
    hasPerson: Boolean(flags.hasPerson),
    hasProps: Boolean(flags.hasProps),
    isSuite: Boolean(manifest.suiteId),
    isComparison: Boolean(flags.isComparison),
    isSkuSeries: Boolean(flags.isSkuSeries)
  };
}

function modelContract(source) {
  const provider = text(source?.provider);
  const requestedModel = text(source?.requestedModel);
  const observationCostCny = Number(source?.observationCostCny);
  const synthesisCostCny = Number(source?.synthesisCostCny);
  const contractDigest = text(source?.contractDigest);
  const bundleKeys = ["primaryRequestsPerObservation", "maximumRepairRequestsPerObservation", "maximumProviderRequestsPerObservation"];
  const legacyBundle = bundleKeys.every((key) => source?.[key] === undefined);
  const bundle = legacyBundle ? {
    primaryRequestsPerObservation: PRIMARY_REQUESTS_PER_OBSERVATION,
    maximumRepairRequestsPerObservation: MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION,
    maximumProviderRequestsPerObservation: MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION
  } : {
    primaryRequestsPerObservation: Number(source?.primaryRequestsPerObservation),
    maximumRepairRequestsPerObservation: Number(source?.maximumRepairRequestsPerObservation),
    maximumProviderRequestsPerObservation: Number(source?.maximumProviderRequestsPerObservation)
  };
  [provider, requestedModel].forEach(assertSafeTextValue);
  if (!provider || !requestedModel || ![observationCostCny, synthesisCostCny].every((value) => Number.isFinite(value) && value >= 0)
    || !SHA256_PATTERN.test(contractDigest)
    || bundle.primaryRequestsPerObservation !== PRIMARY_REQUESTS_PER_OBSERVATION
    || bundle.maximumRepairRequestsPerObservation !== MAXIMUM_REPAIR_REQUESTS_PER_OBSERVATION
    || bundle.maximumProviderRequestsPerObservation !== MAXIMUM_PROVIDER_REQUESTS_PER_OBSERVATION) {
    throw createHttpError(503, "VISUAL_RESEARCH_PROVIDER_CONTRACT_INVALID", "Visual research provider contract is invalid");
  }
  return { provider, requestedModel, observationCostCny, synthesisCostCny, ...bundle, contractDigest };
}

function sameContract(run, projectId, manifestDigest, model) {
  return run.projectId === projectId
    && run.manifestDigest === manifestDigest
    && run.model?.contractDigest === model.contractDigest;
}

function sanitizeFailure(input) {
  const category = text(input?.category).toLowerCase();
  return {
    category: SAFE_FAILURE_CATEGORIES.has(category) ? category : "unknown",
    retryable: input?.retryable === true
  };
}

function assertSafeTextValue(value) {
  if (typeof value === "string" && (PRIVATE_LOCATION.test(value) || RESTRICTED_CREDENTIAL_VALUE.test(value))) {
    throw createHttpError(400, "VISUAL_RESEARCH_PRIVATE_DATA_REJECTED", "Private provider or storage data is not allowed");
  }
}

function plainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function normalizeSynthesis(input, run) {
  const readySamples = run.samples.filter((sample) => sample.status === "ready" && sample.observation);
  const evidenceIndex = buildVisualResearchEvidenceIndex({
    samples: readySamples,
    observations: readySamples.map((sample) => sample.observation),
    denominators: denominators(run)
  });
  return validateVisualResearchSynthesis(input, evidenceIndex);
}

function sampleCounts(run) {
  const counts = { total: run.samples.length, waiting: 0, pending: 0, running: 0, ready: 0, failed: 0, excluded: 0 };
  for (const sample of run.samples) counts[sample.status] += 1;
  counts.analysisDenominator = counts.total - counts.excluded;
  return counts;
}

function denominators(run) {
  const counts = sampleCounts(run);
  return {
    curated: counts.total,
    included: counts.analysisDenominator,
    ready: counts.ready,
    failed: counts.failed,
    excluded: counts.excluded
  };
}

function synthesisAllowanceAvailable(run) {
  return (run.quotes || []).some((quote) => quote.confirmedAt
    && isExecutableVisualResearchQuote(quote, run)
    && Number(quote.consumed?.synthesis || 0) < Number(quote.operations?.synthesis || 0));
}

function terminalEvidence(run) {
  const counts = sampleCounts(run);
  return Boolean(!counts.waiting && !counts.pending && !counts.running && counts.ready);
}

function normalizedSynthesisWork(run) {
  const observationDigest = visualResearchObservationDigest(run);
  const providerContractDigest = text(run.model?.contractDigest);
  const stored = plainObject(run.synthesisWork) ? run.synthesisWork : null;
  const bindingMatches = stored?.observationDigest === observationDigest
    && stored?.providerContractDigest === providerContractDigest;
  if (run.synthesis) {
    return {
      status: "ready",
      observationDigest,
      providerContractDigest,
      attempts: Math.max(1, Number(stored?.attempts || 0)),
      failure: null,
      claim: null,
      updatedAt: text(stored?.updatedAt) || run.updatedAt
    };
  }
  if (bindingMatches && ["running", "failed"].includes(stored.status)) {
    return {
      status: stored.status,
      observationDigest,
      providerContractDigest,
      attempts: Math.max(0, Number(stored.attempts || 0)),
      failure: stored.status === "failed" ? sanitizeFailure(stored.failure) : null,
      claim: stored.status === "running" ? clone(stored.claim) : null,
      updatedAt: text(stored.updatedAt) || run.updatedAt
    };
  }
  if (bindingMatches && stored.status === "pending" && terminalEvidence(run)) {
    return {
      status: "pending",
      observationDigest,
      providerContractDigest,
      attempts: Math.max(0, Number(stored.attempts || 0)),
      failure: null,
      claim: null,
      updatedAt: text(stored.updatedAt) || run.updatedAt
    };
  }
  return {
    status: terminalEvidence(run) && synthesisAllowanceAvailable(run) ? "pending" : "waiting_approval",
    observationDigest,
    providerContractDigest,
    attempts: bindingMatches ? Math.max(0, Number(stored?.attempts || 0)) : Math.max(0, Number(stored?.attempts || 0)),
    failure: null,
    claim: null,
    updatedAt: run.updatedAt
  };
}

function withNormalizedSynthesisWork(run) {
  return { ...run, synthesisWork: normalizedSynthesisWork(run) };
}

function derivedStatus(run) {
  if (run.status === "published") return "published";
  if (run.synthesis) return "awaiting_decisions";
  const counts = sampleCounts(run);
  if (!run.approvals.smoke) return "awaiting_smoke_approval";
  if (!run.approvals.remaining) {
    if (run.samples[0]?.status === "ready") return "awaiting_remaining_approval";
    if (run.samples[0]?.status === "failed" || run.samples[0]?.status === "excluded") return "smoke_failed";
    return "analyzing_smoke";
  }
  if (counts.pending || counts.running || counts.waiting) return "analyzing_remaining";
  if (run.synthesisWork?.status === "failed") {
    return run.synthesisWork.failure?.retryable === true ? "synthesis_failed_retryable" : "synthesis_failed_terminal";
  }
  return "awaiting_synthesis";
}

function withDerivedStatus(run) {
  const normalized = withNormalizedSynthesisWork(run);
  return { ...normalized, status: derivedStatus(normalized) };
}

function publicApproval(approval) {
  if (!approval) return null;
  const projected = {
    approvedBy: text(approval.approvedBy),
    approvedAt: text(approval.approvedAt),
    provider: text(approval.provider),
    requestedModel: text(approval.requestedModel),
    imageCount: approval.imageCount,
    estimatedCalls: approval.estimatedCalls,
    estimatedCostCny: approval.estimatedCostCny
  };
  Object.values(projected).filter((value) => typeof value === "string").forEach(assertSafeTextValue);
  return projected;
}

function quotePublicPayload(quote) {
  return {
    phase: quote.phase,
    sampleId: quote.sampleId || null,
    provider: quote.provider,
    requestedModel: quote.requestedModel,
    providerContractDigest: quote.providerContractDigest,
    operations: clone(quote.operations),
    totalCalls: quote.totalCalls,
    observationImages: quote.observationImages,
    primaryObservationRequests: quote.primaryObservationRequests,
    conditionalRepairRequests: quote.conditionalRepairRequests,
    maximumObservationProviderRequests: quote.maximumObservationProviderRequests,
    synthesisRequests: quote.synthesisRequests,
    maximumProviderRequests: quote.maximumProviderRequests,
    observationCostCny: quote.observationCostCny,
    synthesisCostCny: quote.synthesisCostCny,
    estimatedCostCny: quote.estimatedCostCny,
    maximumEstimatedCostCny: quote.maximumEstimatedCostCny,
    createdAt: quote.createdAt,
    expiresAt: quote.expiresAt
  };
}

function quoteIdentity(quote) {
  const { createdAt, expiresAt, ...identity } = quotePublicPayload(quote);
  return identity;
}

function publicQuote(quote) {
  const payload = quotePublicPayload(quote);
  [payload.provider, payload.requestedModel].forEach(assertSafeTextValue);
  return {
    id: quote.id,
    digest: quote.digest,
    ...payload,
    confirmedBy: quote.confirmedBy || null,
    confirmedAt: quote.confirmedAt || null,
    consumed: clone(quote.consumed),
    remaining: {
      observation: payload.operations.observation - quote.consumed.observation,
      synthesis: payload.operations.synthesis - quote.consumed.synthesis
    }
  };
}

function publicSynthesisWork(work) {
  return {
    status: work.status,
    observationDigest: work.observationDigest,
    providerContractDigest: work.providerContractDigest,
    attempts: work.attempts,
    failure: work.failure ? sanitizeFailure(work.failure) : null,
    updatedAt: work.updatedAt
  };
}

function publicDecision(decision) {
  if (!plainObject(decision) || !DECISIONS.has(decision.decision)) {
    throw createHttpError(400, "VISUAL_RESEARCH_DECISION_INVALID", "Stored owner decision is invalid");
  }
  const projected = {
    ruleId: text(decision.ruleId),
    decision: decision.decision,
    machineStatement: text(decision.machineStatement),
    ...(decision.editedStatement !== undefined ? { editedStatement: text(decision.editedStatement) } : {}),
    ...(decision.rationale !== undefined ? { rationale: text(decision.rationale) } : {}),
    decidedBy: text(decision.decidedBy),
    decidedAt: text(decision.decidedAt)
  };
  Object.values(projected).filter((value) => typeof value === "string").forEach(assertSafeTextValue);
  return projected;
}

function publicSample(sample) {
  const sampleId = text(sample.sampleId);
  const manifestSampleId = text(sample.manifestSampleId);
  const referenceAssetId = text(sample.referenceAssetId);
  [sampleId, manifestSampleId, referenceAssetId].forEach(assertSafeTextValue);
  let exclusion;
  if (sample.exclusion) {
    exclusion = {
      reason: text(sample.exclusion.reason),
      excludedBy: text(sample.exclusion.excludedBy),
      excludedAt: text(sample.exclusion.excludedAt)
    };
    Object.values(exclusion).forEach(assertSafeTextValue);
  }
  return {
    sampleId,
    manifestSampleId,
    referenceAssetId,
    status: sample.status,
    attempts: sample.attempts,
    ...(sample.failure ? { failure: sanitizeFailure(sample.failure) } : {}),
    ...(sample.observation?.modelMeta ? { modelMeta: clone(sanitizeVisualResearchModelMeta(sample.observation.modelMeta)) } : {}),
    ...(exclusion ? { exclusion } : {})
  };
}

function publicRun(run, { availableTaskScopes = [] } = {}) {
  const current = withDerivedStatus(normalizePersistedProviderContract(run));
  const identifiers = [current.id, current.projectId, current.ownerUserId, current.manifestDigest, current.knowledgeSnapshotId].filter(Boolean).map(text);
  identifiers.forEach(assertSafeTextValue);
  const researchQuestion = text(current.researchQuestion);
  const provider = text(current.model?.provider);
  const requestedModel = text(current.model?.requestedModel);
  [researchQuestion, provider, requestedModel].forEach(assertSafeTextValue);
  const normalizedSynthesis = current.synthesis ? normalizeSynthesis(current.synthesis, current) : null;
  const criticalRuleIds = normalizedSynthesis
    ? normalizedSynthesis.rules.filter(isCriticalResearchRule).map((rule) => rule.ruleId)
    : [];
  const criticalRuleSet = new Set(criticalRuleIds);
  const publicSynthesis = normalizedSynthesis ? {
    ...normalizedSynthesis,
    rules: normalizedSynthesis.rules.map((rule) => ({
      ...rule,
      requiresOwnerDecision: criticalRuleSet.has(rule.ruleId)
    }))
  } : null;
  return {
    id: current.id,
    projectId: current.projectId,
    ownerUserId: current.ownerUserId,
    researchQuestion,
    status: current.status,
    manifestDigest: current.manifestDigest,
    model: { provider, requestedModel },
    approvals: {
      smoke: publicApproval(current.approvals?.smoke),
      remaining: publicApproval(current.approvals?.remaining)
    },
    quotes: (current.quotes || []).map(publicQuote),
    counts: sampleCounts(current),
    denominators: denominators(current),
    samples: current.samples.map(publicSample),
    synthesis: publicSynthesis,
    synthesisWork: publicSynthesisWork(current.synthesisWork),
    criticalRuleIds,
    decisions: (current.decisions || []).map(publicDecision),
    knowledgeSnapshotId: current.knowledgeSnapshotId || null,
    availableTaskScopes: clone(availableTaskScopes),
    createdAt: current.createdAt,
    updatedAt: current.updatedAt
  };
}

function findRun(db, runId) {
  const run = (db.visualResearchRuns || []).find((item) => item.id === text(runId));
  if (!run) throw createHttpError(404, "NOT_FOUND", "Visual research run was not found");
  return normalizePersistedProviderContract(run);
}

function replaceRun(db, nextRun) {
  return {
    ...db,
    visualResearchRuns: (db.visualResearchRuns || []).map((run) => run.id === nextRun.id ? nextRun : run)
  };
}

function projectOwner(project, samples, assets) {
  const explicitOwner = text(project.ownerUserId);
  const ownerIds = samples.map((sample) => text(assets.get(sample.referenceAssetId)?.ownerUserId));
  const owners = new Set(ownerIds);
  if (ownerIds.some((ownerId) => !ownerId)) {
    throw createHttpError(409, "VISUAL_RESEARCH_OWNERSHIP_INCONSISTENT", "Prepared samples must belong to one owner workspace");
  }
  if (owners.size === 1) {
    const assetOwner = [...owners][0];
    if (!explicitOwner || explicitOwner === assetOwner) return explicitOwner || assetOwner;
  }
  throw createHttpError(409, "VISUAL_RESEARCH_OWNERSHIP_INCONSISTENT", "Prepared samples must belong to one owner workspace");
}

function requirePreparedProject(project) {
  const digest = text(project?.preparedManifestDigest) || text(project?.preparedManifest?.payloadDigest);
  if (!project || project.status !== "prepared" || !digest) {
    throw createHttpError(409, "VISUAL_RESEARCH_PROJECT_NOT_READY", "Prepared visual annotation samples are required");
  }
  return digest;
}

function preparedTaskScopes(db, run) {
  const project = (db.visualAnnotationProjects || []).find((item) => item.id === run.projectId);
  const preparedDigest = text(project?.preparedManifestDigest) || text(project?.preparedManifest?.payloadDigest);
  if (project?.status !== "prepared" || preparedDigest !== run.manifestDigest) return [];
  const sampleIds = new Set((run.samples || []).map((sample) => sample.sampleId));
  const scopes = new Map();
  (db.visualAnnotationSamples || []).forEach((sample) => {
    if (sample.projectId !== run.projectId || !sampleIds.has(sample.id)) return;
    const category = text(sample.manifestSample?.normalizedCategory);
    const slotId = text(sample.manifestSample?.slot);
    if (!category || !slotId) return;
    [category, slotId].forEach(assertSafeTextValue);
    scopes.set(`${category}\u0000${slotId}`, { category, slotId });
  });
  return [...scopes.values()].sort((left, right) => left.category.localeCompare(right.category) || left.slotId.localeCompare(right.slotId));
}

function validatePreviewTask(task) {
  const ontology = getOntologyCatalog();
  const keys = plainObject(task) ? Object.keys(task) : [];
  if (keys.length !== 3 || !["taskId", "category", "slotId"].every((key) => keys.includes(key))
    || !text(task.taskId) || text(task.taskId) !== task.taskId
    || !ontology.supportedCategories.includes(task.category) || !ontology.supportedSlots.includes(task.slotId)) {
    throw createHttpError(400, "VISUAL_RESEARCH_CONSTRAINT_TASK_INVALID", "Research constraint task scope is invalid");
  }
  return { taskId: task.taskId, category: task.category, slotId: task.slotId };
}

function createVisualResearchService({
  readDatabase: read = readDatabase,
  updateDatabase: update = updateDatabase,
  createId: id = createId,
  clock = () => new Date(),
  projectService = createVisualAnnotationProjectService({ readDatabase: read, updateDatabase: update }),
  validateObservation = validateVisualResearchObservation,
  resolveVisualResearchProviderContract = resolveProviderContractFromCatalog,
  artifactAuthority
} = {}) {
  let mutationTail = Promise.resolve();

  function mutate(updater) {
    const mutation = mutationTail.then(() => update(updater));
    mutationTail = mutation.catch(() => undefined);
    return mutation;
  }

  async function createRun(input = {}) {
    if (Object.prototype.hasOwnProperty.call(input, "modelConfig") || Object.prototype.hasOwnProperty.call(input, "modelContract")) {
      throw createHttpError(400, "VISUAL_RESEARCH_MODEL_CONFIG_FORBIDDEN", "Visual research provider configuration is server-owned");
    }
    const actor = requireActor(input.actor);
    const projectId = text(input.projectId);
    const researchQuestion = text(input.researchQuestion);
    if (!projectId || !researchQuestion) {
      throw createHttpError(400, "VISUAL_RESEARCH_RUN_INVALID", "Project and research question are required");
    }
    assertSafeTextValue(researchQuestion);
    await projectService.getProjectInternal(projectId);

    let created;
    await mutate((db) => {
      const project = (db.visualAnnotationProjects || []).find((item) => item.id === projectId);
      if (!project) throw createHttpError(404, "NOT_FOUND", "Visual annotation project was not found");
      const manifestDigest = requirePreparedProject(project);
      const samples = (db.visualAnnotationSamples || []).filter((sample) => sample.projectId === projectId);
      if (!samples.length || samples.length > 60) {
        throw createHttpError(409, "VISUAL_RESEARCH_SAMPLE_COUNT_INVALID", "Visual research requires 1 to 60 prepared samples");
      }
      const assets = new Map((db.referenceAssets || []).map((asset) => [asset.id, asset]));
      if (samples.some((sample) => !assets.has(sample.referenceAssetId))) {
        throw createHttpError(409, "VISUAL_RESEARCH_REFERENCE_ASSET_MISSING", "Every prepared sample must retain its reference asset");
      }
      const ownerUserId = projectOwner(project, samples, assets);
      if (actor.role !== "admin" && actor.id !== ownerUserId) {
        throw createHttpError(403, "VISUAL_RESEARCH_FORBIDDEN", "Visual research access is not allowed");
      }
      const model = modelContract(resolveVisualResearchProviderContract({
        manifestDigest,
        ontologyVersion: VISUAL_ONTOLOGY_VERSION,
        analysisContractVersion: OBSERVATION_SCHEMA_VERSION,
        researchQuestion
      }));
      const active = (db.visualResearchRuns || []).map(normalizePersistedProviderContract).find((run) => run.status !== "published"
        && sameContract(run, projectId, manifestDigest, model));
      if (active) {
        throw createHttpError(409, "VISUAL_RESEARCH_RUN_ACTIVE", "An active visual research run already exists for this manifest and model");
      }
      const now = nowDate(clock).toISOString();
      created = {
        id: id("visual_research_run"),
        projectId,
        ownerUserId,
        researchQuestion,
        status: "awaiting_smoke_approval",
        manifestDigest,
        model,
        approvals: { smoke: null, remaining: null },
        quotes: [],
        samples: samples.map((sample) => ({
          sampleId: sample.id,
          manifestSampleId: sample.sampleId,
          referenceAssetId: sample.referenceAssetId,
          status: "waiting",
          attempts: 0
        })),
        synthesis: null,
        decisions: [],
        createdBy: actor.id,
        createdAt: now,
        updatedAt: now
      };
      created = withDerivedStatus(created);
      return { ...db, visualResearchRuns: [created, ...(db.visualResearchRuns || [])] };
    });
    return publicRun(created);
  }

  function approvalFor(quote, actor, now) {
    return {
      approvedBy: actor.id,
      approvedAt: now,
      provider: quote.provider,
      requestedModel: quote.requestedModel,
      imageCount: quote.operations.observation,
      estimatedCalls: quote.maximumProviderRequests,
      estimatedCostCny: quote.maximumEstimatedCostCny
    };
  }

  function expectedQuote(run, { phase, sampleId } = {}) {
    if (phase === "smoke") {
      if (run.approvals?.smoke) throw createHttpError(409, "VISUAL_RESEARCH_PHASE_ALREADY_APPROVED", "The smoke phase is already approved");
      if (!run.samples.length) throw createHttpError(409, "VISUAL_RESEARCH_PROJECT_NOT_READY", "Prepared samples are required");
    } else if (phase === "completion") {
      if (!run.approvals?.smoke || run.samples[0]?.status !== "ready") {
        throw createHttpError(409, "VISUAL_RESEARCH_SMOKE_NOT_READY", "The smoke observation must be ready before quoting completion");
      }
      if (run.approvals?.remaining) throw createHttpError(409, "VISUAL_RESEARCH_PHASE_ALREADY_APPROVED", "The completion phase is already approved");
    } else if (phase === "observation_retry") {
      const sample = run.samples.find((item) => item.sampleId === text(sampleId));
      if (!sample) throw createHttpError(404, "NOT_FOUND", "Visual research sample was not found");
      if (sample.status !== "failed") {
        throw createHttpError(409, "VISUAL_RESEARCH_SAMPLE_NOT_FAILED", "Only a failed observation can be retried");
      }
    } else if (phase === "synthesis_retry") {
      const work = normalizedSynthesisWork(run);
      const retryableFailure = work.status === "failed" && work.failure?.retryable === true;
      const evidenceChangedAfterAttempt = work.status === "waiting_approval" && work.attempts > 0 && terminalEvidence(run);
      if (!retryableFailure && !evidenceChangedAfterAttempt) {
        throw createHttpError(409, "VISUAL_RESEARCH_SYNTHESIS_NOT_FAILED", "Only failed synthesis can be retried");
      }
    } else {
      throw createHttpError(400, "VISUAL_RESEARCH_QUOTE_PHASE_INVALID", "Visual research quote phase is invalid");
    }
  }

  function confirmedQuote(run, { phase, sampleId, quoteDigest: expectedDigest, actor, now }) {
    assertOwnerAction(run, actor);
    const quote = (run.quotes || []).find((item) => item.digest === text(expectedDigest)
      && item.phase === phase && (item.sampleId || null) === (sampleId || null));
    if (!quote || !isExecutableVisualResearchQuote(quote, run)
      || quote.observationDigest !== visualResearchObservationDigest(run)) {
      throw createHttpError(409, "VISUAL_RESEARCH_QUOTE_STALE", "The visual research quote is stale");
    }
    if (!quote.confirmedAt && quote.expiresAt <= now) {
      throw createHttpError(409, "VISUAL_RESEARCH_QUOTE_EXPIRED", "The visual research quote expired");
    }
    if (quote.confirmedAt && quote.confirmedBy !== actor.id) {
      throw createHttpError(409, "VISUAL_RESEARCH_QUOTE_STALE", "The visual research quote is stale");
    }
    return quote;
  }

  function idempotentConfirmedQuote(run, { phase, quoteDigest: expectedDigest, actor }) {
    assertOwnerAction(run, actor);
    const quote = (run.quotes || []).find((item) => item.digest === text(expectedDigest) && item.phase === phase);
    if (!quote || !quote.confirmedAt || quote.confirmedBy !== actor.id || !isExecutableVisualResearchQuote(quote, run)) {
      throw createHttpError(409, "VISUAL_RESEARCH_QUOTE_STALE", "The visual research quote is stale");
    }
    return quote;
  }

  function confirmStoredQuote(run, quote, actor, now) {
    if (quote.confirmedAt) return { run, quote };
    const confirmed = { ...quote, confirmedBy: actor.id, confirmedAt: now };
    return {
      quote: confirmed,
      run: { ...run, quotes: (run.quotes || []).map((item) => item.id === confirmed.id ? confirmed : item) }
    };
  }

  async function getOperationQuote({ runId, phase, sampleId, actor } = {}) {
    await expireStaleClaims({ runId });
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertAccess(run, actor);
      assertMutable(run);
      expectedQuote(run, { phase, sampleId });
      const observationDigest = visualResearchObservationDigest(run);
      const payload = createVisualResearchQuote({ run, phase, sampleId: text(sampleId) || null, clock });
      const equivalent = (run.quotes || []).find((quote) => !quote.confirmedAt && quote.expiresAt > payload.createdAt
        && isExecutableVisualResearchQuote(quote, run)
        && quote.observationDigest === observationDigest
        && contentDigest(quoteIdentity(quote)) === contentDigest(quoteIdentity(payload)));
      if (equivalent) {
        result = equivalent;
        return db;
      }
      const quoteId = id("visual_research_quote");
      result = {
        id: quoteId,
        ...payload,
        digest: quoteDigest(payload, quoteId),
        observationDigest,
        confirmedBy: null,
        confirmedAt: null,
        consumed: { observation: 0, synthesis: 0 }
      };
      return replaceRun(db, { ...run, quotes: [...(run.quotes || []), result], updatedAt: payload.createdAt });
    });
    return publicQuote(result);
  }

  async function approveSmoke({ runId, confirm, quoteDigest: expectedDigest, actor } = {}) {
    confirmationRequired(confirm);
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertOwnerAction(run, actor);
      const now = nowDate(clock).toISOString();
      if (run.approvals.smoke) {
        if (run.approvals.smoke.quoteDigest !== text(expectedDigest)) throw createHttpError(409, "VISUAL_RESEARCH_QUOTE_STALE", "The visual research quote is stale");
        idempotentConfirmedQuote(run, { phase: "smoke", quoteDigest: expectedDigest, actor });
        result = run;
        return db;
      }
      const quote = confirmedQuote(run, { phase: "smoke", sampleId: null, quoteDigest: expectedDigest, actor, now });
      if (!run.samples.length) throw createHttpError(409, "VISUAL_RESEARCH_PROJECT_NOT_READY", "Prepared samples are required");
      const confirmed = confirmStoredQuote(run, quote, actor, now);
      const samples = run.samples.map((sample, index) => index === 0 ? { ...sample, status: "pending" } : sample);
      result = withDerivedStatus({
        ...confirmed.run,
        approvals: { ...run.approvals, smoke: { ...approvalFor(confirmed.quote, actor, now), quoteDigest: confirmed.quote.digest } },
        samples,
        updatedAt: now
      });
      return replaceRun(db, result);
    });
    return publicRun(result);
  }

  async function approveRemaining({ runId, confirm, quoteDigest: expectedDigest, actor } = {}) {
    confirmationRequired(confirm);
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertOwnerAction(run, actor);
      const now = nowDate(clock).toISOString();
      if (run.approvals.remaining) {
        if (run.approvals.remaining.quoteDigest !== text(expectedDigest)) throw createHttpError(409, "VISUAL_RESEARCH_QUOTE_STALE", "The visual research quote is stale");
        idempotentConfirmedQuote(run, { phase: "completion", quoteDigest: expectedDigest, actor });
        result = run;
        return db;
      }
      const quote = confirmedQuote(run, { phase: "completion", sampleId: null, quoteDigest: expectedDigest, actor, now });
      if (!run.approvals.smoke || run.samples[0]?.status !== "ready") {
        throw createHttpError(409, "VISUAL_RESEARCH_SMOKE_NOT_READY", "The smoke observation must be ready before approving remaining calls");
      }
      const confirmed = confirmStoredQuote(run, quote, actor, now);
      const samples = run.samples.map((sample, index) => index > 0 && sample.status === "waiting"
        ? { ...sample, status: "pending" } : sample);
      result = withDerivedStatus({
        ...confirmed.run,
        approvals: { ...run.approvals, remaining: { ...approvalFor(confirmed.quote, actor, now), quoteDigest: confirmed.quote.digest } },
        samples,
        updatedAt: now
      });
      return replaceRun(db, result);
    });
    return publicRun(result);
  }

  async function claimNextObservation(runId) {
    let claimed = null;
    await mutate((db) => {
      const run = findRun(db, runId);
      const now = nowDate(clock);
      const nowIso = now.toISOString();
      let quoteIndex = -1;
      const index = run.samples.findIndex((sample, sampleIndex) => {
        if (sample.status !== "pending") return false;
        const phase = sample.quotePhase || (sampleIndex === 0 ? "smoke" : "completion");
        const sampleId = phase === "observation_retry" ? sample.sampleId : null;
        quoteIndex = (run.quotes || []).findIndex((quote) => quote.confirmedAt
          && quote.phase === phase && (quote.sampleId || null) === sampleId
          && isExecutableVisualResearchQuote(quote, run)
          && Number.isInteger(quote.consumed?.observation) && quote.consumed.observation >= 0
          && quote.consumed.observation < quote.operations.observation);
        return quoteIndex >= 0;
      });
      if (index < 0) return db;
      const sample = run.samples[index];
      const quote = run.quotes[quoteIndex];
      const phase = quote.phase;
      const claimId = id("visual_research_claim");
      const leaseExpiresAt = new Date(now.getTime() + CLAIM_LEASE_MS).toISOString();
      const nextSample = {
        ...sample,
        status: "running",
        attempts: sample.attempts + 1,
        claim: { claimId, claimedAt: nowIso, leaseExpiresAt }
      };
      const samples = [...run.samples];
      samples[index] = nextSample;
      const quotes = [...run.quotes];
      quotes[quoteIndex] = {
        ...quote,
        consumed: { ...quote.consumed, observation: quote.consumed.observation + 1 }
      };
      const nextRun = withDerivedStatus({ ...run, samples, quotes, updatedAt: nowIso });
      claimed = {
        runId: run.id,
        sampleId: sample.sampleId,
        manifestSampleId: sample.manifestSampleId,
        referenceAssetId: sample.referenceAssetId,
        context: annotationContext((db.visualAnnotationSamples || []).find((item) => item.id === sample.sampleId) || {}),
        claimId,
        claimedAt: nowIso,
        leaseExpiresAt,
        attempt: nextSample.attempts,
        phase,
        approval: {
          provider: quote.provider,
          requestedModel: quote.requestedModel,
          approvedAt: quote.confirmedAt,
          quoteDigest: quote.digest,
          providerContractDigest: quote.providerContractDigest
        }
      };
      return replaceRun(db, nextRun);
    });
    return claimed;
  }

  function claimedSample(run, input, now) {
    const index = run.samples.findIndex((sample) => sample.sampleId === text(input.sampleId));
    const sample = run.samples[index];
    if (index < 0) throw createHttpError(404, "NOT_FOUND", "Visual research sample was not found");
    if (sample.status !== "running" || sample.claim?.claimId !== text(input.claimId)
      || text(sample.claim?.leaseExpiresAt) <= now) {
      throw createHttpError(409, "VISUAL_RESEARCH_CLAIM_STALE", "The visual research observation claim is stale");
    }
    return { index, sample };
  }

  async function completeObservation(input = {}) {
    let result;
    await mutate((db) => {
      const run = findRun(db, input.runId);
      assertMutable(run);
      const now = nowDate(clock).toISOString();
      const { index, sample } = claimedSample(run, input, now);
      const sourceSample = (db.visualAnnotationSamples || []).find((item) => item.id === sample.sampleId);
      if (!sourceSample) throw createHttpError(409, "VISUAL_RESEARCH_PROJECT_NOT_READY", "Prepared sample context is unavailable");
      const observation = validateObservation(input.observation, {
        sampleId: sample.sampleId,
        context: annotationContext(sourceSample)
      });
      const { claim, failure, exclusion, quotePhase, ...base } = sample;
      const samples = [...run.samples];
      samples[index] = { ...base, status: "ready", observation: clone(observation) };
      result = withDerivedStatus({ ...run, samples, updatedAt: now });
      return replaceRun(db, result);
    });
    return clone(result.samples.find((sample) => sample.sampleId === text(input.sampleId)));
  }

  async function failObservation(input = {}) {
    let result;
    await mutate((db) => {
      const run = findRun(db, input.runId);
      assertMutable(run);
      const now = nowDate(clock).toISOString();
      const { index, sample } = claimedSample(run, input, now);
      const { claim, observation, exclusion, quotePhase, ...base } = sample;
      const samples = [...run.samples];
      samples[index] = { ...base, status: "failed", failure: sanitizeFailure(input.failure) };
      result = withDerivedStatus({ ...run, samples, updatedAt: now });
      return replaceRun(db, result);
    });
    return clone(result.samples.find((sample) => sample.sampleId === text(input.sampleId)));
  }

  async function retryObservation({ runId, sampleId, confirm, quoteDigest: expectedDigest, actor } = {}) {
    confirmationRequired(confirm);
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertOwnerAction(run, actor);
      assertMutable(run);
      const index = run.samples.findIndex((sample) => sample.sampleId === text(sampleId));
      const sample = run.samples[index];
      if (!sample) throw createHttpError(404, "NOT_FOUND", "Visual research sample was not found");
      if (sample.status !== "failed") {
        throw createHttpError(409, "VISUAL_RESEARCH_SAMPLE_NOT_FAILED", "Only a failed observation can be retried");
      }
      const now = nowDate(clock).toISOString();
      const quote = confirmedQuote(run, {
        phase: "observation_retry", sampleId: sample.sampleId, quoteDigest: expectedDigest, actor, now
      });
      const confirmed = confirmStoredQuote(run, quote, actor, now);
      const { failure, claim, observation, exclusion, quotePhase, ...base } = sample;
      const samples = [...run.samples];
      samples[index] = { ...base, status: "pending", quotePhase: "observation_retry" };
      result = withDerivedStatus({ ...confirmed.run, samples, synthesis: null, decisions: [], updatedAt: now });
      return replaceRun(db, result);
    });
    return publicRun(result);
  }

  async function excludeObservation({ runId, sampleId, reason, actor } = {}) {
    assertSafeTextValue(reason);
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertAccess(run, actor);
      assertMutable(run);
      const index = run.samples.findIndex((sample) => sample.sampleId === text(sampleId));
      const sample = run.samples[index];
      if (!sample) throw createHttpError(404, "NOT_FOUND", "Visual research sample was not found");
      if (sample.status === "excluded") { result = run; return db; }
      if (sample.status !== "failed") {
        throw createHttpError(409, "VISUAL_RESEARCH_SAMPLE_NOT_FAILED", "Only a failed observation can be excluded");
      }
      const { claim, failure, observation, quotePhase, ...base } = sample;
      const now = nowDate(clock).toISOString();
      const samples = [...run.samples];
      samples[index] = {
        ...base,
        status: "excluded",
        exclusion: { reason: text(reason) || "Excluded by owner", excludedBy: actor.id, excludedAt: now }
      };
      result = withDerivedStatus({ ...run, samples, synthesis: null, decisions: [], updatedAt: now });
      return replaceRun(db, result);
    });
    return publicRun(result);
  }

  function synthesisClaim(run, input, now) {
    const work = normalizedSynthesisWork(run);
    if (work.status !== "running" || work.claim?.claimId !== text(input.claimId)
      || work.observationDigest !== text(input.expectedObservationDigest)
      || work.observationDigest !== visualResearchObservationDigest(run)
      || work.providerContractDigest !== text(run.model?.contractDigest)
      || text(work.claim?.leaseExpiresAt) <= now) {
      throw createHttpError(409, "VISUAL_RESEARCH_SYNTHESIS_CLAIM_STALE", "The visual research synthesis claim is stale");
    }
    return work;
  }

  async function claimSynthesis(runId) {
    let claimed = null;
    await mutate((db) => {
      const storedRun = findRun(db, runId);
      const run = withNormalizedSynthesisWork(storedRun);
      if (run.status === "published" || run.synthesis || !terminalEvidence(run)) return db;
      const now = nowDate(clock);
      const nowIso = now.toISOString();
      const work = run.synthesisWork;
      if (work.status === "failed" || work.status === "running") return db;
      const quoteIndex = (run.quotes || []).findIndex((quote) => quote.confirmedAt
        && isExecutableVisualResearchQuote(quote, run)
        && Number.isInteger(quote.consumed?.synthesis) && quote.consumed.synthesis >= 0
        && quote.consumed.synthesis < quote.operations.synthesis);
      if (quoteIndex < 0) return db;
      const quote = run.quotes[quoteIndex];
      const quotes = [...run.quotes];
      quotes[quoteIndex] = {
        ...quote,
        consumed: { ...quote.consumed, synthesis: quote.consumed.synthesis + 1 }
      };
      const claimId = id("visual_research_synthesis_claim");
      const leaseExpiresAt = new Date(now.getTime() + CLAIM_LEASE_MS).toISOString();
      const synthesisWork = {
        status: "running",
        observationDigest: visualResearchObservationDigest(run),
        providerContractDigest: run.model.contractDigest,
        attempts: work.attempts + 1,
        failure: null,
        claim: { claimId, claimedAt: nowIso, leaseExpiresAt },
        updatedAt: nowIso
      };
      const nextRun = withDerivedStatus({ ...run, quotes, synthesisWork, updatedAt: nowIso });
      claimed = {
        run: clone(nextRun),
        claimId,
        observationDigest: synthesisWork.observationDigest,
        providerContractDigest: synthesisWork.providerContractDigest,
        claimedAt: nowIso,
        leaseExpiresAt,
        attempt: synthesisWork.attempts
      };
      return replaceRun(db, nextRun);
    });
    return claimed;
  }

  async function completeSynthesis(input = {}) {
    let result;
    await mutate((db) => {
      const run = findRun(db, input.runId);
      assertMutable(run);
      const now = nowDate(clock).toISOString();
      const work = synthesisClaim(run, input, now);
      const synthesis = normalizeSynthesis(input.synthesis, run);
      const synthesisWork = {
        ...work,
        status: "ready",
        failure: null,
        claim: null,
        updatedAt: now
      };
      result = withDerivedStatus({ ...run, synthesis, synthesisWork, decisions: [], updatedAt: now });
      return replaceRun(db, result);
    });
    return clone(result.synthesis);
  }

  async function failSynthesis(input = {}) {
    let result;
    await mutate((db) => {
      const run = findRun(db, input.runId);
      assertMutable(run);
      const now = nowDate(clock).toISOString();
      const work = synthesisClaim(run, input, now);
      const synthesisWork = {
        ...work,
        status: "failed",
        failure: sanitizeFailure(input.failure),
        claim: null,
        updatedAt: now
      };
      result = withDerivedStatus({ ...run, synthesis: null, synthesisWork, decisions: [], updatedAt: now });
      return replaceRun(db, result);
    });
    return publicSynthesisWork(result.synthesisWork);
  }

  async function retrySynthesis({ runId, confirm, quoteDigest: expectedDigest, actor } = {}) {
    confirmationRequired(confirm);
    let result;
    await mutate((db) => {
      const storedRun = findRun(db, runId);
      assertOwnerAction(storedRun, actor);
      assertMutable(storedRun);
      const run = withNormalizedSynthesisWork(storedRun);
      const work = run.synthesisWork;
      const retryableFailure = work.status === "failed" && work.failure?.retryable === true;
      const evidenceChangedAfterAttempt = work.status === "waiting_approval" && work.attempts > 0 && terminalEvidence(run);
      if (!retryableFailure && !evidenceChangedAfterAttempt) {
        throw createHttpError(409, "VISUAL_RESEARCH_SYNTHESIS_NOT_RETRYABLE", "Visual research synthesis is not retryable");
      }
      const now = nowDate(clock).toISOString();
      const quote = confirmedQuote(run, {
        phase: "synthesis_retry", sampleId: null, quoteDigest: expectedDigest, actor, now
      });
      const confirmed = confirmStoredQuote(run, quote, actor, now);
      const synthesisWork = {
        status: "pending",
        observationDigest: visualResearchObservationDigest(run),
        providerContractDigest: run.model.contractDigest,
        attempts: work.attempts,
        failure: null,
        claim: null,
        updatedAt: now
      };
      result = withDerivedStatus({ ...confirmed.run, synthesis: null, synthesisWork, decisions: [], updatedAt: now });
      return replaceRun(db, result);
    });
    return publicRun(result);
  }

  async function expireStaleClaims({ runId } = {}) {
    const targetRunId = text(runId);
    let expiredObservationCount = 0;
    let expiredSynthesisCount = 0;
    await mutate((db) => {
      const now = nowDate(clock).toISOString();
      if (targetRunId) findRun(db, targetRunId);
      const visualResearchRuns = (db.visualResearchRuns || []).map((storedRun) => {
        if (targetRunId && storedRun.id !== targetRunId) return storedRun;
        const run = normalizePersistedProviderContract(storedRun);
        if (run.status === "published") return storedRun;
        let changed = false;
        const samples = (run.samples || []).map((sample) => {
          if (sample.status !== "running" || !text(sample.claim?.leaseExpiresAt) || text(sample.claim.leaseExpiresAt) > now) return sample;
          const { claim, ...base } = sample;
          expiredObservationCount += 1;
          changed = true;
          return { ...base, status: "failed", failure: { category: "timeout", retryable: true } };
        });
        let synthesisWork = run.synthesisWork;
        if (synthesisWork?.status === "running" && text(synthesisWork.claim?.leaseExpiresAt)
          && text(synthesisWork.claim.leaseExpiresAt) <= now) {
          synthesisWork = {
            ...synthesisWork,
            status: "failed",
            failure: { category: "timeout", retryable: true },
            claim: null,
            updatedAt: now
          };
          expiredSynthesisCount += 1;
          changed = true;
        }
        if (!changed) return storedRun;
        return withDerivedStatus({ ...run, samples, synthesisWork, updatedAt: now });
      });
      return { ...db, visualResearchRuns };
    });
    return { expiredObservationCount, expiredSynthesisCount };
  }

  async function recordRuleDecision({ runId, ruleId, decision, editedStatement, rationale, actor } = {}) {
    assertSafeTextValue(editedStatement);
    assertSafeTextValue(rationale);
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertOwnerAction(run, actor);
      if (run.status === "published") throw createHttpError(409, "VISUAL_RESEARCH_PUBLISHED_IMMUTABLE", "Published decisions are immutable");
      const rule = (run.synthesis?.rules || []).find((item) => item.ruleId === text(ruleId));
      if (!rule) throw createHttpError(404, "NOT_FOUND", "Visual research rule was not found");
      if (!DECISIONS.has(decision) || (decision === "edited" && !text(editedStatement))) {
        throw createHttpError(400, "VISUAL_RESEARCH_DECISION_INVALID", "A valid owner rule decision is required");
      }
      const ownerStatement = decision === "edited"
        ? validateVisualResearchText(editedStatement, "Edited rule statement")
        : null;
      const now = nowDate(clock).toISOString();
      const recorded = {
        ruleId: rule.ruleId,
        decision,
        machineStatement: text(rule.statement),
        ...(decision === "edited" ? { editedStatement: ownerStatement } : {}),
        ...(text(rationale) ? { rationale: text(rationale) } : {}),
        decidedBy: actor.id,
        decidedAt: now
      };
      const decisions = [...(run.decisions || []).filter((item) => item.ruleId !== rule.ruleId), recorded];
      result = withDerivedStatus({ ...run, decisions, updatedAt: now });
      return replaceRun(db, result);
    });
    return publicRun(result);
  }

  async function publishKnowledge({ runId, actor } = {}) {
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertOwnerAction(run, actor);
      if (run.status === "published") {
        result = (db.visualResearchKnowledgeSnapshots || []).find((artifact) => artifact.payloadDigest === run.knowledgeSnapshotId);
        if (!result) throw createHttpError(409, "VISUAL_RESEARCH_KNOWLEDGE_NOT_READY", "Published visual research knowledge is unavailable");
        return db;
      }
      if (!run.synthesis) {
        throw createHttpError(409, "VISUAL_RESEARCH_KNOWLEDGE_NOT_READY", "A synthesized knowledge snapshot is required");
      }
      if (run.samples.some((sample) => !["ready", "excluded"].includes(sample.status))) {
        throw createHttpError(409, "VISUAL_RESEARCH_OBSERVATIONS_INCOMPLETE", "Failed observations must be retried or explicitly excluded before publication");
      }
      const now = nowDate(clock).toISOString();
      const authority = artifactAuthority || createArtifactAuthorityFromEnv(process.env);
      const knowledgeArtifact = createVisualResearchKnowledgeArtifact({
        run,
        actor,
        authority,
        signedAt: now,
        observationBatchDigest: visualResearchObservationDigest(run)
      });
      result = knowledgeArtifact;
      const publishedRun = { ...run, status: "published", knowledgeSnapshotId: knowledgeArtifact.payloadDigest, publishedAt: now, updatedAt: now };
      return {
        ...replaceRun(db, publishedRun),
        visualResearchKnowledgeSnapshots: [knowledgeArtifact, ...(db.visualResearchKnowledgeSnapshots || [])]
      };
    });
    return result;
  }

  async function compileConstraintPreview({ runId, task, actor } = {}) {
    const db = await read();
    const run = findRun(db, runId);
    assertAccess(run, actor);
    if (run.status !== "published" || !text(run.knowledgeSnapshotId)) {
      throw createHttpError(409, "VISUAL_RESEARCH_NOT_PUBLISHED", "Published visual research knowledge is required");
    }
    const knowledgeArtifact = (db.visualResearchKnowledgeSnapshots || [])
      .find((artifact) => artifact.payloadDigest === run.knowledgeSnapshotId);
    if (!knowledgeArtifact) {
      throw createHttpError(409, "VISUAL_RESEARCH_KNOWLEDGE_NOT_READY", "Published visual research knowledge is unavailable");
    }
    const authority = artifactAuthority || createArtifactAuthorityFromEnv(process.env);
    const knowledge = validateVisualResearchKnowledge(knowledgeArtifact, authority);
    if (knowledge.runId !== run.id || knowledge.projectId !== run.projectId || knowledge.ownerId !== run.ownerUserId) {
      throw createHttpError(409, "VISUAL_RESEARCH_KNOWLEDGE_MISMATCH", "Published visual research knowledge does not match the run");
    }
    const safeTask = validatePreviewTask(task);
    const scopes = preparedTaskScopes(db, run);
    if (!scopes.length) {
      throw createHttpError(409, "VISUAL_RESEARCH_PREPARED_MANIFEST_UNAVAILABLE", "The prepared manifest bound to this run is unavailable");
    }
    if (!scopes.some((scope) => scope.category === safeTask.category && scope.slotId === safeTask.slotId)) {
      throw createHttpError(409, "VISUAL_RESEARCH_TASK_SCOPE_UNAVAILABLE", "The requested task scope is not in the prepared manifest");
    }
    const packArtifact = compileResearchConstraintPack({ knowledgeArtifact, task: safeTask, authority });
    const payload = validateResearchConstraintPack(packArtifact, { knowledgeArtifact, task: safeTask }, authority);
    const sections = SECTION_KEYS.map((name) => ({
      name,
      count: payload[name].length,
      rules: payload[name].map(({ code, text: ruleText }) => ({ code, text: ruleText }))
    }));
    return {
      packDigest: packArtifact.payloadDigest,
      task: clone(safeTask),
      sections,
      includedRuleIds: sections.flatMap((section) => section.rules.map(({ code }) => code)),
      manualReviewTriggers: sections.find(({ name }) => name === "manualReviewTriggers").rules,
      generationApprovalRequired: true
    };
  }

  async function getRunInternal(runId) {
    return clone(withDerivedStatus(findRun(await read(), runId)));
  }

  async function getRunPublic(runId, actor) {
    const db = await read();
    const run = findRun(db, runId);
    assertAccess(run, actor);
    return publicRun(run, { availableTaskScopes: preparedTaskScopes(db, run) });
  }

  return {
    createRun,
    getOperationQuote,
    approveSmoke,
    approveRemaining,
    claimNextObservation,
    completeObservation,
    failObservation,
    retryObservation,
    excludeObservation,
    claimSynthesis,
    completeSynthesis,
    failSynthesis,
    retrySynthesis,
    expireStaleClaims,
    recordRuleDecision,
    publishKnowledge,
    compileConstraintPreview,
    getRunInternal,
    getRunPublic
  };
}

module.exports = { CLAIM_LEASE_MS, createVisualResearchService, visualResearchObservationDigest };
