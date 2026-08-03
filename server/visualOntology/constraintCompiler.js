const { createHttpError } = require("../utils/errors");
const { COMMON_PRODUCT_IDENTITY_LOCKS, NEGATIVE_TEXT_BY_CODE } = require("../services/productRetouchPolicy");
const { getSlotSkill } = require("../services/temuSlotSkills");
const { validateFactRegistry } = require("../services/promptFactRegistry");
const { selectApprovedFabe } = require("./fabeRegistry");
const { adaptAnnotationToConstraints } = require("./annotationConstraintAdapter");
const { validatePatternControl } = require("./patternCatalog");
const { validatePreparedManifestArtifact } = require("./sampleManifest");
const { SHA256_PATTERN, contentDigest, deepFreeze } = require("./artifactSchema");

const SECTION_KEYS = ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"];
const VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION = "visual-constraint-pack-v1";
const VISUAL_CONSTRAINT_COMPILER_VERSION = "visual-constraint-compiler-v1";
const INPUT_DIGEST_KEYS = ["factRegistry", "fabeEntries", "annotationRecord", "patternControl", "preparedManifest", "taskContext"];
const PACK_KEYS = [...SECTION_KEYS, "schemaVersion", "compilerVersion", "inputDigests", "provenance", "contentDigest"];
const PRIORITY = Object.freeze({ product_fact: 600, platform: 500, slot: 400, commercial: 300, pattern: 200, style: 100 });
const STRENGTHS = new Set(["hard", "target", "direction", "copy", "negative", "evaluation", "review"]);
const OPERATORS = new Set(["equals", "range", "includes", "excludes"]);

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
  const keys = ["factRegistry", "fabeEntries", "annotationRecord", "annotationContext", "patternControl", "category", "slotId", "preparedManifest"];
  if (!hasExactKeys(input, keys)) {
    fail("VISUAL_CONSTRAINT_INPUT_INVALID", "Constraint compiler input has invalid keys");
  }
  if (!text(input.category) || !text(input.slotId) || input.annotationContext?.category !== input.category || input.annotationContext?.slotId !== input.slotId) fail("VISUAL_CONSTRAINT_INPUT_INVALID", "Compiler category and slot must match annotation context");
  try {
    validateFactRegistry(input.factRegistry);
  } catch (error) {
    fail("VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID", error.message);
  }
  const approvedFabe = selectApprovedFabe(input.fabeEntries);
  const annotationConstraints = adaptAnnotationToConstraints(input.annotationRecord, input.annotationContext);
  const preparedManifest = validatePreparedManifestArtifact(input.preparedManifest);
  const patternControl = validatePatternControl(input.patternControl, { category: input.category, slotId: input.slotId, preparedManifest });
  const knownEvidenceRefs = new Set([...Object.keys(input.factRegistry.byId), ...preparedManifest.samples.map((sample) => sample.sampleId), ...preparedManifest.provenanceRecords.map((record) => record.refId)]);
  approvedFabe.forEach((entry) => {
    const missing = entry.evidence.filter((evidence) => !knownEvidenceRefs.has(evidence.ref));
    if (missing.length) fail("VISUAL_CONSTRAINT_FABE_EVIDENCE_UNRESOLVED", "FABE evidence must resolve to canonical facts or prepared samples", { claimId: entry.claimId, evidence: missing });
  });
  if (!preparedManifest.samples.some((sample) => sample.sampleId === input.annotationRecord.sampleId)) fail("VISUAL_CONSTRAINT_ANNOTATION_SAMPLE_UNRESOLVED", "Annotation source sample must resolve to the prepared manifest", { sampleId: input.annotationRecord.sampleId });
  return { approvedFabe, annotationConstraints, patternControl, preparedManifest };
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
  input.factRegistry.facts.filter((fact) => fact.lockLevel === "exact").forEach((fact) => candidates.push(candidate("identityLocks", "identity", {
    code: `fact_${fact.factId}`, text: `Render ${fact.type} exactly as ${fact.value}`, strength: "hard", priority: PRIORITY.product_fact, sourceRef: fact.factId, fieldId: `fact:${fact.type}`, operator: "equals", value: fact.value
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
  input._approvedFabe.forEach((entry) => candidates.push(
    candidate("requiredVisuals", "commercial", { code: `fabe_visual_${entry.claimId}`, text: `Show ${entry.feature}: ${entry.advantage}`, strength: "target", priority: PRIORITY.commercial, sourceRef: entry.claimId, fieldId: null }),
    candidate("copyRules", "commercial", { code: `fabe_copy_${entry.claimId}`, text: entry.benefit, strength: "copy", priority: PRIORITY.commercial, sourceRef: entry.claimId, fieldId: null })
  ));
  SECTION_KEYS.forEach((section) => input._annotationConstraints[section].forEach((rule) => candidates.push(candidate(section, section === "manualReviewTriggers" ? "review" : "annotation", {
    ...rule,
    priority: section === "negativeConstraints" ? PRIORITY.platform : section === "evaluationRules" ? PRIORITY.slot : section === "styleDirections" ? PRIORITY.style : PRIORITY.commercial
  }))));
  if (input._patternControl.mode === "pattern") {
    const pattern = input._patternControl.card;
    pattern.stablePatterns.forEach((rule, index) => candidates.push(candidate("compositionTargets", "composition", {
      code: `pattern_${pattern.patternId}_${index + 1}`, text: `Pattern target ${rule.fieldId}: ${renderValue(rule.value)}`, strength: "target", priority: PRIORITY.pattern, sourceRef: pattern.patternId, fieldId: rule.fieldId, operator: rule.operator, value: rule.value
    })));
    pattern.forbiddenElements.forEach((code) => candidates.push(candidate("negativeConstraints", "negative", {
      code, text: `Do not include ${code}`, strength: "negative", priority: PRIORITY.pattern, sourceRef: pattern.patternId, fieldId: null
    })));
    candidates.push(candidate("styleDirections", "style", {
      code: `pattern_style_${pattern.patternId}`, text: `Use the pattern direction while avoiding ${pattern.knownBiases.join(", ")}`, strength: "direction", priority: PRIORITY.style, sourceRef: pattern.patternId, fieldId: null
    }));
  } else {
    candidates.push(candidate("evaluationRules", "evaluation", {
      code: "evaluate_no_pattern_control", text: `No approved ${input.category}/${input.slotId} pattern; evaluate without pattern-match claims; declared bias: ${input._patternControl.knownBiases.join(", ")}`, strength: "evaluation", priority: PRIORITY.slot, sourceRef: input._patternControl.provenanceRef, fieldId: null
    }));
    candidates.push(candidate("manualReviewTriggers", "review", {
      code: "review_no_pattern_control_bias", text: `Retain declared no-pattern bias: ${input._patternControl.knownBiases.join(", ")}`, strength: "review", priority: PRIORITY.style, sourceRef: input._patternControl.provenanceRef, fieldId: null
    }));
  }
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
  ["compositionTargets", "evaluationRules", "requiredVisuals", "copyRules"].forEach((section) => {
    const coverageRule = precedenceFiltered.find((rule) => rule.section === section && !selectedCodes.has(rule.code));
    if (coverageRule) {
      selected.push(coverageRule);
      selectedCodes.add(coverageRule.code);
    }
  });
  const annotationCoverage = precedenceFiltered.find((rule) => rule.sourceKind === "annotation" && !selectedCodes.has(rule.code));
  if (annotationCoverage && selected.length < 30) {
    selected.push(annotationCoverage);
    selectedCodes.add(annotationCoverage.code);
  }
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
  const normalized = validateInput(input);
  const compileInput = { ...input, _approvedFabe: normalized.approvedFabe, _annotationConstraints: normalized.annotationConstraints, _patternControl: normalized.patternControl };
  const skill = getSlotSkill(input.slotId);
  const candidates = createCandidates(compileInput, skill);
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
  const inputDigests = {
    factRegistry: contentDigest(input.factRegistry),
    fabeEntries: contentDigest(input.fabeEntries),
    annotationRecord: contentDigest(input.annotationRecord),
    patternControl: contentDigest(input.patternControl),
    preparedManifest: input.preparedManifest.contentDigest,
    taskContext: contentDigest({ category: input.category, slotId: input.slotId, annotationContext: input.annotationContext })
  };
  pack.schemaVersion = VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION;
  pack.compilerVersion = VISUAL_CONSTRAINT_COMPILER_VERSION;
  pack.inputDigests = inputDigests;
  pack.provenance = [...new Map(selected.map((rule) => [rule.sourceRef, { sourceRef: rule.sourceRef, sourceType: sourceType(rule.sourceRef, compileInput), sourceDigest: sourceDigest(rule.sourceRef, compileInput, inputDigests) }])).values()].sort((left, right) => left.sourceRef.localeCompare(right.sourceRef));
  pack.contentDigest = contentDigest(pack);
  validateVisualConstraintPack(pack);
  return deepFreeze(pack);
}

function sourceType(sourceRef, input) {
  if (sourceRef === "platform:product_retouch_policy") return "platform";
  if (input._patternControl.mode === "pattern" && sourceRef === input._patternControl.card.patternId) return "pattern";
  if (input._patternControl.mode === "no_pattern_control" && sourceRef === input._patternControl.provenanceRef) return "pattern_control";
  if (sourceRef === `slot:${input.slotId}`) return "slot";
  if (input._approvedFabe.some((entry) => entry.claimId === sourceRef)) return "fabe";
  if (sourceRef.startsWith(`annotation:${input.annotationRecord.sampleId}:`)) return "annotation";
  return "fact";
}

function sourceDigest(sourceRef, input, digests) {
  const type = sourceType(sourceRef, input);
  if (type === "fact") return digests.factRegistry;
  if (type === "fabe") return digests.fabeEntries;
  if (type === "annotation") return digests.annotationRecord;
  if (type === "pattern" || type === "pattern_control") return digests.patternControl;
  if (type === "slot") return digests.taskContext;
  return contentDigest({ policy: "product_retouch_policy", version: VISUAL_CONSTRAINT_COMPILER_VERSION });
}

function validateVisualConstraintPack(pack) {
  requirePlain(pack, "VISUAL_CONSTRAINT_PACK_INVALID", "Constraint pack must be a plain object");
  if (!hasExactKeys(pack, PACK_KEYS) || pack.schemaVersion !== VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION || pack.compilerVersion !== VISUAL_CONSTRAINT_COMPILER_VERSION
    || SECTION_KEYS.some((section) => !Array.isArray(pack[section])) || !Array.isArray(pack.provenance) || !isPlainObject(pack.inputDigests)
    || !hasExactKeys(pack.inputDigests, INPUT_DIGEST_KEYS) || INPUT_DIGEST_KEYS.some((key) => !SHA256_PATTERN.test(pack.inputDigests[key]))) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Constraint pack has invalid schema, compiler, or input digests");
  const { contentDigest: actualDigest, ...payload } = pack;
  if (!SHA256_PATTERN.test(actualDigest) || actualDigest !== contentDigest(payload)) fail("VISUAL_CONSTRAINT_PACK_DIGEST_INVALID", "Constraint pack content digest is invalid");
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
    if (!hasExactKeys(record, ["sourceRef", "sourceType", "sourceDigest"]) || !text(record.sourceRef) || !["fact", "fabe", "annotation", "pattern", "pattern_control", "slot", "platform"].includes(record.sourceType) || !SHA256_PATTERN.test(record.sourceDigest) || refs.has(record.sourceRef)) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Provenance record is invalid");
    refs.add(record.sourceRef);
    const expectedDigest = record.sourceType === "fact" ? pack.inputDigests.factRegistry
      : record.sourceType === "fabe" ? pack.inputDigests.fabeEntries
        : record.sourceType === "annotation" ? pack.inputDigests.annotationRecord
          : ["pattern", "pattern_control"].includes(record.sourceType) ? pack.inputDigests.patternControl
            : record.sourceType === "slot" ? pack.inputDigests.taskContext
              : contentDigest({ policy: "product_retouch_policy", version: VISUAL_CONSTRAINT_COMPILER_VERSION });
    if (record.sourceDigest !== expectedDigest) fail("VISUAL_CONSTRAINT_PACK_PROVENANCE_INVALID", "Constraint provenance digest does not match its bound compiler input", { sourceRef: record.sourceRef });
  });
  if (rules.some((rule) => !refs.has(rule.sourceRef))) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Every rule requires provenance");
  return true;
}

module.exports = { PRIORITY, VISUAL_CONSTRAINT_COMPILER_VERSION, VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION, compileVisualConstraintPack, validateVisualConstraintPack };
