const { contentDigest } = require("../visualOntology/artifactSchema");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { buildFactRegistry, validateFactRegistry } = require("../services/promptFactRegistry");
const { validateAnnotationBatchArtifact } = require("../visualOntology/annotationSchema");
const { adaptAnnotationToConstraints } = require("../visualOntology/annotationConstraintAdapter");
const { validatePreparedManifestArtifact } = require("../visualOntology/sampleManifest");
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
const annotationBatch = validateAnnotationBatchArtifact(fixture.annotationBatchArtifact, fixture.preparedManifestArtifact, fixture.authority);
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

const invalidCategoryTasks = copy(fixture.tasks);
invalidCategoryTasks[0].category = "home";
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
expect(rules.length >= 15 && rules.length <= 70, "Constraint pack must contain 15-70 real rules");
expect(pack.taskId === fixture.selectedTask.taskId && pack.category === "cosmetics" && pack.slotId === "hero", "Pack scope must come from the authenticated task");
expect(pack.parentArtifactDigests.length === 5 && artifact.parentDigests.join("|") === pack.parentArtifactDigests.join("|"), "Pack envelope and payload must bind five verified parent artifacts");
expect(pack.ruleDigest === contentDigest(Object.fromEntries([
  "identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"
].map((section) => [section, pack[section]]))), "Pack rule digest must bind canonical sections");
expect(pack.identityLocks.some((rule) => rule.sourceRef === "brand_name"), "Real canonical registry facts must compile");
expect(pack.requiredVisuals.some((rule) => rule.sourceRef === "fabe_001") && pack.copyRules.some((rule) => rule.sourceRef === "fabe_001"), "Signed FABE must compile to visual and copy rules");
expect(pack.compositionTargets.some((rule) => rule.fieldId === "D03.F019"), "Observed composition annotations must compile");
expect(pack.styleDirections.some((rule) => rule.fieldId === "D02.F011")
  && !pack.compositionTargets.some((rule) => rule.fieldId === "D02.F011"), "Inference annotations must not become composition targets");
expect(pack.evaluationRules.some((rule) => rule.fieldId === "D03.F020")
  && !pack.compositionTargets.some((rule) => rule.fieldId === "D03.F020"), "Evaluation annotations must not become composition targets");
expect(!rules.some((rule) => rule.code === "annotation_D01.F002"), "Fact annotations must not override authoritative facts");
expect(pack.negativeConstraints.some((rule) => rule.code === "competitor_identity"), "Approved pattern competitor identity must remain a negative constraint");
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
const wrongAuthority = createHmacArtifactAuthority({ keyId: "wrong-task-4-key", secret: "wrong-task-4-secret" });
expectError(() => validateVisualConstraintPack(artifact, fixture.dependencies, wrongAuthority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");
expectError(() => validateVisualConstraintPack(artifact, { ...fixture.dependencies, taskId: fixture.tasks[1].taskId }, fixture.authority), "VISUAL_CONSTRAINT_TASK_INVALID");
const wrongManifest = copy(fixture.dependencies);
wrongManifest.preparedManifestArtifact.payload.samples[0].normalizedCategory = "home";
expectError(() => validateVisualConstraintPack(artifact, wrongManifest, fixture.authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID");

const homeTask = fixture.tasks.find((task) => task.category === "home");
const homeDependencies = {
  ...fixture.dependencies,
  taskId: homeTask.taskId
};
const homePack = validateVisualConstraintPack(compileVisualConstraintPack(homeDependencies, fixture.authority), homeDependencies, fixture.authority);
expect(homePack.evaluationRules.some((rule) => rule.code === "evaluate_no_pattern_control"), "Unsupported scopes must compile an explicit signed no-pattern control");

console.log(JSON.stringify({
  ok: true,
  tasks: validatedBatch.tasks.length,
  categories: new Set(validatedBatch.tasks.map((task) => task.category)).size,
  rules: rules.length,
  taskParents: fixture.taskBatchArtifact.parentDigests.length,
  packParents: artifact.parentDigests.length
}, null, 2));
