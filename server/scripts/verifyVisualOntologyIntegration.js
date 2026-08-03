const { buildFactRegistry } = require("../services/promptFactRegistry");
const annotationSchema = require("../visualOntology/annotationSchema");
const { selectApplicableFields } = annotationSchema;
const sampleManifest = require("../visualOntology/sampleManifest");
const patternCatalog = require("../visualOntology/patternCatalog");
const { evaluateCandidate } = require("../visualOntology/pilotEvaluator");
const pilotRunner = require("./runVisualOntologyPilot");
const {
  approveFabeEntries,
  createFabeRegistry,
  selectApprovedFabe
} = require("../visualOntology/fabeRegistry");
let adaptAnnotationToConstraints;
try {
  ({ adaptAnnotationToConstraints } = require("../visualOntology/annotationConstraintAdapter"));
} catch {
  adaptAnnotationToConstraints = undefined;
}
const {
  buildExperimentMatrix,
  blindExperimentMatrix,
  calculateExperimentOutcome
} = require("../visualOntology/pilotExperiment");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function expectError(action, code, message) {
  let error;
  try {
    action();
  } catch (caught) {
    error = caught;
  }
  expect(error && error.code === code, `${message}: expected ${code}, received ${error?.code}`);
}

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function checkFabeArtifact() {
  expectError(() => createFabeRegistry([
    { claimId: "claim_1", feature: "A", advantage: "B", benefit: "C", evidence: [{ type: "product_fact", ref: "product_name" }], claimType: "unique", priority: "primary" },
    { claimId: " claim_1 ", feature: "D", advantage: "E", benefit: "F", evidence: [{ type: "product_fact", ref: "brand_name" }], claimType: "common", priority: "secondary" }
  ]), "FABE_CLAIM_ID_DUPLICATE", "Whitespace-equivalent claim IDs must collide");

  const pending = createFabeRegistry([
    { claimId: " claim_1 ", feature: " 45-degree tip ", advantage: " precise edge ", benefit: " controlled application ", evidence: [{ type: "product_fact", ref: " product_name " }], claimType: "unique", priority: "primary" }
  ]);
  const approved = approveFabeEntries(pending, {
    approvedClaimIds: ["claim_1"],
    reviewId: "review_001",
    reviewer: "operator_001",
    reviewedAt: "2026-08-03T00:00:00.000Z"
  });
  const serialized = copy(approved);
  expect(selectApprovedFabe(serialized).length === 1, "Serializable FABE approval must survive JSON roundtrip");
  const tampered = copy(serialized);
  tampered[0].benefit = "cures disease";
  expectError(() => selectApprovedFabe(tampered), "FABE_APPROVAL_DIGEST_INVALID", "Altered approved content must fail digest validation");
  const forged = copy(pending);
  forged[0].status = "approved";
  forged[0].source = "user_verified";
  expectError(() => selectApprovedFabe(forged), "FABE_APPROVAL_ARTIFACT_REQUIRED", "Status strings alone must not authorize a claim");
}

function checkCanonicalFactAndAnnotationAdapter() {
  const registry = buildFactRegistry({ productName: "NOVA Lip Gloss", brand: "NOVA", packageText: ["NOVA"] });
  expect(Array.isArray(registry.facts) && registry.byId.product_name.value === "NOVA Lip Gloss", "Real prompt fact registry must retain facts and byId");
  expect(Object.isFrozen(registry) && Object.isFrozen(registry.facts) && Object.isFrozen(registry.byId.product_name), "Canonical fact registry must be deeply immutable");

  const context = { category: "cosmetics", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
  const valuesById = new Map([
    ["D03.F019", { fieldId: "D03.F019", state: "observed", value: 0.68, confidence: 0.9, evidenceRegions: [{ x: 0.1, y: 0.1, width: 0.5, height: 0.5 }], note: "" }],
    ["D12.F089", { fieldId: "D12.F089", state: "observed", value: "minimal", confidence: 0.9, evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }], note: "" }],
    ["D14.F103", { fieldId: "D14.F103", state: "observed", value: "high", confidence: 0.9, evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }], note: "" }]
  ]);
  const record = {
    sampleId: "sample_001",
    ontologyVersion: "visual-ontology-v0.1",
    values: selectApplicableFields(context).map((field) => valuesById.get(field.fieldId) || ({
      fieldId: field.fieldId,
      state: "not_observable",
      value: null,
      confidence: 0,
      evidenceRegions: [],
      note: ""
    }))
  };
  const adapted = adaptAnnotationToConstraints(record, context);
  expect(adapted.compositionTargets.some((rule) => rule.fieldId === "D03.F019"), "Observable composition fields must map to composition targets");
  expect(adapted.styleDirections.some((rule) => rule.fieldId === "D12.F089"), "Inference fields must map to style directions");
  expect(adapted.evaluationRules.some((rule) => rule.fieldId === "D14.F103"), "Evaluation fields must map to evaluation rules");
  expect(!adapted.compositionTargets.some((rule) => ["D12.F089", "D14.F103"].includes(rule.fieldId)), "Inference and evaluation fields must never be misclassified as composition");

  const invalidEnum = copy(record);
  invalidEnum.values.find((entry) => entry.fieldId === "D12.F089").value = "medical miracle";
  expectError(() => adaptAnnotationToConstraints(invalidEnum, context), "VISUAL_ANNOTATION_VALUE_TYPE_INVALID", "Ontology enums must reject unlisted values");
}

function checkPrivateMappingBijection() {
  const tasks = Array.from({ length: 6 }, (_, index) => ({
    taskId: `task_${index + 1}`,
    category: ["cosmetics", "home", "electronics"][index % 3],
    slotId: "hero"
  }));
  const privateMatrix = blindExperimentMatrix(buildExperimentMatrix(tasks, { candidatesPerArm: 3 }), "integration-secret").privateMatrix;
  const damaged = copy(privateMatrix);
  damaged.privateMapping[damaged.privateMapping.length - 1] = {
    ...damaged.privateMapping[0],
    label: "ffffffffffffffff"
  };
  expectError(() => calculateExperimentOutcome(damaged, []), "VISUAL_PILOT_MATRIX_INVALID", "Private mapping must be an exact cell bijection");
}

function checkApplicabilityEnvelope() {
  const base = { category: "cosmetics", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
  const contexts = [
    ["no_copy", {}], ["copy", { category: "electronics", slotId: "specification_table", hasCopy: true }], ["person", { category: "apparel", slotId: "model", hasPerson: true }], ["props", { category: "home", slotId: "ambient_scene", hasProps: true }],
    ["suite", { isSuite: true }], ["comparison", { slotId: "comparison", isComparison: true }], ["sku", { slotId: "sku_series", isSkuSeries: true }],
    ["copy_person_props", { hasCopy: true, hasPerson: true, hasProps: true }],
    ["all_profiles", { hasCopy: true, hasPerson: true, hasProps: true, isSuite: true, isComparison: true, isSkuSeries: true }]
  ];
  contexts.forEach(([name, overrides]) => {
    const fields = selectApplicableFields({ ...base, ...overrides });
    expect(fields.length >= 35 && fields.length <= 70, `${name} must activate 35-70 ontology fields, received ${fields.length}`);
    Object.entries(overrides).filter(([, active]) => active === true).forEach(([key]) => {
      const tag = { hasCopy: "has_copy", hasPerson: "has_person", hasProps: "has_props", isSuite: "is_suite", isComparison: "is_comparison", isSkuSeries: "is_sku_series" }[key];
      expect(fields.some((field) => field.activationTags.includes(tag)), `${name} must retain active ${tag} fields`);
    });
  });
}

function checkAnnotationBatchContract() {
  expect(typeof annotationSchema.validateAnnotationBatch === "function", "Versioned annotation batch validator must exist");
  const context = { category: "cosmetics", slotId: "hero", hasCopy: false, hasPerson: false, hasProps: false, isSuite: false, isComparison: false, isSkuSeries: false };
  const values = selectApplicableFields(context).map((field) => ({ fieldId: field.fieldId, state: "not_observable", value: null, confidence: 0, evidenceRegions: [], note: "" }));
  const batch = annotationSchema.validateAnnotationBatch({
    schemaVersion: "visual-annotation-batch-v1",
    ontologyVersion: "visual-ontology-v0.1",
    mode: "synthetic",
    annotatorId: "annotator_a",
    records: [{ sampleId: "sample_001", ontologyVersion: "visual-ontology-v0.1", context, openDescription: "Synthetic product on a clean background", startedAt: "2026-08-03T00:00:00.000Z", completedAt: "2026-08-03T00:06:00.000Z", values }]
  });
  expect(batch.records.length === 1 && Object.isFrozen(batch.records[0]), "Annotation batches must validate real records and freeze normalized output");
  const right = copy(batch);
  right.annotatorId = "annotator_b";
  const compared = require("../visualOntology/annotationAgreement").compareAnnotationBatches(batch, right);
  expect(compared.summary.sampleCoverage === 1 && compared.summary.medianReviewMinutes.combined === 6, "Batch agreement must report paired coverage and median review time");
  const incomplete = copy(right);
  incomplete.records = [];
  expectError(() => require("../visualOntology/annotationAgreement").compareAnnotationBatches(batch, incomplete), "VISUAL_ANNOTATION_BATCH_INVALID", "Incomplete paired batches must be rejected");
}

function checkRealManifestAndSplitGraph() {
  expect(typeof sampleManifest.validateRealPilotManifest === "function", "Separate real-pilot manifest validator must exist");
  expectError(() => sampleManifest.validateRealPilotManifest({ samples: [] }), "SAMPLE_REAL_PILOT_ENVELOPE_INVALID", "Empty manifests must fail the real-pilot envelope");
  const fixture = copy(require("../fixtures/visual-ontology-pilot-fixtures.json"));
  fixture.manifest.samples[2].productFamilyId = "family_shared";
  fixture.manifest.samples[3].productFamilyId = "family_shared";
  expectError(() => sampleManifest.partitionByListing(fixture.manifest, fixture.splitAssignments), "SAMPLE_SPLIT_COMPONENT_LEAKAGE", "Product-family connected components must not cross splits");
}

function checkNoPatternControl() {
  expect(typeof patternCatalog.createNoPatternControl === "function", "Explicit no-pattern control factory must exist");
  const control = patternCatalog.createNoPatternControl({ category: "home", slotId: "hero", provenanceRef: "pilot:no-pattern-home", knownBiases: ["no-approved-home-pattern"] });
  expect(control.mode === "no_pattern_control" && Object.isFrozen(control), "Unsupported categories must use an immutable no-pattern control");
  expectError(() => patternCatalog.createNoPatternControl({ category: "cosmetics", slotId: "hero", provenanceRef: "pilot:bypass", knownBiases: ["bypass"] }), "VISUAL_PATTERN_CONTROL_INVALID", "A no-pattern control must not bypass an available approved card");
}

function checkEvaluatorDigestBinding() {
  const vector = evaluateCandidate({
    candidateId: "aaaaaaaaaaaaaaaa",
    fidelityFindings: [],
    scores: { taskCompletion: 4, visualQuality: 4, commercialReadiness: 4, referencePatternMatch: 3, suiteConsistency: null },
    evidence: [{ source: "blind_review", region: "full_image" }]
  });
  expect(vector.schemaVersion === "visual-evaluation-vector-v1" && /^[a-f0-9]{64}$/.test(vector.vectorDigest), "Evaluator vectors must carry a deterministic content digest");
  const tampered = copy(vector);
  tampered.taskCompletion = 5;
  expectError(() => require("../visualOntology/pilotEvaluator").validateEvaluationVector(tampered), "VISUAL_EVALUATION_VECTOR_DIGEST_INVALID", "Tampered evaluator vectors must be rejected");
}

function checkBatchPromptCompileContract() {
  expect(typeof pilotRunner.compileTaskBatch === "function", "Runner must expose the real 6-12 task batch compiler");
  expectError(() => pilotRunner.compileTaskBatch({ schemaVersion: "visual-pilot-task-batch-v1", preparedManifest: {}, tasks: [] }), "VISUAL_PILOT_TASK_BATCH_INVALID", "Runner compile must reject batches outside 6-12 tasks");
  const fixture = require("./fixtures/promptVisualConstraintInput");
  const categories = ["cosmetics", "cosmetics", "home", "home", "electronics", "electronics"];
  const tasks = categories.map((category, index) => {
    const constraintInput = fixture.visualConstraintInput({ category, pattern: category === "cosmetics" });
    const promptInput = fixture.promptInput();
    promptInput.registry = constraintInput.factRegistry;
    promptInput.constraints.category = category;
    return { taskId: `compile_task_${index + 1}`, category, slotId: "hero", promptInput, constraintInput };
  });
  const output = pilotRunner.compileTaskBatch({ schemaVersion: "visual-pilot-task-batch-v1", preparedManifest: tasks[0].constraintInput.preparedManifest, tasks });
  expect(output.taskCount === 6 && output.categories.join(",") === "cosmetics,electronics,home", "Runner must compile 6-12 tasks across at least three categories");
  output.tasks.forEach((task) => {
    expect(task.baseline.renderedPromptText !== task.optimized.renderedPromptText && task.baseline.inputFingerprint !== task.optimized.inputFingerprint, "Each task must emit real baseline and optimized prompt execution packages");
    expect(task.baseline.versions.compilerVersion === require("../services/promptExecutionPackage").PROMPT_COMPILER_VERSION, "Runner must emit the actual prompt compiler version");
    expect(!JSON.stringify(task).includes("privateMapping"), "Compile output must not contain private experiment mapping");
  });
}

const checks = [
  ["finding_1_fabe_artifact", checkFabeArtifact],
  ["finding_2_canonical_adapter", checkCanonicalFactAndAnnotationAdapter],
  ["finding_3_applicability_envelope", checkApplicabilityEnvelope],
  ["finding_4_annotation_batch", checkAnnotationBatchContract],
  ["finding_5_real_manifest_split_graph", checkRealManifestAndSplitGraph],
  ["finding_6_no_pattern_control", checkNoPatternControl],
  ["finding_7_mapping_bijection", checkPrivateMappingBijection],
  ["finding_7_evaluator_binding", checkEvaluatorDigestBinding],
  ["finding_8_batch_prompt_compile", checkBatchPromptCompileContract]
];
const failures = [];
for (const [name, check] of checks) {
  try {
    check();
  } catch (error) {
    failures.push({ name, code: error.code || null, message: error.message });
  }
}
if (failures.length) throw new Error(`Cross-task integration failures:\n${JSON.stringify(failures, null, 2)}`);
console.log(JSON.stringify({ ok: true, checks: checks.map(([name]) => name) }, null, 2));
