const { contentDigest } = require("../visualOntology/artifactSchema");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { buildFactRegistry, validateFactRegistry } = require("../services/promptFactRegistry");
const { COMMON_PRODUCT_IDENTITY_LOCKS } = require("../services/productRetouchPolicy");
const { getSlotSkill } = require("../services/temuSlotSkills");
const { validateAnnotationBatchArtifact } = require("../visualOntology/annotationSchema");
const { adaptAnnotationToConstraints } = require("../visualOntology/annotationConstraintAdapter");
const { validatePreparedManifestArtifact } = require("../visualOntology/sampleManifest");
const { buildExperimentMatrix } = require("../visualOntology/pilotExperiment");
const {
  VISUAL_CONSTRAINT_COMPILER_VERSION,
  VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION,
  compileVisualConstraintPack,
  validateVisualConstraintPack
} = require("../visualOntology/constraintCompiler");
const {
  TASK_BATCH_SCHEMA_VERSION,
  createTaskBatchArtifact,
  validateTaskBatchArtifact
} = require("../visualOntology/taskBatch");
const { createVisualConstraintFixture } = require("./fixtures/promptVisualConstraintInput");

function expect(condition, message) { if (!condition) throw new Error(message); }
function expectError(action, code) {
  let error;
  try { action(); } catch (caught) { error = caught; }
  expect(error && error.code === code, `Expected ${code}, received ${error?.code || error?.message}`);
}
function copy(value) { return JSON.parse(JSON.stringify(value)); }
function ruleList(pack) {
  return ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"]
    .flatMap((section) => pack[section].map((rule) => ({ section, ...rule })));
}

expect(TASK_BATCH_SCHEMA_VERSION === "visual-pilot-task-batch-v2", "Task batch must use schema v2");
let fixture;
let fixtureError;
try { fixture = createVisualConstraintFixture(); } catch (error) { fixtureError = error; }
expect(!fixtureError, `Production signed fixture must build: ${fixtureError?.code || fixtureError?.message}`);

const validatedBatch = validateTaskBatchArtifact(fixture.taskBatchArtifact, fixture.taskBatchParents, fixture.authority);
expect(Object.isFrozen(validatedBatch) && Object.isFrozen(validatedBatch.tasks), "Validated task batches must be deeply frozen");
expect(validatedBatch.platform === "TEMU" && validatedBatch.tasks.length === 6, "Task batch must contain six TEMU tasks");
expect(new Set(validatedBatch.tasks.map((task) => task.category)).size >= 3, "Task batch must cover at least three categories");
expect(fixture.taskBatchArtifact.parentDigests.length === new Set(fixture.taskBatchArtifact.parentDigests).size
  && fixture.taskBatchArtifact.parentDigests.every((digest, index, digests) => index === 0 || digests[index - 1] < digest), "Task batch parents must be sorted and unique");

const canonicalFacts = validateFactRegistry(copy(fixture.factRegistry));
expect(Object.isFrozen(canonicalFacts) && Array.isArray(canonicalFacts?.facts) && Object.isFrozen(canonicalFacts.facts)
  && canonicalFacts.facts.every((fact) => canonicalFacts.byId[fact.factId] === fact), "Fact validation must return a frozen exact facts/byId bijection");
expect(canonicalFacts?.facts?.every((fact) => Array.isArray(fact.evidenceRefs)), "Canonical facts must retain evidence references");
const invalidFactId = copy(fixture.factRegistry);
invalidFactId.facts[0].factId = "arbitrary_fact";
invalidFactId.byId = Object.fromEntries(invalidFactId.facts.map((fact) => [fact.factId, fact]));
expectError(() => validateFactRegistry(invalidFactId), "VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID");
let skuClaimRegistry;
let skuClaimError;
try {
  skuClaimRegistry = buildFactRegistry({
    skuFacts: [{ skuId: "sku_03", skuCode: "03", label: "Rose", facts: { claims: ["Rose shine"] } }]
  });
} catch (error) { skuClaimError = error; }
expect(!skuClaimError && skuClaimRegistry.facts.some((fact) => fact.type === "sku_specific_fact"
  && fact.lockLevel === "reference_only" && Array.isArray(fact.approvedCopy)), "SKU-specific claims must use the canonical reference-only fact shape");

const preparedManifest = validatePreparedManifestArtifact(fixture.preparedManifestArtifact, fixture.authority);
const annotationBatch = validateAnnotationBatchArtifact(fixture.leftAnnotationArtifact, fixture.preparedManifestArtifact, fixture.authority);
let adaptedAnnotations;
let adapterError;
try {
  adaptedAnnotations = adaptAnnotationToConstraints(annotationBatch, {
    sampleId: fixture.selectedTask.sampleId,
    category: fixture.selectedTask.category,
    slotId: fixture.selectedTask.slotId,
    manifestDigest: fixture.preparedManifestArtifact.payloadDigest,
    preparedManifest
  });
} catch (error) { adapterError = error; }
expect(!adapterError, `Verified signed annotation batches must adapt: ${adapterError?.code || adapterError?.message}`);
expect(adaptedAnnotations.styleDirections.some((rule) => rule.fieldId === "D02.F011")
  && adaptedAnnotations.evaluationRules.some((rule) => rule.fieldId === "D03.F020")
  && adaptedAnnotations.compositionTargets.some((rule) => rule.fieldId === "D03.F019"), "Ontology evidence and generation mapping must select rule sections");
expect(!Object.values(adaptedAnnotations).flat().some((rule) => rule.fieldId === "D01.F002"), "Fact annotations must not replace authoritative facts");
expect(adaptedAnnotations.compositionTargets.some((rule) => rule.fieldId === "D03.F025" && rule.strength === "direction"), "Soft composition annotations must preserve direction strength semantics");
const negativeTask = fixture.tasks[1];
const negativeAnnotations = adaptAnnotationToConstraints(annotationBatch, {
  sampleId: negativeTask.sampleId,
  category: negativeTask.category,
  slotId: negativeTask.slotId,
  manifestDigest: fixture.preparedManifestArtifact.payloadDigest,
  preparedManifest
});
expect(negativeAnnotations.negativeConstraints.some((rule) => rule.fieldId === "D04.F032" && rule.strength === "negative"), "Negative ontology strength must remain negative");
expect(negativeAnnotations.evaluationRules.some((rule) => rule.fieldId === "D10.F075" && rule.strength === "negative")
  && !negativeAnnotations.compositionTargets.some((rule) => rule.fieldId === "D10.F075"), "Negative evaluation fields must retain negative strength without entering composition");
expect(adaptedAnnotations.evaluationRules.some((rule) => rule.fieldId === "D03.F020" && rule.strength === "evaluation")
  && !adaptedAnnotations.compositionTargets.some((rule) => rule.fieldId === "D03.F020"), "Evaluation evidence must remain evaluation-only");
expect(adaptedAnnotations.evaluationRules.some((rule) => rule.fieldId === "D12.F094" && rule.strength === "direction")
  && !adaptedAnnotations.compositionTargets.some((rule) => rule.fieldId === "D12.F094"), "Soft evaluation fields must retain direction strength in the evaluation section");
expect(adaptedAnnotations.styleDirections.some((rule) => rule.fieldId === "D02.F011" && rule.strength === "direction")
  && !adaptedAnnotations.compositionTargets.some((rule) => rule.fieldId === "D02.F011"), "Inference evidence must remain direction-only");

const invalidCategoryTasks = copy(fixture.tasks);
invalidCategoryTasks[0].category = "eye";
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: invalidCategoryTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_SAMPLE_CONTEXT_MISMATCH");
const invalidSlotTasks = copy(fixture.tasks);
invalidSlotTasks[0].slotId = "product_detail";
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: invalidSlotTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_SAMPLE_CONTEXT_MISMATCH");
const invalidBaselineCategoryTasks = copy(fixture.tasks);
invalidBaselineCategoryTasks[0].baselineInput.constraints.category = "eye";
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: invalidBaselineCategoryTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_BASELINE_SCOPE_INVALID");
const invalidBaselineSlotTasks = copy(fixture.tasks);
invalidBaselineSlotTasks[0].baselineInput.skill.slotId = "product_detail";
invalidBaselineSlotTasks[0].baselineInput.creativeIr.slotId = "product_detail";
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: invalidBaselineSlotTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_BASELINE_SCOPE_INVALID");
const invalidOptimizedCategoryTasks = copy(fixture.tasks);
invalidOptimizedCategoryTasks[0].optimizedRequest.category = "eye";
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: invalidOptimizedCategoryTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_OPTIMIZED_SCOPE_INVALID");
const invalidOptimizedSlotTasks = copy(fixture.tasks);
invalidOptimizedSlotTasks[0].optimizedRequest.slotId = "product_detail";
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: invalidOptimizedSlotTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_OPTIMIZED_SCOPE_INVALID");
const suppliedBaselinePackTasks = copy(fixture.tasks);
suppliedBaselinePackTasks[0].baselineInput.constraints.visualConstraintPack = { artifact: "caller_supplied" };
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: suppliedBaselinePackTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_PACK_SUPPLIED");
const suppliedOptimizedPackTasks = copy(fixture.tasks);
suppliedOptimizedPackTasks[0].optimizedRequest.visualConstraintPack = { artifact: "caller_supplied" };
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: suppliedOptimizedPackTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_PACK_SUPPLIED");
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: fixture.tasks.slice(0, 5) }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_BATCH_ENVELOPE_INVALID");
const duplicateTasks = copy(fixture.tasks);
duplicateTasks[1].taskId = duplicateTasks[0].taskId;
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: duplicateTasks }, {
  reviewerId: "task_batch_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_ID_DUPLICATE");

const artifact = compileVisualConstraintPack(fixture.dependencies, fixture.authority);
const pack = validateVisualConstraintPack(copy(artifact), fixture.dependencies, fixture.authority);
const rules = ruleList(pack);
expect(Object.isFrozen(pack) && Object.isFrozen(pack.identityLocks), "Validated constraint packs must be deeply frozen");
expect(VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION === "visual-constraint-pack-v2"
  && VISUAL_CONSTRAINT_COMPILER_VERSION === "visual-constraint-compiler-v2"
  && pack.schemaVersion === VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION
  && pack.compilerVersion === VISUAL_CONSTRAINT_COMPILER_VERSION, "Constraint pack must carry exact v2 versions");
expect(rules.length >= 15 && rules.length <= 30, "Constraint pack must contain 15-30 real rules");
expect(pack.taskId === fixture.selectedTask.taskId && pack.category === fixture.selectedTask.category && pack.slotId === "hero", "Pack scope must come from the authenticated task");
expect(pack.parentArtifactDigests.length === 8 && artifact.parentDigests.join("|") === pack.parentArtifactDigests.join("|"), "Pack envelope and payload must bind the complete eight-artifact resolved Gate 2 chain");
expect(pack.ruleDigest === contentDigest(Object.fromEntries([
  "identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"
].map((section) => [section, pack[section]]))), "Pack rule digest must bind canonical sections");
expect(pack.identityLocks.some((rule) => rule.sourceRef === "brand_name"), "Real canonical registry facts must compile");
expect(pack.requiredVisuals.some((rule) => rule.sourceRef === "fabe_001") && pack.copyRules.some((rule) => rule.sourceRef === "fabe_001"), "Signed FABE must compile to visual and copy rules");
expect(pack.compositionTargets.some((rule) => rule.sourceRef === "slot:hero"), "Required slot composition coverage must survive the 30-rule budget");
expect(!pack.compositionTargets.some((rule) => rule.fieldId === "D02.F011"), "Inference annotations must never become composition targets when lower-priority style rules are budgeted out");
expect(pack.evaluationRules.some((rule) => rule.fieldId === "D03.F020")
  && !pack.compositionTargets.some((rule) => rule.fieldId === "D03.F020"), "Evaluation annotations must not become composition targets");
expect(!rules.some((rule) => rule.code === "annotation_D01.F002"), "Fact annotations must not override authoritative facts");
expect(pack.evaluationRules.some((rule) => rule.code === "evaluate_no_pattern_control")
  && !rules.some((rule) => rule.sourceRef?.startsWith("pattern:")),
"Beauty-area tasks without reviewed cards must use a no-pattern control without injecting pattern rules");
expect(COMMON_PRODUCT_IDENTITY_LOCKS.every((lock) => pack.identityLocks.some((rule) => rule.code === `identity_lock_${lock}`))
  && Object.values(fixture.factRegistry.byId).filter((fact) => fact.lockLevel === "exact").every((fact) => pack.identityLocks.some((rule) => rule.code === `fact_${fact.factId}`)),
"The 30-rule budget must retain every hard product identity requirement");
expect(getSlotSkill("hero").negativeElements.every((code) => pack.negativeConstraints.some((rule) => rule.code === code))
  && pack.evaluationRules.some((rule) => rule.code === "evaluate_identity_preserved")
  && pack.evaluationRules.some((rule) => rule.code === "evaluate_slot_composition"),
"The 30-rule budget must retain required compliance negatives and fidelity evaluation coverage");
expect(artifact.parentDigests.includes(fixture.annotationBatchArtifact.payloadDigest)
  && artifact.parentDigests.includes(fixture.leftAnnotationArtifact.payloadDigest)
  && artifact.parentDigests.includes(fixture.rightAnnotationArtifact.payloadDigest)
  && artifact.parentDigests.includes(fixture.annotationAgreementArtifact.payloadDigest)
  && pack.sourceIndex.some((source) => source.sourceType === "annotation" && source.parentArtifactDigest === fixture.annotationBatchArtifact.payloadDigest),
"The pack must retain resolved Gate 2 ancestry and selected annotation provenance");
expect(!rules.some((rule) => rule.section !== "negativeConstraints" && /competitor|reference logo|reference package/i.test(rule.text)), "Competitor identity, brand, and copy must not enter own-product constraints");
const lowestFactPriority = Math.min(...pack.identityLocks.filter((rule) => rule.sourceRef in fixture.factRegistry.byId).map((rule) => rule.priority));
const highestNonFactPriority = Math.max(...rules.filter((rule) => !(rule.sourceRef in fixture.factRegistry.byId)).map((rule) => rule.priority));
expect(lowestFactPriority > highestNonFactPriority, "Product facts must outrank platform, slot, approved pattern, and style rules");
expect(rules.every((rule) => pack.sourceIndex.some((source) => source.sourceRef === rule.sourceRef)), "Every rule must retain a verified source reference");

const alteredById = copy(fixture.dependencies);
alteredById.factRegistry.byId.brand_name.value = "FORGED";
expectError(() => compileVisualConstraintPack(alteredById, fixture.authority), "VISUAL_CONSTRAINT_FACT_REGISTRY_INVALID");
const tampered = copy(artifact);
tampered.payload.copyRules[0].text = "cures disease";
expectError(() => validateVisualConstraintPack(tampered, fixture.dependencies, fixture.authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
const forgedDigest = copy(artifact);
forgedDigest.payload.copyRules[0].text = "cures disease";
forgedDigest.payload.ruleDigest = contentDigest(Object.fromEntries([
  "identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"
].map((section) => [section, forgedDigest.payload[section]])));
forgedDigest.payloadDigest = contentDigest(forgedDigest.payload);
expectError(() => validateVisualConstraintPack(forgedDigest, fixture.dependencies, fixture.authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
const oversized = copy(artifact);
while (ruleList(oversized.payload).length < 31) {
  const source = oversized.payload.styleDirections[0] || oversized.payload.compositionTargets[0];
  oversized.payload.styleDirections.push({ ...copy(source), code: `resigned_oversized_${ruleList(oversized.payload).length}` });
}
oversized.payload.ruleDigest = contentDigest(Object.fromEntries([
  "identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"
].map((section) => [section, oversized.payload[section]])));
const resignedOversized = fixture.authority.sign({ ...oversized, payload: oversized.payload });
expectError(() => validateVisualConstraintPack(resignedOversized, fixture.dependencies, fixture.authority), "VISUAL_CONSTRAINT_RULE_COUNT_INVALID");
const overflowFixture = createVisualConstraintFixture({ mandatoryOverflow: true });
expectError(() => compileVisualConstraintPack(overflowFixture.dependencies, overflowFixture.authority), "VISUAL_CONSTRAINT_MANDATORY_OVERFLOW");
const wrongAuthority = createHmacArtifactAuthority({ keyId: "wrong-task-4-key", secret: "wrong-task-4-secret" });
expectError(() => validateVisualConstraintPack(artifact, fixture.dependencies, wrongAuthority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectError(() => validateVisualConstraintPack(artifact, { ...fixture.dependencies, taskId: fixture.tasks[1].taskId }, fixture.authority), "VISUAL_CONSTRAINT_TASK_INVALID");
const wrongManifest = copy(fixture.dependencies);
wrongManifest.preparedManifestArtifact.payload.samples[0].normalizedCategory = "home";
expectError(() => validateVisualConstraintPack(artifact, wrongManifest, fixture.authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");

const browTask = fixture.tasks.find((task) => task.category === "brow");
const browDependencies = {
  ...fixture.dependencies,
  taskId: browTask.taskId
};
const browPack = validateVisualConstraintPack(compileVisualConstraintPack(browDependencies, fixture.authority), browDependencies, fixture.authority);
expect(browPack.evaluationRules.some((rule) => rule.code === "evaluate_no_pattern_control"), "Beauty-area scopes without reviewed cards must compile an explicit signed no-pattern control");

const collisionFixture = createVisualConstraintFixture({ claimId: "brand_name" });
const collisionPack = validateVisualConstraintPack(
  compileVisualConstraintPack(collisionFixture.dependencies, collisionFixture.authority),
  collisionFixture.dependencies,
  collisionFixture.authority
);
const collisionRules = ruleList(collisionPack).filter((rule) => rule.sourceRef === "brand_name");
const collisionFabeKey = `fabe:${collisionFixture.fabeApprovalArtifact.payloadDigest}:brand_name`;
expect(collisionRules.some((rule) => rule.sourceKey === "fact:brand_name")
  && collisionRules.some((rule) => rule.sourceKey === collisionFabeKey), "Fact and FABE refs must have collision-free typed source identities");
const indexedSourceKeys = collisionPack.sourceIndex.map((source) => source.sourceKey);
const referencedSourceKeys = [...new Set(ruleList(collisionPack).map((rule) => rule.sourceKey))];
expect(indexedSourceKeys.length === new Set(indexedSourceKeys).size
  && indexedSourceKeys.length === referencedSourceKeys.length
  && referencedSourceKeys.every((sourceKey) => indexedSourceKeys.includes(sourceKey)), "Source index and rule source identities must form an exact bijection");
expect(collisionPack.sourceIndex.some((source) => source.sourceKey === "fact:brand_name" && source.sourceType === "fact")
  && collisionPack.sourceIndex.some((source) => source.sourceKey === collisionFabeKey && source.parentArtifactDigest === collisionFixture.fabeApprovalArtifact.payloadDigest), "Fact and FABE provenance must survive a colliding claim ID");

expectError(() => createVisualConstraintFixture({ includeExtraFabe: true }), "VISUAL_TASK_PARENT_COVERAGE_INVALID");

const ordinaryParents = {
  preparedManifestArtifact: fixture.preparedManifestArtifact,
  fabeApprovalArtifacts: fixture.fabeApprovalArtifacts,
  annotationBatchArtifact: fixture.leftAnnotationArtifact,
  patternSelectionArtifacts: fixture.taskBatchParents.patternSelectionArtifacts
};
const ordinaryTasks = copy(fixture.tasks);
ordinaryTasks.forEach((task) => { task.annotationBatchDigest = fixture.leftAnnotationArtifact.payloadDigest; });
expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: ordinaryTasks }, {
  reviewerId: "ordinary_task_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
}, ordinaryParents, fixture.authority), "VISUAL_TASK_RESOLVED_ANNOTATION_REQUIRED");
expectError(() => validateTaskBatchArtifact(fixture.taskBatchArtifact, ordinaryParents, fixture.authority), "VISUAL_TASK_RESOLVED_ANNOTATION_REQUIRED");
const ordinaryDependencies = {
  taskId: fixture.selectedTask.taskId,
  factRegistry: fixture.factRegistry,
  preparedManifestArtifact: fixture.preparedManifestArtifact,
  fabeApprovalArtifacts: fixture.fabeApprovalArtifacts,
  annotationBatchArtifact: fixture.leftAnnotationArtifact,
  taskBatchArtifact: fixture.taskBatchArtifact,
  patternSelectionArtifacts: fixture.taskBatchParents.patternSelectionArtifacts
};
expectError(() => compileVisualConstraintPack(ordinaryDependencies, fixture.authority), "VISUAL_CONSTRAINT_RESOLVED_ANNOTATION_REQUIRED");
const signedOrdinaryTaskArtifact = fixture.authority.sign({
  artifactType: fixture.taskBatchArtifact.artifactType,
  payloadSchemaVersion: fixture.taskBatchArtifact.payloadSchemaVersion,
  payload: { platform: "TEMU", tasks: ordinaryTasks },
  parentDigests: fixture.taskBatchArtifact.parentDigests,
  reviewerId: "ordinary_task_reviewer",
  signedAt: "2026-08-04T04:00:00.000Z"
});
expectError(() => buildExperimentMatrix(signedOrdinaryTaskArtifact, {
  candidatesPerArm: 3,
  secret: "ordinary-matrix-secret",
  reviewerId: "ordinary_matrix_reviewer",
  signedAt: "2026-08-05T00:00:00.000Z",
  taskBatchParents: ordinaryParents
}, fixture.authority), "VISUAL_TASK_RESOLVED_ANNOTATION_REQUIRED");

const collationFixture = createVisualConstraintFixture({ claimIds: ["ä_claim", "z_claim"] });
const canonicalCollationArtifact = compileVisualConstraintPack(collationFixture.dependencies, collationFixture.authority);
const originalLocaleCompare = String.prototype.localeCompare;
let reversedCollationArtifact;
try {
  String.prototype.localeCompare = function reverseLocaleCompare(other) {
    return -originalLocaleCompare.call(this, other);
  };
  reversedCollationArtifact = compileVisualConstraintPack(collationFixture.dependencies, collationFixture.authority);
} finally {
  String.prototype.localeCompare = originalLocaleCompare;
}
expect(JSON.stringify(reversedCollationArtifact.payload) === JSON.stringify(canonicalCollationArtifact.payload)
  && reversedCollationArtifact.payloadDigest === canonicalCollationArtifact.payloadDigest, "Canonical compilation must not depend on host locale collation");

const duplicateFabeFixture = createVisualConstraintFixture({ duplicateSelectedFabe: true });
const duplicateFabePack = validateVisualConstraintPack(
  compileVisualConstraintPack(duplicateFabeFixture.dependencies, duplicateFabeFixture.authority),
  duplicateFabeFixture.dependencies,
  duplicateFabeFixture.authority
);
const duplicateFabeRules = ruleList(duplicateFabePack).filter((rule) => rule.sourceRef === "fabe_001");
const duplicateFabeSources = duplicateFabePack.sourceIndex.filter((source) => source.sourceType === "fabe" && source.sourceRef === "fabe_001");
const selectedFabeDigests = duplicateFabeFixture.selectedFabeApprovalArtifacts.map((parent) => parent.payloadDigest).sort();
expect(new Set(duplicateFabeRules.map((rule) => rule.sourceKey)).size === 1
  && duplicateFabeRules.length === 2
  && duplicateFabePack.parentArtifactDigests.filter((digest) => selectedFabeDigests.includes(digest)).length === 2,
"The 30-rule budget must select one complete deterministic same-ID FABE pair while retaining both authenticated approval parents");
expect(duplicateFabeSources.length === 1
  && duplicateFabeSources[0].sourceKey === `fabe:${duplicateFabeSources[0].parentArtifactDigest}:fabe_001`
  && selectedFabeDigests.includes(duplicateFabeSources[0].parentArtifactDigest),
"The exact source index must contain only the selected artifact-qualified FABE identity");

console.log(JSON.stringify({
  ok: true,
  tasks: validatedBatch.tasks.length,
  categories: new Set(validatedBatch.tasks.map((task) => task.category)).size,
  rules: rules.length,
  taskParents: fixture.taskBatchArtifact.parentDigests.length,
  packParents: artifact.parentDigests.length,
  budget: { minimum: 15, maximum: 30, rejectedSignedRuleCount: 31, mandatoryOverflowRejected: true },
  resolvedOnly: { taskCreate: true, taskValidate: true, packCompile: true, matrixBuild: true }
}, null, 2));
