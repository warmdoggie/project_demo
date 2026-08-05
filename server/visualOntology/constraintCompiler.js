const { isDeepStrictEqual } = require("node:util");
const { createHttpError } = require("../utils/errors");
const { COMMON_PRODUCT_IDENTITY_LOCKS, NEGATIVE_TEXT_BY_CODE } = require("../services/productRetouchPolicy");
const { validateFactRegistry } = require("../services/promptFactRegistry");
const { getSlotSkill } = require("../services/temuSlotSkills");
const { adaptAnnotationToConstraints } = require("./annotationConstraintAdapter");
const { validateResolvedAnnotationBatchArtifact } = require("./annotationSchema");
const { SHA256_PATTERN, contentDigest, deepFreeze } = require("./artifactSchema");
const { selectApprovedFabe } = require("./fabeRegistry");
const { getPattern, validatePatternSelectionArtifact } = require("./patternCatalog");
const { validatePreparedManifestArtifact } = require("./sampleManifest");
const { validateTaskBatchArtifact } = require("./taskBatch");

const SECTION_KEYS = ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"];
const VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION = "visual-constraint-pack-v2";
const VISUAL_CONSTRAINT_COMPILER_VERSION = "visual-constraint-compiler-v2";
const VISUAL_CONSTRAINT_PACK_ARTIFACT_TYPE = "signed-visual-constraint-pack-v2";
const PRIORITY = Object.freeze({ product_fact: 600, platform: 500, slot: 400, commercial: 300, pattern: 200, style: 100 });
const STRENGTHS = new Set(["hard", "target", "direction", "copy", "negative", "evaluation", "review"]);
const OPERATORS = new Set(["equals", "range", "includes", "excludes"]);
const PAYLOAD_KEYS = [...SECTION_KEYS, "schemaVersion", "compilerVersion", "taskId", "category", "slotId", "parentArtifactDigests", "sourceIndex", "ruleDigest"];
const RESOLVED_DEPENDENCY_KEYS = ["taskId", "factRegistry", "preparedManifestArtifact", "fabeApprovalArtifacts", "annotationBatchArtifact", "taskBatchArtifact", "patternSelectionArtifacts", "annotationSourceArtifacts", "annotationAgreementArtifact"];
const MIN_RULES = 15;
const MAX_RULES = 30;

function fail(code, message, details) {
  throw createHttpError(400, code, message, details);
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function hasExactKeys(value, required, optional = []) {
  const keys = isPlainObject(value) ? Object.keys(value) : [];
  return required.every((key) => Object.prototype.hasOwnProperty.call(value, key))
    && keys.every((key) => required.includes(key) || optional.includes(key));
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function sortedUnique(values) {
  return [...new Set(values)].sort();
}

function compareCanonicalStrings(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function verifyCompilerParents(input, authority) {
  if (input?.annotationBatchArtifact?.artifactType !== "signed-resolved-annotation-batch-v2") {
    fail("VISUAL_CONSTRAINT_RESOLVED_ANNOTATION_REQUIRED", "Task 4 constraint packs require the resolved Gate 2 annotation chain");
  }
  if (!hasExactKeys(input, RESOLVED_DEPENDENCY_KEYS) || !text(input.taskId) || !Array.isArray(input.fabeApprovalArtifacts)
    || !input.fabeApprovalArtifacts.length || !Array.isArray(input.patternSelectionArtifacts) || !input.patternSelectionArtifacts.length) {
    fail("VISUAL_CONSTRAINT_INPUT_INVALID", "Constraint compiler requires one canonical signed-parent input");
  }
  let facts;
  try {
    facts = validateFactRegistry(input.factRegistry);
  } catch (error) {
    if (error?.code === "VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID") throw error;
    fail("VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID", error.message);
  }
  const taskParents = {
    preparedManifestArtifact: input.preparedManifestArtifact,
    fabeApprovalArtifacts: input.fabeApprovalArtifacts,
    annotationBatchArtifact: input.annotationBatchArtifact,
    patternSelectionArtifacts: input.patternSelectionArtifacts,
    annotationSourceArtifacts: input.annotationSourceArtifacts,
    annotationAgreementArtifact: input.annotationAgreementArtifact
  };
  const preparedManifest = validatePreparedManifestArtifact(input.preparedManifestArtifact, authority);
  const annotationBatch = validateResolvedAnnotationBatchArtifact(input.annotationBatchArtifact, {
    preparedManifestArtifact: input.preparedManifestArtifact,
    leftAnnotationArtifact: input.annotationSourceArtifacts?.[0],
    rightAnnotationArtifact: input.annotationSourceArtifacts?.[1],
    agreementArtifact: input.annotationAgreementArtifact
  }, authority);
  const taskBatchPayload = validateTaskBatchArtifact(input.taskBatchArtifact, taskParents, authority);
  const task = taskBatchPayload.tasks.find((item) => item.taskId === input.taskId);
  if (!task) fail("VISUAL_CONSTRAINT_TASK_INVALID", "Compiler task must resolve to the verified task batch", { taskId: input.taskId });
  const selectedFabeArtifacts = task.fabeApprovalDigests.map((digest) => input.fabeApprovalArtifacts.find((artifact) => artifact.payloadDigest === digest));
  if (selectedFabeArtifacts.some((artifact) => !artifact)) fail("VISUAL_CONSTRAINT_FABE_PARENT_INVALID", "Task FABE approval must resolve to a supplied signed parent");
  const fabe = selectedFabeArtifacts.flatMap((artifact) => {
    const claims = selectApprovedFabe(artifact, authority);
    const payload = authority.verify(artifact, { artifactType: "signed-fabe-approval-v2", payloadSchemaVersion: "signed-fabe-approval-v2" });
    if (payload.productFactDigest !== contentDigest(facts)) {
      fail("VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID", "Canonical facts do not match the signed FABE fact digest");
    }
    return claims.map((claim) => ({ ...claim, artifactDigest: artifact.payloadDigest }));
  });
  const patternArtifact = input.patternSelectionArtifacts.find((artifact) => artifact.payloadDigest === task.patternSelectionDigest);
  if (!patternArtifact) fail("VISUAL_CONSTRAINT_PATTERN_PARENT_INVALID", "Task pattern selection must resolve to a supplied signed parent");
  const patternSelection = validatePatternSelectionArtifact(patternArtifact, {
    category: task.category,
    slotId: task.slotId,
    sampleId: task.sampleId,
    preparedManifestArtifact: input.preparedManifestArtifact
  }, authority);
  const annotationConstraints = adaptAnnotationToConstraints(annotationBatch, {
    sampleId: task.sampleId,
    category: task.category,
    slotId: task.slotId,
    manifestDigest: input.preparedManifestArtifact.payloadDigest,
    preparedManifest
  });
  const selectedArtifacts = [
    input.preparedManifestArtifact,
    ...selectedFabeArtifacts,
    input.annotationBatchArtifact,
    ...input.annotationSourceArtifacts,
    input.annotationAgreementArtifact,
    input.taskBatchArtifact,
    patternArtifact
  ];
  const parentDigests = sortedUnique(selectedArtifacts.map((artifact) => artifact.payloadDigest));
  if (selectedArtifacts.some((artifact) => !SHA256_PATTERN.test(artifact.payloadDigest)) || parentDigests.length !== selectedArtifacts.length) {
    fail("VISUAL_CONSTRAINT_PARENT_INVALID", "Compiler parents must have unique authenticated artifact digests");
  }
  return {
    facts,
    fabe,
    preparedManifest,
    annotationBatch,
    annotationConstraints,
    task,
    taskBatch: { ...taskBatchPayload, reviewerId: input.taskBatchArtifact.reviewerId, signedAt: input.taskBatchArtifact.signedAt },
    patternSelection,
    patternArtifact,
    selectedFabeArtifacts,
    parentDigests,
    artifactDigests: {
      facts: selectedFabeArtifacts[0].payloadDigest,
      annotation: input.annotationBatchArtifact.payloadDigest,
      task: input.taskBatchArtifact.payloadDigest,
      pattern: patternArtifact.payloadDigest
    }
  };
}

function candidate(section, sourceKind, data) {
  const sourceType = sourceKind === "platform" ? "platform" : sourceKind;
  return { section, sourceKind, sourceKey: `${sourceType}:${data.sourceRef}`, ...data };
}

function createCandidates(verified) {
  const candidates = [];
  const skill = getSlotSkill(verified.task.slotId);
  COMMON_PRODUCT_IDENTITY_LOCKS.forEach((lock) => candidates.push(candidate("identityLocks", "platform", {
    code: `identity_lock_${lock}`,
    text: `Preserve product ${lock}`,
    strength: "hard",
    priority: PRIORITY.platform,
    sourceRef: "platform:product_retouch_policy",
    fieldId: null
  })));
  verified.facts.facts.filter((fact) => fact.lockLevel === "exact").forEach((fact) => candidates.push(candidate("identityLocks", "fact", {
    code: `fact_${fact.factId}`,
    text: `Render ${fact.type} exactly as ${fact.value}`,
    strength: "hard",
    priority: PRIORITY.product_fact,
    sourceRef: fact.factId,
    fieldId: `fact:${fact.type}`,
    operator: "equals",
    value: fact.value
  })));
  skill.negativeElements.forEach((code) => candidates.push(candidate("negativeConstraints", "slot", {
    code,
    text: NEGATIVE_TEXT_BY_CODE[code] || `Do not include ${code}`,
    strength: "negative",
    priority: PRIORITY.slot,
    sourceRef: `slot:${verified.task.slotId}`,
    fieldId: null
  })));
  const composition = skill.compositionRules;
  candidates.push(
    candidate("compositionTargets", "slot", { code: "slot_layout", text: `Use one of: ${composition.allowedLayoutTypes.join(", ")}`, strength: "target", priority: PRIORITY.slot, sourceRef: `slot:${verified.task.slotId}`, fieldId: "slot.layout", operator: "includes", value: composition.allowedLayoutTypes }),
    candidate("compositionTargets", "slot", { code: "slot_anchor", text: `Use one of: ${composition.allowedProductAnchors.join(", ")}`, strength: "target", priority: PRIORITY.slot, sourceRef: `slot:${verified.task.slotId}`, fieldId: "slot.anchor", operator: "includes", value: composition.allowedProductAnchors }),
    candidate("compositionTargets", "slot", { code: "slot_scale", text: `Keep product scale ${composition.productScaleRange.min}-${composition.productScaleRange.max}%`, strength: "target", priority: PRIORITY.slot, sourceRef: `slot:${verified.task.slotId}`, fieldId: "slot.scale", operator: "range", value: [composition.productScaleRange.min, composition.productScaleRange.max] }),
    candidate("compositionTargets", "slot", { code: "slot_count", text: `Show ${composition.productCount.min}-${composition.productCount.max} product(s)`, strength: "target", priority: PRIORITY.slot, sourceRef: `slot:${verified.task.slotId}`, fieldId: "slot.count", operator: composition.productCount.min === composition.productCount.max ? "equals" : "range", value: composition.productCount.min === composition.productCount.max ? composition.productCount.min : [composition.productCount.min, composition.productCount.max] }),
    candidate("evaluationRules", "slot", { code: "evaluate_identity_preserved", text: "Verify product identity is preserved", strength: "evaluation", priority: PRIORITY.slot, sourceRef: `slot:${verified.task.slotId}`, fieldId: null }),
    candidate("evaluationRules", "slot", { code: "evaluate_slot_composition", text: "Verify slot composition targets", strength: "evaluation", priority: PRIORITY.slot, sourceRef: `slot:${verified.task.slotId}`, fieldId: null })
  );
  verified.fabe.forEach((entry) => candidates.push(
    candidate("requiredVisuals", "fabe", { code: `fabe_visual_${entry.artifactDigest}_${entry.claimId}`, text: `Show ${entry.feature}: ${entry.advantage}`, strength: "target", priority: PRIORITY.commercial, sourceKey: `fabe:${entry.artifactDigest}:${entry.claimId}`, sourceRef: entry.claimId, fieldId: null, artifactDigest: entry.artifactDigest }),
    candidate("copyRules", "fabe", { code: `fabe_copy_${entry.artifactDigest}_${entry.claimId}`, text: entry.benefit, strength: "copy", priority: PRIORITY.commercial, sourceKey: `fabe:${entry.artifactDigest}:${entry.claimId}`, sourceRef: entry.claimId, fieldId: null, artifactDigest: entry.artifactDigest })
  ));
  SECTION_KEYS.forEach((section) => verified.annotationConstraints[section].forEach((rule) => candidates.push(candidate(section, "annotation", {
    ...rule,
    priority: section === "evaluationRules" || section === "negativeConstraints" ? PRIORITY.slot : section === "styleDirections" ? PRIORITY.style : PRIORITY.commercial
  }))));
  if (verified.patternSelection.mode === "pattern") {
    const pattern = getPattern(verified.patternSelection.patternId);
    pattern.stablePatterns.forEach((rule, index) => candidates.push(candidate("compositionTargets", "pattern", {
      code: `pattern_${pattern.patternId}_${index + 1}`,
      text: `Pattern target ${rule.fieldId}: ${Array.isArray(rule.value) ? rule.value.join("-") : rule.value}`,
      strength: "target",
      priority: PRIORITY.pattern,
      sourceRef: pattern.patternId,
      fieldId: rule.fieldId,
      operator: rule.operator,
      value: rule.value
    })));
    pattern.forbiddenElements.forEach((code) => candidates.push(candidate("negativeConstraints", "pattern", {
      code,
      text: `Do not include ${code}`,
      strength: "negative",
      priority: PRIORITY.pattern,
      sourceRef: pattern.patternId,
      fieldId: null
    })));
    candidates.push(candidate("styleDirections", "pattern", {
      code: `pattern_style_${pattern.patternId}`,
      text: `Use the approved pattern direction while avoiding ${pattern.knownBiases.join(", ")}`,
      strength: "direction",
      priority: PRIORITY.style,
      sourceRef: pattern.patternId,
      fieldId: null
    }));
  } else {
    candidates.push(
      candidate("evaluationRules", "pattern", { code: "evaluate_no_pattern_control", text: `No approved ${verified.task.category}/${verified.task.slotId} pattern; declared bias: ${verified.patternSelection.knownBiases.join(", ")}`, strength: "evaluation", priority: PRIORITY.slot, sourceRef: `pattern-selection:${verified.patternArtifact.payloadDigest}`, fieldId: null }),
      candidate("manualReviewTriggers", "pattern", { code: "review_no_pattern_control_bias", text: `Retain declared no-pattern bias: ${verified.patternSelection.knownBiases.join(", ")}`, strength: "review", priority: PRIORITY.style, sourceRef: `pattern-selection:${verified.patternArtifact.payloadDigest}`, fieldId: null })
    );
  }
  return candidates;
}

function rulesConflict(left, right) {
  if (left.operator === "equals" && right.operator === "equals") return left.value !== right.value;
  if (left.operator === "range" && right.operator === "range") return left.value[1] < right.value[0] || right.value[1] < left.value[0];
  if (left.operator === "equals" && right.operator === "range") return typeof left.value !== "number" || left.value < right.value[0] || left.value > right.value[1];
  if (left.operator === "range" && right.operator === "equals") return typeof right.value !== "number" || right.value < left.value[0] || right.value > left.value[1];
  return false;
}

function detectConflicts(candidates) {
  for (let leftIndex = 0; leftIndex < candidates.length; leftIndex += 1) {
    const left = candidates[leftIndex];
    if (!left.fieldId || !left.operator) continue;
    for (let rightIndex = leftIndex + 1; rightIndex < candidates.length; rightIndex += 1) {
      const right = candidates[rightIndex];
      if (left.fieldId === right.fieldId && left.priority === right.priority && right.operator && rulesConflict(left, right)) {
        fail("VISUAL_CONSTRAINT_CONFLICT", "Visual constraints conflict", { fieldId: left.fieldId });
      }
    }
  }
}

function dedupeAndSelect(candidates) {
  const sectionRank = { negativeConstraints: 0, identityLocks: 1, requiredVisuals: 2, compositionTargets: 3, copyRules: 4, evaluationRules: 5, manualReviewTriggers: 6, styleDirections: 7 };
  const ordered = [...candidates].sort((left, right) => right.priority - left.priority || sectionRank[left.section] - sectionRank[right.section] || compareCanonicalStrings(left.code, right.code));
  const byCode = new Map();
  ordered.forEach((rule) => {
    const previous = byCode.get(rule.code);
    if (previous && previous.text !== rule.text) fail("VISUAL_CONSTRAINT_DUPLICATE_CODE", "Duplicate constraint codes have different text", { code: rule.code });
    if (!previous) byCode.set(rule.code, rule);
  });
  const filtered = [];
  [...byCode.values()].forEach((rule) => {
    if (!filtered.some((higher) => higher.fieldId === rule.fieldId && higher.priority > rule.priority && higher.operator && rule.operator && rulesConflict(higher, rule))) filtered.push(rule);
  });
  const mandatory = filtered.filter((rule) => rule.section === "identityLocks"
    || ["hard", "negative"].includes(rule.strength)
    || rule.section === "negativeConstraints"
    || (rule.section === "evaluationRules" && ["slot", "pattern"].includes(rule.sourceKind))
    || (rule.section === "manualReviewTriggers" && ["annotation", "pattern"].includes(rule.sourceKind)));
  if (mandatory.length > MAX_RULES) fail("VISUAL_CONSTRAINT_MANDATORY_OVERFLOW", `Mandatory constraints exceed the ${MAX_RULES}-rule limit`);
  const selected = [...mandatory];
  const codes = new Set(selected.map((rule) => rule.code));
  ["compositionTargets", "evaluationRules", "requiredVisuals", "copyRules"].forEach((section) => {
    const rule = filtered.find((item) => item.section === section && !codes.has(item.code));
    if (rule) { selected.push(rule); codes.add(rule.code); }
  });
  const annotation = selected.some((rule) => rule.sourceKind === "annotation")
    ? null
    : filtered.find((rule) => rule.sourceKind === "annotation" && !codes.has(rule.code));
  if (annotation && selected.length < MAX_RULES) { selected.push(annotation); codes.add(annotation.code); }
  if (selected.length > MAX_RULES) fail("VISUAL_CONSTRAINT_MANDATORY_OVERFLOW", `Mandatory coverage exceeds the ${MAX_RULES}-rule limit`);
  filtered.forEach((rule) => {
    if (selected.length < MAX_RULES && !codes.has(rule.code)) { selected.push(rule); codes.add(rule.code); }
  });
  if (selected.length < MIN_RULES || selected.length > MAX_RULES
    || !selected.some((rule) => rule.section === "identityLocks")
    || !selected.some((rule) => rule.sourceKind === "slot")
    || !selected.some((rule) => rule.section === "compositionTargets")
    || !selected.some((rule) => rule.section === "negativeConstraints")
    || !selected.some((rule) => rule.section === "evaluationRules")) {
    fail("VISUAL_CONSTRAINT_RULE_COUNT_INVALID", `Constraint pack cannot meet ${MIN_RULES}-${MAX_RULES} rule coverage`, { ruleCount: selected.length });
  }
  return selected;
}

function sourceRecord(rule, verified) {
  if (rule.sourceKind === "fact") return { sourceKey: rule.sourceKey, sourceRef: rule.sourceRef, sourceType: "fact", sourceDigest: contentDigest(verified.facts.byId[rule.sourceRef]), parentArtifactDigest: verified.artifactDigests.facts };
  if (rule.sourceKind === "fabe") return { sourceKey: rule.sourceKey, sourceRef: rule.sourceRef, sourceType: "fabe", sourceDigest: rule.artifactDigest, parentArtifactDigest: rule.artifactDigest };
  if (rule.sourceKind === "annotation") return { sourceKey: rule.sourceKey, sourceRef: rule.sourceRef, sourceType: "annotation", sourceDigest: verified.annotationBatch.batchDigest, parentArtifactDigest: verified.artifactDigests.annotation };
  if (rule.sourceKind === "pattern") return { sourceKey: rule.sourceKey, sourceRef: rule.sourceRef, sourceType: "pattern", sourceDigest: verified.artifactDigests.pattern, parentArtifactDigest: verified.artifactDigests.pattern };
  if (rule.sourceKind === "slot") return { sourceKey: rule.sourceKey, sourceRef: rule.sourceRef, sourceType: "slot", sourceDigest: contentDigest(verified.task), parentArtifactDigest: verified.artifactDigests.task };
  return { sourceKey: rule.sourceKey, sourceRef: rule.sourceRef, sourceType: "platform", sourceDigest: contentDigest({ policy: "product_retouch_policy", compilerVersion: VISUAL_CONSTRAINT_COMPILER_VERSION }), parentArtifactDigest: verified.artifactDigests.task };
}

function buildBoundedPack(verified) {
  const candidates = createCandidates(verified);
  detectConflicts(candidates);
  const selected = dedupeAndSelect(candidates);
  const sections = Object.fromEntries(SECTION_KEYS.map((section) => [section, []]));
  selected.forEach((rule) => {
    const { section, sourceKind, artifactDigest, operator, value, ...normalized } = rule;
    if (operator) {
      normalized.operator = operator;
      normalized.value = Array.isArray(value) ? [...value] : value;
    }
    sections[section].push(normalized);
  });
  SECTION_KEYS.forEach((section) => sections[section].sort((left, right) => right.priority - left.priority || compareCanonicalStrings(left.code, right.code)));
  const sourceIndex = [...new Map(selected.map((rule) => {
    const record = sourceRecord(rule, verified);
    return [record.sourceKey, record];
  })).values()].sort((left, right) => compareCanonicalStrings(left.sourceKey, right.sourceKey));
  return deepFreeze({
    ...sections,
    schemaVersion: VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION,
    compilerVersion: VISUAL_CONSTRAINT_COMPILER_VERSION,
    taskId: verified.task.taskId,
    category: verified.task.category,
    slotId: verified.task.slotId,
    parentArtifactDigests: verified.parentDigests,
    sourceIndex,
    ruleDigest: contentDigest(sections)
  });
}

function validateOperatorValue(rule) {
  const scalar = (value) => (typeof value === "string" && text(value)) || (typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean";
  if (rule.operator === "equals" && !scalar(rule.value)) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Equals rules require scalar values");
  if (rule.operator === "range" && (!Array.isArray(rule.value) || rule.value.length !== 2 || !rule.value.every((value) => typeof value === "number" && Number.isFinite(value)) || rule.value[0] >= rule.value[1])) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Range rules require ascending values");
  if (["includes", "excludes"].includes(rule.operator) && (!Array.isArray(rule.value) || !rule.value.length || !rule.value.every(scalar))) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Set rules require scalar arrays");
}

function validatePackPayload(payload, verified) {
  if (!hasExactKeys(payload, PAYLOAD_KEYS) || payload.schemaVersion !== VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION
    || payload.compilerVersion !== VISUAL_CONSTRAINT_COMPILER_VERSION || !text(payload.taskId) || !text(payload.category) || !text(payload.slotId)
    || !Array.isArray(payload.parentArtifactDigests) || !isDeepStrictEqual(payload.parentArtifactDigests, verified.parentDigests)
    || SECTION_KEYS.some((section) => !Array.isArray(payload[section])) || !Array.isArray(payload.sourceIndex)
    || !SHA256_PATTERN.test(payload.ruleDigest) || payload.ruleDigest !== contentDigest(Object.fromEntries(SECTION_KEYS.map((section) => [section, payload[section]])))) {
    fail("VISUAL_CONSTRAINT_PACK_INVALID", "Constraint pack payload is invalid");
  }
  const rules = SECTION_KEYS.flatMap((section) => payload[section]);
  if (rules.length < MIN_RULES || rules.length > MAX_RULES) fail("VISUAL_CONSTRAINT_RULE_COUNT_INVALID", `Constraint pack must contain ${MIN_RULES}-${MAX_RULES} rules`);
  const codes = new Set();
  rules.forEach((rule) => {
    const required = ["code", "text", "strength", "priority", "sourceKey", "sourceRef", "fieldId"];
    if (!hasExactKeys(rule, required, ["operator", "value"]) || !text(rule.code) || !text(rule.text) || !STRENGTHS.has(rule.strength)
      || !Object.values(PRIORITY).includes(rule.priority) || !text(rule.sourceKey) || !text(rule.sourceRef) || (rule.fieldId !== null && !text(rule.fieldId)) || codes.has(rule.code)) {
      fail("VISUAL_CONSTRAINT_PACK_INVALID", "Constraint rule is invalid", { code: rule.code });
    }
    codes.add(rule.code);
    const hasOperator = Object.prototype.hasOwnProperty.call(rule, "operator");
    if (hasOperator !== Object.prototype.hasOwnProperty.call(rule, "value") || (hasOperator && (!OPERATORS.has(rule.operator) || !text(rule.fieldId)))) fail("VISUAL_CONSTRAINT_PACK_INVALID", "Constraint operator is invalid");
    if (hasOperator) validateOperatorValue(rule);
  });
  const refs = new Set();
  payload.sourceIndex.forEach((source) => {
    const expectedSourceKey = source.sourceType === "fabe"
      ? `fabe:${source.parentArtifactDigest}:${source.sourceRef}`
      : `${source.sourceType}:${source.sourceRef}`;
    if (!hasExactKeys(source, ["sourceKey", "sourceRef", "sourceType", "sourceDigest", "parentArtifactDigest"])
      || !text(source.sourceKey) || source.sourceKey !== expectedSourceKey || !text(source.sourceRef)
      || !["fact", "fabe", "annotation", "pattern", "slot", "platform"].includes(source.sourceType)
      || !SHA256_PATTERN.test(source.sourceDigest) || !verified.parentDigests.includes(source.parentArtifactDigest) || refs.has(source.sourceKey)) {
      fail("VISUAL_CONSTRAINT_PACK_INVALID", "Constraint source index is invalid");
    }
    refs.add(source.sourceKey);
  });
  const ruleRefs = new Set(rules.map((rule) => rule.sourceKey));
  if (rules.some((rule) => !refs.has(rule.sourceKey)) || refs.size !== ruleRefs.size || [...refs].some((sourceKey) => !ruleRefs.has(sourceKey))) {
    fail("VISUAL_CONSTRAINT_PACK_INVALID", "Rules and source index must have exact source identity coverage");
  }
  detectConflicts(rules);
}

function compileVisualConstraintPack(input, authority) {
  const verified = verifyCompilerParents(input, authority);
  const payload = buildBoundedPack(verified);
  return authority.sign({
    artifactType: VISUAL_CONSTRAINT_PACK_ARTIFACT_TYPE,
    payloadSchemaVersion: VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION,
    payload,
    parentDigests: verified.parentDigests,
    reviewerId: verified.taskBatch.reviewerId,
    signedAt: verified.taskBatch.signedAt
  });
}

function validateVisualConstraintPack(artifact, dependencies, authority) {
  const signedPayload = authority.verify(artifact, {
    artifactType: VISUAL_CONSTRAINT_PACK_ARTIFACT_TYPE,
    payloadSchemaVersion: VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION
  });
  const verified = verifyCompilerParents(dependencies, authority);
  if (signedPayload.taskId !== dependencies.taskId) fail("VISUAL_CONSTRAINT_TASK_INVALID", "Constraint pack task does not match caller-supplied dependencies");
  authority.verify(artifact, {
    artifactType: VISUAL_CONSTRAINT_PACK_ARTIFACT_TYPE,
    payloadSchemaVersion: VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION,
    parentDigests: verified.parentDigests
  });
  validatePackPayload(signedPayload, verified);
  const expected = buildBoundedPack(verified);
  if (!isDeepStrictEqual(signedPayload, expected)) fail("VISUAL_CONSTRAINT_PACK_PROVENANCE_INVALID", "Constraint pack does not match caller-supplied verified parents");
  return expected;
}

module.exports = {
  PRIORITY,
  VISUAL_CONSTRAINT_COMPILER_VERSION,
  VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION,
  compileVisualConstraintPack,
  validateVisualConstraintPack
};
