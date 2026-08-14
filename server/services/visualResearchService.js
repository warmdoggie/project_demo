const { readDatabase, updateDatabase } = require("../repositories/storageRepository");
const { createId } = require("../utils/ids");
const { createHttpError } = require("../utils/errors");
const { sanitizeVisualResearchModelMeta, validateVisualResearchObservation } = require("../visualResearch/observationSchema");
const { createVisualAnnotationProjectService } = require("./visualAnnotationProjectService");

const CLAIM_LEASE_MS = 5 * 60 * 1000;
const DECISIONS = new Set(["accepted", "edited", "rejected", "uncertain"]);
const SAFE_FAILURE_CATEGORIES = new Set([
  "authentication", "configuration", "invalid_request", "invalid_response", "network",
  "not_found", "provider", "rate_limit", "timeout", "unavailable", "unknown"
]);
const PRIVATE_LOCATION = /(?:\b(?:https?|file):\/\/|\b[A-Za-z]:[\\/]|(?:^|\s)\/[\w.-]+)/i;
const RESTRICTED_CREDENTIAL_VALUE = /\bauthorization\s*:\s*bearer\b|\bbearer\s+[A-Za-z0-9._~+\/-]{4,}/i;
const UNSUPPORTED_CAUSALITY = /\b(?:causes?|drives?|increases?|improves?|boosts?|raises?|makes?)\b.{0,60}\b(?:conversion|ctr|click(?:-| )?through|gmv|sales|revenue|buy|purchase)\b|\bleads?\s+to\s+(?:(?:higher|increased|more)\s+)?(?:conversion|ctr|click(?:-| )?through|gmv|sales|revenue|purchases?)\b|\bwill\s+sell\s+(?:better|more)\b|\b(?:conversion|ctr|click(?:-| )?through|gmv|sales|revenue)\b.{0,60}\b(?:increases?|improves?|boosts?|raises?)\b|(?:这种|该|此)?(?:构图|布局|图像|图片|设计).{0,30}(?:会|将|能够|可以)?(?:提高|提升|增加|促进|带来).{0,20}(?:转化率|点击率|销量|销售额|成交率|营收|购买率)|(?:转化率|点击率|销量|销售额|成交率|营收|购买率).{0,30}(?:提高|提升|增加|改善|增长)/i;

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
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

function modelContract(input, project) {
  const source = input?.modelConfig || input?.modelContract || project?.visualResearchModel || {};
  const provider = text(source.provider) || "mock";
  const requestedModel = text(source.requestedModel) || text(source.model) || "visual-research-mock-v1";
  const unitCost = Number(source.estimatedCostPerCallCny);
  assertSafeTextValue(provider);
  assertSafeTextValue(requestedModel);
  return {
    provider,
    requestedModel,
    estimatedCostPerCallCny: Number.isFinite(unitCost) && unitCost >= 0 ? unitCost : 0
  };
}

function sameContract(run, projectId, manifestDigest, model) {
  return run.projectId === projectId
    && run.manifestDigest === manifestDigest
    && run.model?.provider === model.provider
    && run.model?.requestedModel === model.requestedModel;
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

function synthesisInvalid(message) {
  throw createHttpError(400, "VISUAL_RESEARCH_SYNTHESIS_INVALID", message);
}

function allowedShape(value, allowed, required, label) {
  if (!plainObject(value)
    || Object.keys(value).some((key) => !allowed.includes(key))
    || required.some((key) => !Object.prototype.hasOwnProperty.call(value, key))) {
    synthesisInvalid(`${label} has an invalid shape`);
  }
}

function safeSynthesisText(value, label) {
  const normalized = text(value);
  if (!normalized || UNSUPPORTED_CAUSALITY.test(normalized)) synthesisInvalid(`${label} is invalid or makes an unsupported causal claim`);
  assertSafeTextValue(normalized);
  return normalized;
}

function safeStringList(value, label) {
  if (!Array.isArray(value) || value.some((item) => !text(item))) synthesisInvalid(`${label} must be a string array`);
  const normalized = value.map(text);
  if (new Set(normalized).size !== normalized.length) synthesisInvalid(`${label} must not contain duplicates`);
  normalized.forEach((item) => assertSafeTextValue(item));
  return normalized;
}

function normalizeEvidence(value, run, label) {
  if (!Array.isArray(value)) synthesisInvalid(`${label} must be an evidence array`);
  return value.map((citation) => {
    allowedShape(citation, ["sampleId", "fieldIds"], ["sampleId", "fieldIds"], label);
    const sampleId = text(citation.sampleId);
    const sample = run.samples.find((item) => item.sampleId === sampleId && item.status === "ready" && item.observation);
    const fieldIds = safeStringList(citation.fieldIds, `${label} field IDs`);
    const observedFields = new Set((sample?.observation?.values || []).map((field) => field.fieldId));
    if (!sample || !fieldIds.length || fieldIds.some((fieldId) => !observedFields.has(fieldId))) {
      synthesisInvalid(`${label} must cite ready observations and observed fields`);
    }
    return { sampleId, fieldIds };
  });
}

function normalizeSynthesis(input, run) {
  allowedShape(input, ["schemaVersion", "summary", "clusters", "outliers", "rules", "denominators"], ["schemaVersion", "summary", "rules"], "Synthesis");
  if (input.schemaVersion !== "visual-research-synthesis-v1" || !Array.isArray(input.rules)) {
    synthesisInvalid("Synthesis version and rules are invalid");
  }
  const rules = input.rules.map((rule) => {
    allowedShape(rule, [
      "ruleId", "section", "statement", "appliesTo", "supportingEvidence", "contradictingEvidence",
      "confidence", "evidenceStrength", "rationale"
    ], ["ruleId", "statement", "supportingEvidence"], "Synthesis rule");
    const normalized = {
      ruleId: safeSynthesisText(rule.ruleId, "Rule ID"),
      statement: safeSynthesisText(rule.statement, "Rule statement"),
      supportingEvidence: normalizeEvidence(rule.supportingEvidence, run, "Supporting evidence")
    };
    if (!normalized.supportingEvidence.length) synthesisInvalid("Every rule requires supporting evidence");
    if (rule.section !== undefined) normalized.section = safeSynthesisText(rule.section, "Rule section");
    if (rule.appliesTo !== undefined) {
      allowedShape(rule.appliesTo, ["categories", "slots"], ["categories", "slots"], "Rule applicability");
      normalized.appliesTo = {
        categories: safeStringList(rule.appliesTo.categories, "Rule categories"),
        slots: safeStringList(rule.appliesTo.slots, "Rule slots")
      };
    }
    if (rule.contradictingEvidence !== undefined) {
      normalized.contradictingEvidence = normalizeEvidence(rule.contradictingEvidence, run, "Contradicting evidence");
    }
    if (rule.confidence !== undefined) {
      if (!Number.isFinite(rule.confidence) || rule.confidence < 0 || rule.confidence > 1) synthesisInvalid("Rule confidence is invalid");
      normalized.confidence = rule.confidence;
    }
    if (rule.evidenceStrength !== undefined) normalized.evidenceStrength = safeSynthesisText(rule.evidenceStrength, "Evidence strength");
    if (rule.rationale !== undefined) normalized.rationale = safeSynthesisText(rule.rationale, "Rule rationale");
    return normalized;
  });
  if (new Set(rules.map((rule) => rule.ruleId)).size !== rules.length) synthesisInvalid("Rule IDs must be unique");

  const normalized = {
    schemaVersion: "visual-research-synthesis-v1",
    summary: safeSynthesisText(input.summary, "Synthesis summary"),
    rules
  };
  if (input.clusters !== undefined) {
    if (!Array.isArray(input.clusters)) synthesisInvalid("Clusters must be an array");
    normalized.clusters = input.clusters.map((cluster) => {
      allowedShape(cluster, ["id", "label", "sampleIds"], ["id", "label", "sampleIds"], "Synthesis cluster");
      const sampleIds = safeStringList(cluster.sampleIds, "Cluster sample IDs");
      if (sampleIds.some((sampleId) => !run.samples.some((sample) => sample.sampleId === sampleId))) synthesisInvalid("Cluster sample IDs are unknown");
      return { id: safeSynthesisText(cluster.id, "Cluster ID"), label: safeSynthesisText(cluster.label, "Cluster label"), sampleIds };
    });
  }
  if (input.outliers !== undefined) {
    if (!Array.isArray(input.outliers)) synthesisInvalid("Outliers must be an array");
    normalized.outliers = input.outliers.map((outlier) => {
      allowedShape(outlier, ["sampleId", "note"], ["sampleId", "note"], "Synthesis outlier");
      const sampleId = text(outlier.sampleId);
      if (!run.samples.some((sample) => sample.sampleId === sampleId)) synthesisInvalid("Outlier sample ID is unknown");
      return { sampleId, note: safeSynthesisText(outlier.note, "Outlier note") };
    });
  }
  if (input.denominators !== undefined) {
    const expected = denominators(run);
    allowedShape(input.denominators, Object.keys(expected), Object.keys(expected), "Synthesis denominators");
    if (Object.keys(expected).some((key) => input.denominators[key] !== expected[key])) synthesisInvalid("Synthesis denominators do not match the run");
    normalized.denominators = expected;
  }
  return normalized;
}

function normalizeKnowledgeSnapshot(input, run) {
  const keys = ["schemaVersion", "acceptedRuleIds"];
  if (!plainObject(input) || Object.keys(input).length !== keys.length
    || keys.some((key) => !Object.prototype.hasOwnProperty.call(input, key))
    || input.schemaVersion !== "visual-research-knowledge-snapshot-v1"
    || !Array.isArray(input.acceptedRuleIds)) {
    throw createHttpError(400, "VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Knowledge snapshot has an invalid shape");
  }
  const acceptedRuleIds = input.acceptedRuleIds.map(text);
  if (acceptedRuleIds.some((ruleId) => !ruleId) || new Set(acceptedRuleIds).size !== acceptedRuleIds.length) {
    throw createHttpError(400, "VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Accepted rule IDs are invalid");
  }
  acceptedRuleIds.forEach((ruleId) => assertSafeTextValue(ruleId));
  const rules = new Set((run.synthesis?.rules || []).map((rule) => rule.ruleId));
  const decisions = new Map((run.decisions || []).map((decision) => [decision.ruleId, decision.decision]));
  if (acceptedRuleIds.some((ruleId) => !rules.has(ruleId) || !["accepted", "edited"].includes(decisions.get(ruleId)))) {
    throw createHttpError(400, "VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Accepted rule IDs must reference accepted or edited decisions");
  }
  return { schemaVersion: "visual-research-knowledge-snapshot-v1", acceptedRuleIds };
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
  return "awaiting_synthesis";
}

function withDerivedStatus(run) {
  return { ...run, status: derivedStatus(run) };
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

function publicRun(run) {
  const current = withDerivedStatus(run);
  const identifiers = [current.id, current.projectId, current.ownerUserId, current.manifestDigest, current.knowledgeSnapshotId].filter(Boolean).map(text);
  identifiers.forEach(assertSafeTextValue);
  const researchQuestion = text(current.researchQuestion);
  const provider = text(current.model?.provider);
  const requestedModel = text(current.model?.requestedModel);
  [researchQuestion, provider, requestedModel].forEach(assertSafeTextValue);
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
    counts: sampleCounts(current),
    denominators: denominators(current),
    samples: current.samples.map(publicSample),
    synthesis: current.synthesis ? normalizeSynthesis(current.synthesis, current) : null,
    decisions: (current.decisions || []).map(publicDecision),
    knowledgeSnapshotId: current.knowledgeSnapshotId || null,
    createdAt: current.createdAt,
    updatedAt: current.updatedAt
  };
}

function findRun(db, runId) {
  const run = (db.visualResearchRuns || []).find((item) => item.id === text(runId));
  if (!run) throw createHttpError(404, "NOT_FOUND", "Visual research run was not found");
  return run;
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

function createVisualResearchService({
  readDatabase: read = readDatabase,
  updateDatabase: update = updateDatabase,
  createId: id = createId,
  clock = () => new Date(),
  projectService = createVisualAnnotationProjectService({ readDatabase: read, updateDatabase: update }),
  validateObservation = validateVisualResearchObservation
} = {}) {
  let mutationTail = Promise.resolve();

  function mutate(updater) {
    const mutation = mutationTail.then(() => update(updater));
    mutationTail = mutation.catch(() => undefined);
    return mutation;
  }

  async function createRun(input = {}) {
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
      const model = modelContract(input, project);
      const active = (db.visualResearchRuns || []).find((run) => run.status !== "published"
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
      return { ...db, visualResearchRuns: [created, ...(db.visualResearchRuns || [])] };
    });
    return publicRun(created);
  }

  function approvalFor(run, actor, imageCount, now) {
    return {
      approvedBy: actor.id,
      approvedAt: now,
      provider: run.model.provider,
      requestedModel: run.model.requestedModel,
      imageCount,
      estimatedCalls: imageCount,
      estimatedCostCny: Number((run.model.estimatedCostPerCallCny * imageCount).toFixed(6))
    };
  }

  async function approveSmoke({ runId, confirm, actor } = {}) {
    confirmationRequired(confirm);
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertAccess(run, actor);
      if (run.approvals.smoke) { result = run; return db; }
      if (!run.samples.length) throw createHttpError(409, "VISUAL_RESEARCH_PROJECT_NOT_READY", "Prepared samples are required");
      const now = nowDate(clock).toISOString();
      const samples = run.samples.map((sample, index) => index === 0 ? { ...sample, status: "pending" } : sample);
      result = withDerivedStatus({
        ...run,
        approvals: { ...run.approvals, smoke: approvalFor(run, actor, 1, now) },
        samples,
        updatedAt: now
      });
      return replaceRun(db, result);
    });
    return publicRun(result);
  }

  async function approveRemaining({ runId, confirm, actor } = {}) {
    confirmationRequired(confirm);
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertAccess(run, actor);
      if (run.approvals.remaining) { result = run; return db; }
      if (!run.approvals.smoke || run.samples[0]?.status !== "ready") {
        throw createHttpError(409, "VISUAL_RESEARCH_SMOKE_NOT_READY", "The smoke observation must be ready before approving remaining calls");
      }
      const now = nowDate(clock).toISOString();
      const imageCount = Math.max(0, run.samples.length - 1);
      const samples = run.samples.map((sample, index) => index > 0 && sample.status === "waiting"
        ? { ...sample, status: "pending" } : sample);
      result = withDerivedStatus({
        ...run,
        approvals: { ...run.approvals, remaining: approvalFor(run, actor, imageCount, now) },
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
      const index = run.samples.findIndex((sample) => sample.status === "pending"
        || (sample.status === "running" && text(sample.claim?.leaseExpiresAt) <= nowIso));
      if (index < 0) return db;
      const sample = run.samples[index];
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
      const nextRun = withDerivedStatus({ ...run, samples, updatedAt: nowIso });
      claimed = {
        runId: run.id,
        sampleId: sample.sampleId,
        manifestSampleId: sample.manifestSampleId,
        referenceAssetId: sample.referenceAssetId,
        context: annotationContext((db.visualAnnotationSamples || []).find((item) => item.id === sample.sampleId) || {}),
        claimId,
        claimedAt: nowIso,
        leaseExpiresAt,
        attempt: nextSample.attempts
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
      const { claim, failure, exclusion, ...base } = sample;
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
      const { claim, observation, exclusion, ...base } = sample;
      const samples = [...run.samples];
      samples[index] = { ...base, status: "failed", failure: sanitizeFailure(input.failure) };
      result = withDerivedStatus({ ...run, samples, updatedAt: now });
      return replaceRun(db, result);
    });
    return clone(result.samples.find((sample) => sample.sampleId === text(input.sampleId)));
  }

  async function retryObservation({ runId, sampleId, actor } = {}) {
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertAccess(run, actor);
      assertMutable(run);
      const index = run.samples.findIndex((sample) => sample.sampleId === text(sampleId));
      const sample = run.samples[index];
      if (!sample) throw createHttpError(404, "NOT_FOUND", "Visual research sample was not found");
      if (sample.status !== "failed") {
        throw createHttpError(409, "VISUAL_RESEARCH_SAMPLE_NOT_FAILED", "Only a failed observation can be retried");
      }
      const { failure, claim, observation, exclusion, ...base } = sample;
      const samples = [...run.samples];
      samples[index] = { ...base, status: "pending" };
      const now = nowDate(clock).toISOString();
      result = withDerivedStatus({ ...run, samples, synthesis: null, decisions: [], updatedAt: now });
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
      const { claim, failure, observation, ...base } = sample;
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

  async function saveSynthesis({ runId, synthesis } = {}) {
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertMutable(run);
      const counts = sampleCounts(run);
      if (!run.approvals.remaining || counts.waiting || counts.pending || counts.running || !counts.ready) {
        throw createHttpError(409, "VISUAL_RESEARCH_BATCH_NOT_READY", "All approved observations must be terminal before synthesis");
      }
      const validatedSynthesis = normalizeSynthesis(synthesis, run);
      const now = nowDate(clock).toISOString();
      result = withDerivedStatus({ ...run, synthesis: validatedSynthesis, decisions: [], updatedAt: now });
      return replaceRun(db, result);
    });
    return clone(result.synthesis);
  }

  async function recordRuleDecision({ runId, ruleId, decision, editedStatement, rationale, actor } = {}) {
    assertSafeTextValue(editedStatement);
    assertSafeTextValue(rationale);
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertAccess(run, actor);
      if (run.status === "published") throw createHttpError(409, "VISUAL_RESEARCH_PUBLISHED_IMMUTABLE", "Published decisions are immutable");
      const rule = (run.synthesis?.rules || []).find((item) => item.ruleId === text(ruleId));
      if (!rule) throw createHttpError(404, "NOT_FOUND", "Visual research rule was not found");
      if (!DECISIONS.has(decision) || (decision === "edited" && !text(editedStatement))) {
        throw createHttpError(400, "VISUAL_RESEARCH_DECISION_INVALID", "A valid owner rule decision is required");
      }
      const now = nowDate(clock).toISOString();
      const recorded = {
        ruleId: rule.ruleId,
        decision,
        machineStatement: text(rule.statement),
        ...(decision === "edited" ? { editedStatement: text(editedStatement) } : {}),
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

  async function publishKnowledge({ runId, knowledgeSnapshot, actor } = {}) {
    let result;
    await mutate((db) => {
      const run = findRun(db, runId);
      assertAccess(run, actor);
      if (run.status === "published") { result = run; return db; }
      if (!run.synthesis || !knowledgeSnapshot || typeof knowledgeSnapshot !== "object" || Array.isArray(knowledgeSnapshot)) {
        throw createHttpError(409, "VISUAL_RESEARCH_KNOWLEDGE_NOT_READY", "A synthesized knowledge snapshot is required");
      }
      if (run.samples.some((sample) => !["ready", "excluded"].includes(sample.status))) {
        throw createHttpError(409, "VISUAL_RESEARCH_OBSERVATIONS_INCOMPLETE", "Failed observations must be retried or explicitly excluded before publication");
      }
      const validatedKnowledge = normalizeKnowledgeSnapshot(knowledgeSnapshot, run);
      const ruleIds = (run.synthesis.rules || []).map((rule) => rule.ruleId);
      const decided = new Set((run.decisions || []).map((decision) => decision.ruleId));
      if (ruleIds.some((ruleId) => !decided.has(ruleId))) {
        throw createHttpError(409, "VISUAL_RESEARCH_DECISIONS_INCOMPLETE", "Every synthesized rule requires an owner decision");
      }
      const now = nowDate(clock).toISOString();
      const snapshot = {
        id: id("visual_research_knowledge"),
        runId: run.id,
        projectId: run.projectId,
        ownerUserId: run.ownerUserId,
        manifestDigest: run.manifestDigest,
        knowledge: validatedKnowledge,
        publishedBy: actor.id,
        publishedAt: now,
        createdAt: now
      };
      result = { ...run, status: "published", knowledgeSnapshotId: snapshot.id, publishedAt: now, updatedAt: now };
      return {
        ...replaceRun(db, result),
        visualResearchKnowledgeSnapshots: [snapshot, ...(db.visualResearchKnowledgeSnapshots || [])]
      };
    });
    return publicRun(result);
  }

  async function getRunInternal(runId) {
    return clone(findRun(await read(), runId));
  }

  async function getRunPublic(runId, actor) {
    const run = findRun(await read(), runId);
    assertAccess(run, actor);
    return publicRun(run);
  }

  return {
    createRun,
    approveSmoke,
    approveRemaining,
    claimNextObservation,
    completeObservation,
    failObservation,
    retryObservation,
    excludeObservation,
    saveSynthesis,
    recordRuleDecision,
    publishKnowledge,
    getRunInternal,
    getRunPublic
  };
}

module.exports = { CLAIM_LEASE_MS, createVisualResearchService };
