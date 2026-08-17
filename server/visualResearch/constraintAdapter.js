const { isDeepStrictEqual } = require("node:util");
const { createHttpError } = require("../utils/errors");
const { validateVisualResearchText } = require("./synthesisSchema");
const { SHA256_PATTERN, contentDigest, freezeClone } = require("../visualOntology/artifactSchema");
const { getFieldDefinition, getOntologyCatalog } = require("../visualOntology/ontologyCatalog");

const SECTION_KEYS = [
  "identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules",
  "negativeConstraints", "evaluationRules", "manualReviewTriggers"
];
const SECTION_SET = new Set(SECTION_KEYS);
const DECISIONS = new Set(["accepted", "edited", "rejected", "uncertain"]);
const KNOWLEDGE_ARTIFACT_TYPE = "signed-visual-research-knowledge-v1";
const KNOWLEDGE_SCHEMA_VERSION = "visual-research-knowledge-v1";
const CONSTRAINT_PACK_ARTIFACT_TYPE = "signed-visual-research-constraint-pack-v1";
const CONSTRAINT_PACK_SCHEMA_VERSION = "visual-research-constraint-pack-v1";
const CONSTRAINT_COMPILER_VERSION = "visual-research-constraint-compiler-v1";
const ontology = getOntologyCatalog();
const SUPPORTED_CATEGORIES = new Set(ontology.supportedCategories);
const SUPPORTED_SLOTS = new Set(ontology.supportedSlots);
const EVIDENCE_STRENGTHS = new Set(["curated_correlation", "verified_performance"]);

function fail(code, message, status = 400) {
  throw createHttpError(status, code, message);
}

function plainObject(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function exactKeys(value, required, optional = []) {
  if (!plainObject(value)) return false;
  const keys = Object.keys(value);
  return required.every((key) => Object.prototype.hasOwnProperty.call(value, key))
    && keys.every((key) => required.includes(key) || optional.includes(key));
}

function canonicalTimestamp(value) {
  return typeof value === "string" && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString() === value;
}

function validateScope(scope) {
  if (scope === null) return null;
  if (!exactKeys(scope, ["categories", "slots"])
    || !Array.isArray(scope.categories) || !scope.categories.length
    || !Array.isArray(scope.slots) || !scope.slots.length
    || [...scope.categories, ...scope.slots].some((value) => !text(value))
    || new Set(scope.categories).size !== scope.categories.length
    || new Set(scope.slots).size !== scope.slots.length) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Research rule scope is invalid");
  }
  return scope;
}

function validateEvidence(evidence) {
  if (!Array.isArray(evidence) || !evidence.length) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Research rules require supporting evidence");
  }
  evidence.forEach((citation) => {
    if (!exactKeys(citation, ["sampleId", "fieldIds"]) || !text(citation.sampleId)
      || !Array.isArray(citation.fieldIds) || !citation.fieldIds.length
      || citation.fieldIds.some((fieldId) => !text(fieldId))
      || new Set(citation.fieldIds).size !== citation.fieldIds.length) {
      fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Research rule evidence is invalid");
    }
    citation.fieldIds.forEach((fieldId) => getFieldDefinition(fieldId));
  });
  return evidence;
}

function validateEvidenceProvenance(value, evidenceStrength) {
  if (value === null) {
    if (evidenceStrength === "verified_performance") {
      fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Verified performance requires evidence provenance");
    }
    return null;
  }
  if (evidenceStrength !== "verified_performance"
    || !exactKeys(value, ["evidenceId", "evidenceType", "measuredAt"])
    || !text(value.evidenceId) || !text(value.evidenceType) || !canonicalTimestamp(value.measuredAt)) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Research rule evidence provenance is invalid");
  }
  return value;
}

function isCriticalResearchRule(rule) {
  return (rule?.supportingEvidence || []).some((citation) => (citation?.fieldIds || []).some((fieldId) => {
    const field = getFieldDefinition(fieldId);
    return field.errorSeverity === "critical" || field.constraintStrength === "hard";
  }));
}

function validateOwnerDecision(ownerDecision, ruleId, machineStatement, ownerId) {
  if (ownerDecision === null) return null;
  if (!exactKeys(ownerDecision, ["ruleId", "decision", "machineStatement", "decidedBy", "decidedAt"], ["editedStatement", "rationale"])
    || ownerDecision.ruleId !== ruleId || ownerDecision.machineStatement !== machineStatement
    || !DECISIONS.has(ownerDecision.decision) || ownerDecision.decidedBy !== ownerId
    || !canonicalTimestamp(ownerDecision.decidedAt)
    || (ownerDecision.rationale !== undefined && !text(ownerDecision.rationale))) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Owner decision audit data is invalid");
  }
  const hasEdit = Object.prototype.hasOwnProperty.call(ownerDecision, "editedStatement");
  if ((ownerDecision.decision === "edited") !== hasEdit || (hasEdit && !text(ownerDecision.editedStatement))) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Edited decisions require exactly one owner statement");
  }
  if (hasEdit) validateVisualResearchText(ownerDecision.editedStatement, "Edited rule statement");
  return ownerDecision;
}

function validateKnowledgePayload(payload) {
  const keys = [
    "schemaVersion", "runId", "projectId", "manifestDigest", "observationBatchDigest",
    "synthesisDigest", "ownerId", "decisionTimestamp", "rules"
  ];
  if (!exactKeys(payload, keys) || payload.schemaVersion !== KNOWLEDGE_SCHEMA_VERSION
    || !text(payload.runId) || !text(payload.projectId) || !text(payload.ownerId)
    || !SHA256_PATTERN.test(payload.manifestDigest) || !SHA256_PATTERN.test(payload.observationBatchDigest)
    || !SHA256_PATTERN.test(payload.synthesisDigest) || !canonicalTimestamp(payload.decisionTimestamp)
    || !Array.isArray(payload.rules)) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Signed visual research knowledge is invalid");
  }
  const ids = new Set();
  payload.rules.forEach((rule) => {
    if (!exactKeys(rule, ["ruleId", "section", "machineStatement", "appliesTo", "supportingEvidence", "evidenceStrength", "evidenceProvenance", "critical", "ownerDecision"])
      || !text(rule.ruleId) || ids.has(rule.ruleId) || !SECTION_SET.has(rule.section)
      || !text(rule.machineStatement) || !EVIDENCE_STRENGTHS.has(rule.evidenceStrength) || typeof rule.critical !== "boolean") {
      fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Signed research rule audit data is invalid");
    }
    ids.add(rule.ruleId);
    validateScope(rule.appliesTo);
    validateEvidence(rule.supportingEvidence);
    validateEvidenceProvenance(rule.evidenceProvenance, rule.evidenceStrength);
    if (rule.critical !== isCriticalResearchRule(rule)) {
      fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Research rule criticality does not match ontology evidence");
    }
    validateOwnerDecision(rule.ownerDecision, rule.ruleId, rule.machineStatement, payload.ownerId);
    if (rule.critical && (!rule.ownerDecision || rule.ownerDecision.decision === "uncertain")) {
      fail("VISUAL_RESEARCH_CRITICAL_DECISIONS_INCOMPLETE", "Every critical research rule requires an accepted, edited, or rejected owner decision", 409);
    }
  });
  return payload;
}

function validateVisualResearchKnowledge(artifact, authority) {
  if (!authority || typeof authority.verify !== "function") {
    fail("VISUAL_RESEARCH_ARTIFACT_AUTHORITY_REQUIRED", "Visual research artifact authority is required");
  }
  const payload = authority.verify(artifact, {
    artifactType: KNOWLEDGE_ARTIFACT_TYPE,
    payloadSchemaVersion: KNOWLEDGE_SCHEMA_VERSION
  });
  validateKnowledgePayload(payload);
  if (artifact.reviewerId !== payload.ownerId) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Signed knowledge reviewer must match the bound owner");
  }
  const expectedParents = [payload.manifestDigest, payload.observationBatchDigest, payload.synthesisDigest].sort();
  authority.verify(artifact, {
    artifactType: KNOWLEDGE_ARTIFACT_TYPE,
    payloadSchemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    parentDigests: expectedParents
  });
  return payload;
}

function createVisualResearchKnowledgeArtifact({ run, actor, authority, signedAt, observationBatchDigest } = {}) {
  if (!plainObject(run) || !plainObject(actor) || !text(actor.id) || !canonicalTimestamp(signedAt)
    || !SHA256_PATTERN.test(run.manifestDigest) || !SHA256_PATTERN.test(observationBatchDigest)
    || !plainObject(run.synthesis) || !Array.isArray(run.synthesis.rules) || !Array.isArray(run.decisions)) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Visual research publication input is invalid");
  }
  if (!authority || typeof authority.sign !== "function") {
    fail("VISUAL_RESEARCH_ARTIFACT_AUTHORITY_REQUIRED", "Visual research artifact authority is required");
  }
  if (actor.id !== run.ownerUserId) {
    fail("VISUAL_RESEARCH_OWNER_REQUIRED", "Only the visual research owner may publish knowledge", 403);
  }
  const decisions = new Map(run.decisions.map((decision) => [decision.ruleId, decision]));
  if (decisions.size !== run.decisions.length) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Owner decisions must be unique by rule");
  }
  const rules = run.synthesis.rules.map((rule) => {
    const ownerDecision = decisions.get(rule.ruleId) || null;
    return {
      ruleId: rule.ruleId,
      section: rule.section,
      machineStatement: rule.statement,
      appliesTo: rule.appliesTo || null,
      supportingEvidence: rule.supportingEvidence,
      evidenceStrength: rule.evidenceStrength,
      evidenceProvenance: rule.evidenceProvenance || null,
      critical: isCriticalResearchRule(rule),
      ownerDecision
    };
  });
  if ([...decisions].some(([ruleId]) => !rules.some((rule) => rule.ruleId === ruleId))) {
    fail("VISUAL_RESEARCH_KNOWLEDGE_INVALID", "Owner decisions must reference synthesized rules");
  }
  const payload = {
    schemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    runId: run.id,
    projectId: run.projectId,
    manifestDigest: run.manifestDigest,
    observationBatchDigest,
    synthesisDigest: contentDigest(run.synthesis),
    ownerId: run.ownerUserId,
    decisionTimestamp: signedAt,
    rules
  };
  validateKnowledgePayload(payload);
  return authority.sign({
    artifactType: KNOWLEDGE_ARTIFACT_TYPE,
    payloadSchemaVersion: KNOWLEDGE_SCHEMA_VERSION,
    payload,
    parentDigests: [payload.manifestDigest, payload.observationBatchDigest, payload.synthesisDigest].sort(),
    reviewerId: actor.id,
    signedAt
  });
}

function validateTask(task) {
  if (!exactKeys(task, ["taskId", "category", "slotId"])
    || !text(task.taskId) || task.taskId !== text(task.taskId)
    || !text(task.category) || task.category !== text(task.category) || !SUPPORTED_CATEGORIES.has(task.category)
    || !text(task.slotId) || task.slotId !== text(task.slotId) || !SUPPORTED_SLOTS.has(task.slotId)) {
    fail("VISUAL_RESEARCH_CONSTRAINT_TASK_INVALID", "Research constraint task scope is invalid");
  }
  return task;
}

function appliesToTask(rule, task) {
  return rule.appliesTo === null
    || (rule.appliesTo.categories.includes(task.category) && rule.appliesTo.slots.includes(task.slotId));
}

function buildPack(knowledgeArtifact, knowledge, task) {
  const sections = Object.fromEntries(SECTION_KEYS.map((section) => [section, []]));
  knowledge.rules.forEach((rule) => {
    const decision = rule.ownerDecision;
    if (!decision || !["accepted", "edited"].includes(decision.decision) || !appliesToTask(rule, task)) return;
    sections[rule.section].push({
      code: rule.ruleId,
      text: decision.decision === "edited" ? decision.editedStatement : rule.machineStatement,
      machineStatement: rule.machineStatement,
      evidenceStrength: rule.evidenceStrength,
      evidenceProvenance: rule.evidenceProvenance,
      sourceKey: `research:${knowledgeArtifact.payloadDigest}:${rule.ruleId}`,
      sourceRef: rule.ruleId
    });
  });
  return freezeClone({
    schemaVersion: CONSTRAINT_PACK_SCHEMA_VERSION,
    compilerVersion: CONSTRAINT_COMPILER_VERSION,
    taskId: task.taskId,
    category: task.category,
    slotId: task.slotId,
    knowledgeDigest: knowledgeArtifact.payloadDigest,
    ...sections,
    ruleDigest: contentDigest(sections)
  });
}

function validatePackPayload(payload, expected) {
  const keys = [
    "schemaVersion", "compilerVersion", "taskId", "category", "slotId", "knowledgeDigest",
    ...SECTION_KEYS, "ruleDigest"
  ];
  if (!exactKeys(payload, keys) || payload.schemaVersion !== CONSTRAINT_PACK_SCHEMA_VERSION
    || payload.compilerVersion !== CONSTRAINT_COMPILER_VERSION || !text(payload.taskId)
    || !text(payload.category) || !text(payload.slotId) || !SHA256_PATTERN.test(payload.knowledgeDigest)
    || !SHA256_PATTERN.test(payload.ruleDigest) || SECTION_KEYS.some((section) => !Array.isArray(payload[section]))) {
    fail("VISUAL_RESEARCH_CONSTRAINT_PACK_INVALID", "Research constraint pack payload is invalid");
  }
  const codes = new Set();
  SECTION_KEYS.flatMap((section) => payload[section]).forEach((rule) => {
    if (!exactKeys(rule, ["code", "text", "machineStatement", "evidenceStrength", "evidenceProvenance", "sourceKey", "sourceRef"])
      || !text(rule.code) || codes.has(rule.code) || !text(rule.text) || !text(rule.machineStatement)
      || !EVIDENCE_STRENGTHS.has(rule.evidenceStrength)
      || !text(rule.sourceKey) || !text(rule.sourceRef)) {
      fail("VISUAL_RESEARCH_CONSTRAINT_PACK_INVALID", "Compiled research constraint rule is invalid");
    }
    validateEvidenceProvenance(rule.evidenceProvenance, rule.evidenceStrength);
    codes.add(rule.code);
  });
  if (!isDeepStrictEqual(payload, expected)) {
    fail("VISUAL_RESEARCH_CONSTRAINT_PROVENANCE_INVALID", "Research constraint pack does not match signed knowledge and task scope");
  }
  return expected;
}

function compileResearchConstraintPack({ knowledgeArtifact, task, authority } = {}) {
  const knowledge = validateVisualResearchKnowledge(knowledgeArtifact, authority);
  validateTask(task);
  const payload = buildPack(knowledgeArtifact, knowledge, task);
  return authority.sign({
    artifactType: CONSTRAINT_PACK_ARTIFACT_TYPE,
    payloadSchemaVersion: CONSTRAINT_PACK_SCHEMA_VERSION,
    payload,
    parentDigests: [knowledgeArtifact.payloadDigest],
    reviewerId: knowledgeArtifact.reviewerId,
    signedAt: knowledgeArtifact.signedAt
  });
}

function validateResearchConstraintPack(artifact, dependencies, authority) {
  if (!exactKeys(dependencies, ["knowledgeArtifact", "task"])) {
    fail("VISUAL_RESEARCH_CONSTRAINT_CONTEXT_INVALID", "Research prompt rendering requires signed knowledge and task scope");
  }
  const knowledge = validateVisualResearchKnowledge(dependencies.knowledgeArtifact, authority);
  const task = validateTask(dependencies.task);
  const payload = authority.verify(artifact, {
    artifactType: CONSTRAINT_PACK_ARTIFACT_TYPE,
    payloadSchemaVersion: CONSTRAINT_PACK_SCHEMA_VERSION,
    parentDigests: [dependencies.knowledgeArtifact.payloadDigest]
  });
  const expected = buildPack(dependencies.knowledgeArtifact, knowledge, task);
  return validatePackPayload(payload, expected);
}

module.exports = {
  CONSTRAINT_COMPILER_VERSION,
  CONSTRAINT_PACK_ARTIFACT_TYPE,
  CONSTRAINT_PACK_SCHEMA_VERSION,
  KNOWLEDGE_ARTIFACT_TYPE,
  KNOWLEDGE_SCHEMA_VERSION,
  SECTION_KEYS,
  compileResearchConstraintPack,
  createVisualResearchKnowledgeArtifact,
  isCriticalResearchRule,
  validateResearchConstraintPack,
  validateVisualResearchKnowledge
};
