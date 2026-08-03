const { createHttpError } = require("../utils/errors");
const { COMMON_PRODUCT_IDENTITY_LOCKS, NEGATIVE_TEXT_BY_CODE } = require("../services/productRetouchPolicy");
const { getSlotSkill } = require("../services/temuSlotSkills");

const SECTION_KEYS = ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"];
const PACK_KEYS = [...SECTION_KEYS, "provenance"];
const PRIORITY = Object.freeze({ product_fact: 600, platform: 500, slot: 400, commercial: 300, pattern: 200, style: 100 });
const STRENGTHS = new Set(["hard", "target", "direction", "copy", "negative", "evaluation", "review"]);
const OPERATORS = new Set(["equals", "range", "includes", "excludes"]);
const REFERENCE_ROLES = new Set(["style_reference", "competitor_reference"]);

function fail(code, message, details) {
  throw createHttpError(400, code, message, details);
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function hasExactKeys(value, required, optional = []) {
  const keys = Object.keys(value);
  return required.every((key) => Object.prototype.hasOwnProperty.call(value, key))
    && keys.every((key) => required.includes(key) || optional.includes(key));
}

function requirePlain(value, code, message) {
  if (!isPlainObject(value)) fail(code, message);
}

function validateInput(input) {
  requirePlain(input, "VISUAL_CONSTRAINT_INPUT_INVALID", "Constraint compiler input must be a plain object");
  if (!hasExactKeys(input, ["factRegistry", "fabeEntries", "observations", "pattern", "slotId"])) {
    fail("VISUAL_CONSTRAINT_INPUT_INVALID", "Constraint compiler input has invalid keys");
  }
  requirePlain(input.factRegistry, "VISUAL_CONSTRAINT_INPUT_INVALID", "Fact registry must be a plain object");
  if (!hasExactKeys(input.factRegistry, ["facts"]) || !Array.isArray(input.factRegistry.facts)) fail("VISUAL_CONSTRAINT_INPUT_INVALID", "Fact registry requires facts");
  if (!Array.isArray(input.fabeEntries) || !Array.isArray(input.observations) || !text(input.slotId)) fail("VISUAL_CONSTRAINT_INPUT_INVALID", "Compiler inputs must contain arrays and a slot id");
  validateFacts(input.factRegistry.facts);
  input.fabeEntries.forEach(validateFabe);
  input.observations.forEach(validateObservation);
  validatePattern(input.pattern);
}

function validateFacts(facts) {
  const ids = new Set();
  facts.forEach((fact) => {
    requirePlain(fact, "VISUAL_CONSTRAINT_FACT_INVALID", "Product facts must be plain objects");
    if (!hasExactKeys(fact, ["factId", "type", "value", "sourceRole", "sourceRef"], ["fieldId"])) fail("VISUAL_CONSTRAINT_FACT_INVALID", "Product fact has invalid keys");
    if (![fact.factId, fact.type, fact.value, fact.sourceRole, fact.sourceRef].every(text) || (fact.fieldId !== undefined && !text(fact.fieldId)) || ids.has(fact.factId)) {
      fail("VISUAL_CONSTRAINT_FACT_INVALID", "Product fact fields are invalid", { factId: fact.factId });
    }
    ids.add(fact.factId);
    if (REFERENCE_ROLES.has(fact.sourceRole)) fail("VISUAL_CONSTRAINT_REFERENCE_POLLUTION", "Reference facts cannot define own-product constraints", { factId: fact.factId });
  });
}

function validateFabe(entry) {
  requirePlain(entry, "VISUAL_CONSTRAINT_FABE_INVALID", "FABE entries must be plain objects");
  if (!hasExactKeys(entry, ["claimId", "feature", "advantage", "benefit", "evidence", "claimType", "priority", "status", "source"])) fail("VISUAL_CONSTRAINT_FABE_INVALID", "FABE entry has invalid keys");
  if (![entry.claimId, entry.feature, entry.advantage, entry.benefit, entry.claimType, entry.priority, entry.status, entry.source].every(text) || !Array.isArray(entry.evidence) || !entry.evidence.length) {
    fail("VISUAL_CONSTRAINT_FABE_INVALID", "FABE entry has invalid fields", { claimId: entry.claimId });
  }
  if (entry.evidence.some((evidence) => !isPlainObject(evidence) || !hasExactKeys(evidence, ["type", "ref"]) || !text(evidence.type) || !text(evidence.ref))) fail("VISUAL_CONSTRAINT_FABE_INVALID", "FABE evidence must be traceable", { claimId: entry.claimId });
  if ((entry.status === "approved" && entry.source !== "user_verified") || (entry.status === "pending" && entry.source !== "user_submitted") || !["approved", "pending"].includes(entry.status)) fail("VISUAL_CONSTRAINT_FABE_INVALID", "FABE status and provenance are invalid", { claimId: entry.claimId });
}

function validateObservation(observation) {
  requirePlain(observation, "VISUAL_CONSTRAINT_OBSERVATION_INVALID", "Observations must be plain objects");
  if (!hasExactKeys(observation, ["observationId", "fieldId", "operator", "value", "confidence", "sourceRef", "affects"])) fail("VISUAL_CONSTRAINT_OBSERVATION_INVALID", "Observation has invalid keys");
  if (![observation.observationId, observation.fieldId, observation.sourceRef, observation.affects].every(text) || !OPERATORS.has(observation.operator) || !Number.isFinite(observation.confidence) || observation.confidence < 0 || observation.confidence > 1) {
    fail("VISUAL_CONSTRAINT_OBSERVATION_INVALID", "Observation has invalid fields", { observationId: observation.observationId });
  }
  validateOperatorValue(observation, "VISUAL_CONSTRAINT_OBSERVATION_INVALID");
}

function validatePattern(pattern) {
  requirePlain(pattern, "VISUAL_CONSTRAINT_PATTERN_INVALID", "Pattern must be a plain object");
  const required = ["patternId", "categoryScope", "slotScope", "sampleRefs", "stablePatterns", "variationAxes", "forbiddenElements", "evidenceStrength", "knownBiases", "version"];
  if (!hasExactKeys(pattern, required, ["businessEvidenceRef"]) || ![pattern.patternId, pattern.evidenceStrength, pattern.version].every(text) || !["categoryScope", "slotScope", "sampleRefs", "variationAxes", "forbiddenElements", "knownBiases"].every((key) => Array.isArray(pattern[key]) && pattern[key].length && pattern[key].every(text)) || !Array.isArray(pattern.stablePatterns)) {
    fail("VISUAL_CONSTRAINT_PATTERN_INVALID", "Pattern has invalid fields");
  }
  pattern.stablePatterns.forEach((rule) => {
    requirePlain(rule, "VISUAL_CONSTRAINT_PATTERN_INVALID", "Pattern rules must be plain objects");
    if (!hasExactKeys(rule, ["fieldId", "operator", "value"]) || !text(rule.fieldId) || !OPERATORS.has(rule.operator)) fail("VISUAL_CONSTRAINT_PATTERN_INVALID", "Pattern rule is invalid");
    validateOperatorValue(rule, "VISUAL_CONSTRAINT_PATTERN_INVALID");
  });
}

function validateOperatorValue(rule, code) {
  const scalar = (value) => (typeof value === "string" && text(value)) || (typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean";
  if (rule.operator === "equals" && !scalar(rule.value)) fail(code, "Equals rules require scalar values");
  if (rule.operator === "range" && (!Array.isArray(rule.value) || rule.value.length !== 2 || !rule.value.every((value) => typeof value === "number" && Number.isFinite(value)) || rule.value[0] >= rule.value[1])) fail(code, "Range rules require ascending numeric values");
  if ((rule.operator === "includes" || rule.operator === "excludes") && (!Array.isArray(rule.value) || !rule.value.length || !rule.value.every(scalar))) fail(code, "Set rules require scalar arrays");
}

function candidate(section, sourceKind, data) {
  return { section, sourceKind, ...data };
}

function createCandidates(input, skill) {
  const candidates = [];
  COMMON_PRODUCT_IDENTITY_LOCKS.forEach((lock) => candidates.push(candidate("identityLocks", "identity", {
    code: `identity_lock_${lock}`, text: `Preserve product ${lock}`, strength: "hard", priority: PRIORITY.platform, sourceRef: "platform:product_retouch_policy", fieldId: null
  })));
  input.factRegistry.facts.forEach((fact) => candidates.push(candidate("identityLocks", "identity", {
    code: `fact_${fact.factId}`, text: `Render ${fact.type} exactly as ${fact.value}`, strength: "hard", priority: PRIORITY.product_fact, sourceRef: fact.sourceRef, fieldId: fact.fieldId || `fact:${fact.type}`, operator: "equals", value: fact.value
  })));
  skill.negativeElements.forEach((code) => candidates.push(candidate("negativeConstraints", "slot", {
    code, text: NEGATIVE_TEXT_BY_CODE[code] || `Do not include ${code}`, strength: "negative", priority: PRIORITY.slot, sourceRef: `slot:${input.slotId}`, fieldId: null
  })));
  const composition = skill.compositionRules;
  candidates.push(
    candidate("compositionTargets", "slot", { code: "slot_layout", text: `Use one of: ${composition.allowedLayoutTypes.join(", ")}`, strength: "target", priority: PRIORITY.slot, sourceRef: `slot:${input.slotId}`, fieldId: "slot.layout", operator: "includes", value: composition.allowedLayoutTypes }),
    candidate("compositionTargets", "slot", { code: "slot_anchor", text: `Use one of: ${composition.allowedProductAnchors.join(", ")}`, strength: "target", priority: PRIORITY.slot, sourceRef: `slot:${input.slotId}`, fieldId: "slot.anchor", operator: "includes", value: composition.allowedProductAnchors }),
    candidate("compositionTargets", "slot", { code: "slot_scale", text: `Keep product scale ${composition.productScaleRange.min}-${composition.productScaleRange.max}%`, strength: "target", priority: PRIORITY.slot, sourceRef: `slot:${input.slotId}`, fieldId: "slot.scale", operator: "range", value: [composition.productScaleRange.min, composition.productScaleRange.max] }),
    candidate("compositionTargets", "slot", { code: "slot_count", text: `Show ${composition.productCount.min}-${composition.productCount.max} product(s)`, strength: "target", priority: PRIORITY.slot, sourceRef: `slot:${input.slotId}`, fieldId: "slot.count", operator: composition.productCount.min === composition.productCount.max ? "equals" : "range", value: composition.productCount.min === composition.productCount.max ? composition.productCount.min : [composition.productCount.min, composition.productCount.max] })
  );
  candidates.push(
    candidate("evaluationRules", "evaluation", { code: "evaluate_identity_preserved", text: "Verify product identity is preserved", strength: "evaluation", priority: PRIORITY.slot, sourceRef: `slot:${input.slotId}`, fieldId: null }),
    candidate("evaluationRules", "evaluation", { code: "evaluate_slot_composition", text: "Verify slot composition targets", strength: "evaluation", priority: PRIORITY.slot, sourceRef: `slot:${input.slotId}`, fieldId: null })
  );
  input.fabeEntries.filter((entry) => entry.status === "approved").forEach((entry) => candidates.push(
    candidate("requiredVisuals", "commercial", { code: `fabe_visual_${entry.claimId}`, text: `Show ${entry.feature}: ${entry.advantage}`, strength: "target", priority: PRIORITY.commercial, sourceRef: entry.claimId, fieldId: null }),
    candidate("copyRules", "commercial", { code: `fabe_copy_${entry.claimId}`, text: entry.benefit, strength: "copy", priority: PRIORITY.commercial, sourceRef: entry.claimId, fieldId: null })
  ));
  input.observations.forEach((observation) => {
    if (observation.confidence >= 0.8) candidates.push(candidate("compositionTargets", "composition", {
      code: `observation_${observation.observationId}`, text: `Target ${observation.fieldId}: ${renderValue(observation.value)}`, strength: "target", priority: PRIORITY.commercial, sourceRef: observation.sourceRef, fieldId: observation.fieldId, operator: observation.operator, value: observation.value
    }));
    else if (observation.affects === "identity" || observation.affects === "copy") candidates.push(candidate("manualReviewTriggers", "review", {
      code: `review_${observation.observationId}`, text: `Review low-confidence ${observation.affects} observation`, strength: "review", priority: PRIORITY.commercial, sourceRef: observation.sourceRef, fieldId: observation.fieldId
    }));
  });
  input.pattern.stablePatterns.forEach((rule, index) => candidates.push(candidate("compositionTargets", "composition", {
    code: `pattern_${input.pattern.patternId}_${index + 1}`, text: `Pattern target ${rule.fieldId}: ${renderValue(rule.value)}`, strength: "target", priority: PRIORITY.pattern, sourceRef: input.pattern.patternId, fieldId: rule.fieldId, operator: rule.operator, value: rule.value
  })));
  input.pattern.forbiddenElements.forEach((code) => candidates.push(candidate("negativeConstraints", "negative", {
    code, text: `Do not include ${code}`, strength: "negative", priority: PRIORITY.pattern, sourceRef: input.pattern.patternId, fieldId: null
  })));
  candidates.push(candidate("styleDirections", "style", {
    code: `pattern_style_${input.pattern.patternId}`, text: `Use the pattern direction while avoiding ${input.pattern.knownBiases.join(", ")}`, strength: "direction", priority: PRIORITY.style, sourceRef: input.pattern.patternId, fieldId: null
  }));
  return candidates;
}

function renderValue(value) {
  return Array.isArray(value) ? value.join("-") : String(value);
}

function detectConflicts(candidates) {
  for (let leftIndex = 0; leftIndex < candidates.length; leftIndex += 1) {
    const left = candidates[leftIndex];
    if (!left.fieldId || !left.operator) continue;
    for (let rightIndex = leftIndex + 1; rightIndex < candidates.length; rightIndex += 1) {
      const right = candidates[rightIndex];
      if (left.fieldId !== right.fieldId || left.priority !== right.priority || !right.operator) continue;
      if (rulesConflict(left, right)) fail("VISUAL_CONSTRAINT_CONFLICT", "Visual constraints conflict", { fieldId: left.fieldId, operator: left.operator, value: left.value, priority: left.priority });
    }
  }
}

function rulesConflict(left, right) {
  if (left.operator === "equals" && right.operator === "equals") return left.value !== right.value;
  if (left.operator === "range" && right.operator === "range") return left.value[1] < right.value[0] || right.value[1] < left.value[0];
  if (left.operator === "equals" && right.operator === "range") return typeof left.value !== "number" || left.value < right.value[0] || left.value > right.value[1];
  if (left.operator === "range" && right.operator === "equals") return typeof right.value !== "number" || right.value < left.value[0] || right.value > left.value[1];
  return false;
}

function dedupeAndSelect(candidates) {
  const sectionRank = { negativeConstraints: 0, identityLocks: 1, requiredVisuals: 2, compositionTargets: 3, copyRules: 4, evaluationRules: 5, manualReviewTriggers: 6, styleDirections: 7 };
  const ordered = [...candidates].sort((left, right) => right.priority - left.priority || sectionRank[left.section] - sectionRank[right.section] || left.code.localeCompare(right.code) || left.text.localeCompare(right.text));
  const byCode = new Map();
  ordered.forEach((rule) => {
    const previous = byCode.get(rule.code);
    if (previous && previous.text !== rule.text) fail("VISUAL_CONSTRAINT_DUPLICATE_CODE", "Duplicate constraint codes have different text", { code: rule.code });
    if (!previous) byCode.set(rule.code, rule);
  });
  const precedenceFiltered = [];
  [...byCode.values()].forEach((rule) => {
    if (!precedenceFiltered.some((higherPriorityRule) => (
      higherPriorityRule.fieldId === rule.fieldId
      && higherPriorityRule.priority > rule.priority
      && higherPriorityRule.operator
      && rule.operator
      && rulesConflict(higherPriorityRule, rule)
    ))) {
      precedenceFiltered.push(rule);
    }
  });
  const mandatory = precedenceFiltered.filter((rule) => (
    rule.section === "identityLocks"
    || (rule.section === "negativeConstraints" && (rule.sourceKind === "slot" || rule.sourceKind === "negative"))
  ));
  if (mandatory.length > 30) fail("VISUAL_CONSTRAINT_MANDATORY_OVERFLOW", "Mandatory visual constraints exceed the 30-rule limit", { ruleCount: mandatory.length });
  const selected = [...mandatory];
  const selectedCodes = new Set(selected.map((rule) => rule.code));
  ["compositionTargets", "evaluationRules"].forEach((section) => {
    const coverageRule = precedenceFiltered.find((rule) => rule.section === section && !selectedCodes.has(rule.code));
    if (coverageRule) {
      selected.push(coverageRule);
      selectedCodes.add(coverageRule.code);
    }
  });
  precedenceFiltered.forEach((rule) => {
    if (selected.length < 30 && !selectedCodes.has(rule.code)) {
      selected.push(rule);
      selectedCodes.add(rule.code);
    }
  });
  const hasRequiredCoverage = selected.some((rule) => rule.section === "identityLocks")
    && selected.some((rule) => rule.sourceKind === "slot")
    && selected.some((rule) => rule.section === "compositionTargets")
    && selected.some((rule) => rule.section === "negativeConstraints")
    && selected.some((rule) => rule.section === "evaluationRules");
  if (selected.length < 15 || !hasRequiredCoverage) fail("VISUAL_CONSTRAINT_RULE_COUNT_INVALID", "Constraint pack cannot meet bounded coverage", { ruleCount: selected.length });
  return selected;
}

function compileVisualConstraintPack(input) {
  validateInput(input);
  const skill = getSlotSkill(input.slotId);
  const candidates = createCandidates(input, skill);
  detectConflicts(candidates);
  const selected = dedupeAndSelect(candidates);
  const pack = Object.fromEntries(SECTION_KEYS.map((section) => [section, []]));
  selected.forEach((rule) => {
    const { section, sourceKind, operator, value, ...normalized } = rule;
    if (operator) {
      normalized.operator = operator;
      normalized.value = Array.isArray(value) ? [...value] : value;
    }
    pack[section].push(normalized);
  });
  SECTION_KEYS.forEach((section) => pack[section].sort((left, right) => right.priority - left.priority || left.code.localeCompare(right.code)));
  pack.provenance = [...new Map(selected.map((rule) => [rule.sourceRef, { sourceRef: rule.sourceRef, sourceType: sourceType(rule.sourceRef, input) }])).values()].sort((left, right) => left.sourceRef.localeCompare(right.sourceRef));
  validateVisualConstraintPack(pack);
  return pack;
}

function sourceType(sourceRef, input) {
  if (sourceRef === "platform:product_retouch_policy") return "platform";
  if (sourceRef === input.pattern.patternId) return "pattern";
  if (sourceRef === `slot:${input.slotId}`) return "slot";
  if (input.fabeEntries.some((entry) => entry.claimId === sourceRef)) return "fabe";
  if (input.observations.some((observation) => observation.sourceRef === sourceRef)) return "observation";
  return "fact";
}

function validateVisualConstraintPack(pack) {
  requirePlain(pack, "VISUAL_CONSTRAINT_PACK_INVALID", "Constraint pack must be a plain object");
  if (!hasExactKeys(pack, PACK_KEYS) || SECTION_KEYS.some((section) => !Array.isArray(pack[section])) || !Array.isArray(pack.provenance)) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Constraint pack has invalid keys");
  const rules = SECTION_KEYS.flatMap((section) => pack[section]);
  const codes = new Map();
  rules.forEach((rule) => {
    requirePlain(rule, "VISUAL_CONSTRAINT_PACK_INVALID", "Rules must be plain objects");
    if (!hasExactKeys(rule, ["code", "text", "strength", "priority", "sourceRef", "fieldId"], ["operator", "value"]) || !text(rule.code) || !text(rule.text) || !STRENGTHS.has(rule.strength) || !Object.values(PRIORITY).includes(rule.priority) || !text(rule.sourceRef) || (rule.fieldId !== null && !text(rule.fieldId))) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Normalized rule is invalid", { code: rule.code });
    const hasOperator = Object.prototype.hasOwnProperty.call(rule, "operator");
    const hasValue = Object.prototype.hasOwnProperty.call(rule, "value");
    if (hasOperator !== hasValue || (hasOperator && (!text(rule.fieldId) || !OPERATORS.has(rule.operator)))) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Normalized rule operator is invalid", { code: rule.code });
    if (hasOperator) validateOperatorValue(rule, "VISUAL_CONSTRAINT_PACK_INVALID");
    if (codes.has(rule.code)) fail("VISUAL_CONSTRAINT_DUPLICATE_CODE", "Constraint pack contains duplicate code", { code: rule.code });
    codes.set(rule.code, true);
  });
  if (rules.length < 15 || rules.length > 30) fail("VISUAL_CONSTRAINT_RULE_COUNT_INVALID", "Constraint pack must have 15-30 rules", { ruleCount: rules.length });
  detectConflicts(rules);
  const refs = new Set();
  pack.provenance.forEach((record) => {
    requirePlain(record, "VISUAL_CONSTRAINT_PACK_INVALID", "Provenance records must be plain objects");
    if (!hasExactKeys(record, ["sourceRef", "sourceType"]) || !text(record.sourceRef) || !["fact", "fabe", "observation", "pattern", "slot", "platform"].includes(record.sourceType) || refs.has(record.sourceRef)) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Provenance record is invalid");
    refs.add(record.sourceRef);
  });
  if (rules.some((rule) => !refs.has(rule.sourceRef))) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Every rule requires provenance");
  return true;
}

module.exports = { PRIORITY, compileVisualConstraintPack, validateVisualConstraintPack };
