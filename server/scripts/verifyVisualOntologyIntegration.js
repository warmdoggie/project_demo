const { buildFactRegistry } = require("../services/promptFactRegistry");
const { contentDigest } = require("../visualOntology/artifactSchema");
const annotationSchema = require("../visualOntology/annotationSchema");
const {
  createAnnotationAgreementArtifact,
  createAnnotationBatchArtifact,
  createResolvedAnnotationBatchArtifact,
  enumerateApplicabilityContexts,
  selectApplicableFields,
  validateResolvedAnnotationBatchArtifact
} = annotationSchema;
const { compareAnnotationBatches } = require("../visualOntology/annotationAgreement");
const { getOntologyCatalog } = require("../visualOntology/ontologyCatalog");
const sampleManifest = require("../visualOntology/sampleManifest");
const patternCatalog = require("../visualOntology/patternCatalog");
const { evaluateCandidate, validateEvaluationArtifact } = require("../visualOntology/pilotEvaluator");
const pilotRunner = require("./runVisualOntologyPilot");
const { createVisualConstraintFixture } = require("./fixtures/promptVisualConstraintInput");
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
  calculateExperimentOutcome
} = require("../visualOntology/pilotExperiment");
const { createTaskBatchArtifact } = require("../visualOntology/taskBatch");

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

let authenticatedFixture;
function getAuthenticatedFixture() {
  if (authenticatedFixture) return authenticatedFixture;
  const fixture = createVisualConstraintFixture();
  const leftAnnotationArtifact = fixture.annotationBatchArtifact;
  const rightBatch = {
    schemaVersion: leftAnnotationArtifact.payload.schemaVersion,
    ontologyVersion: leftAnnotationArtifact.payload.ontologyVersion,
    mode: leftAnnotationArtifact.payload.mode,
    annotatorId: "integration_annotator_right",
    records: copy(leftAnnotationArtifact.payload.records)
  };
  const rightAnnotationArtifact = createAnnotationBatchArtifact(rightBatch, {
    reviewerId: "integration_annotation_reviewer",
    signedAt: "2026-08-05T05:00:00.000Z"
  }, fixture.preparedManifestArtifact, fixture.authority);
  const agreementInput = {
    preparedManifestArtifact: fixture.preparedManifestArtifact,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    adjudication: { status: "approved", resolutions: [] }
  };
  const annotationAgreementArtifact = createAnnotationAgreementArtifact(agreementInput, {
    reviewerId: "integration_gate_2_reviewer",
    signedAt: "2026-08-05T05:10:00.000Z"
  }, fixture.authority);
  const resolvedInput = {
    preparedManifestArtifact: fixture.preparedManifestArtifact,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    agreementArtifact: annotationAgreementArtifact
  };
  const resolvedAnnotationArtifact = createResolvedAnnotationBatchArtifact(resolvedInput, fixture.authority);
  const taskBatchParents = {
    ...fixture.taskBatchParents,
    annotationBatchArtifact: resolvedAnnotationArtifact,
    annotationSourceArtifacts: [leftAnnotationArtifact, rightAnnotationArtifact],
    annotationAgreementArtifact
  };
  const facts = {
    productName: "NOVA Lip Gloss",
    brand: "NOVA",
    packageText: ["NOVA"],
    sourceAssetIds: ["asset_product_001"],
    skus: [{ id: "03", label: "03 Rose", color: "silver", specification: "5 ml" }]
  };
  const tasks = fixture.tasks.map((task) => ({
    ...task,
    annotationBatchDigest: resolvedAnnotationArtifact.payloadDigest,
    baselineInput: { ...task.baselineInput, facts, registry: fixture.factRegistry }
  }));
  const taskBatchArtifact = createTaskBatchArtifact({ platform: "TEMU", tasks }, {
    reviewerId: "integration_task_reviewer",
    signedAt: "2026-08-05T05:20:00.000Z"
  }, taskBatchParents, fixture.authority);
  authenticatedFixture = {
    ...fixture,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    annotationAgreementArtifact,
    resolvedInput,
    resolvedAnnotationArtifact,
    taskBatchParents,
    tasks,
    taskBatchArtifact
  };
  return authenticatedFixture;
}

function checkFabeArtifact() {
  expectError(() => createFabeRegistry([
    { claimId: "claim_1", feature: "A", advantage: "B", benefit: "C", evidence: [{ type: "product_fact", ref: "product_name" }], claimType: "unique", priority: "primary" },
    { claimId: " claim_1 ", feature: "D", advantage: "E", benefit: "F", evidence: [{ type: "product_fact", ref: "brand_name" }], claimType: "common", priority: "secondary" }
  ]), "FABE_CLAIM_ID_DUPLICATE", "Whitespace-equivalent claim IDs must collide");

  const registry = buildFactRegistry({ productName: "NOVA Lip Gloss", brand: "NOVA", packageText: ["NOVA"] });
  const pending = createFabeRegistry([
    { claimId: " claim_1 ", feature: " 45-degree tip ", advantage: " precise edge ", benefit: " controlled application ", evidence: [{ type: "product_fact", ref: " product_name " }], claimType: "unique", priority: "primary" }
  ]);
  const approved = approveFabeEntries(pending, {
    approvedClaimIds: ["claim_1"],
    factRegistry: registry,
    productFactDigest: contentDigest(registry),
    reviewId: "review_001",
    reviewerId: "operator_001",
    reviewedAt: "2026-08-03T00:00:00.000Z"
  }, getAuthenticatedFixture().authority);
  const serialized = copy(approved);
  expect(selectApprovedFabe(serialized, getAuthenticatedFixture().authority).length === 1, "Serializable FABE approval must survive JSON roundtrip");
  const tampered = copy(serialized);
  tampered.payload.claims[0].benefit = "cures disease";
  expectError(() => selectApprovedFabe(tampered, getAuthenticatedFixture().authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Altered approved content must fail signature validation");
  const forged = copy(pending);
  forged[0].status = "approved";
  forged[0].source = "user_verified";
  expectError(() => selectApprovedFabe(forged, getAuthenticatedFixture().authority), "VISUAL_ARTIFACT_SCHEMA_INVALID", "Status strings alone must not authorize a claim");
}

function checkCanonicalFactAndAnnotationAdapter() {
  const registry = buildFactRegistry({ productName: "NOVA Lip Gloss", brand: "NOVA", packageText: ["NOVA"] });
  expect(Array.isArray(registry.facts) && registry.byId.product_name.value === "NOVA Lip Gloss", "Real prompt fact registry must retain facts and byId");
  expect(Object.isFrozen(registry) && Object.isFrozen(registry.facts) && Object.isFrozen(registry.byId.product_name), "Canonical fact registry must be deeply immutable");

  const fixture = getAuthenticatedFixture();
  const verified = copy(validateResolvedAnnotationBatchArtifact(fixture.resolvedAnnotationArtifact, fixture.resolvedInput, fixture.authority));
  const record = verified.records[0];
  const preparedManifest = fixture.preparedManifestArtifact.payload;
  const context = {
    sampleId: record.sampleId,
    category: record.context.category,
    slotId: record.context.slotId,
    manifestDigest: fixture.preparedManifestArtifact.payloadDigest,
    preparedManifest
  };
  const valuesById = new Map([
    ["D03.F019", { state: "observed", value: 0.68 }],
    ["D12.F089", { state: "observed", value: "minimal" }],
    ["D14.F103", { state: "observed", value: "high" }]
  ]);
  for (const [fieldId, value] of valuesById) {
    Object.assign(record.values.find((entry) => entry.fieldId === fieldId), value, {
      confidence: 0.9,
      evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }],
      note: ""
    });
  }
  const adapted = adaptAnnotationToConstraints(verified, context);
  expect(adapted.compositionTargets.some((rule) => rule.fieldId === "D03.F019"), "Observable composition fields must map to composition targets");
  expect(adapted.styleDirections.some((rule) => rule.fieldId === "D12.F089"), "Inference fields must map to style directions");
  expect(adapted.evaluationRules.some((rule) => rule.fieldId === "D14.F103"), "Evaluation fields must map to evaluation rules");
  expect(!adapted.compositionTargets.some((rule) => ["D12.F089", "D14.F103"].includes(rule.fieldId)), "Inference and evaluation fields must never be misclassified as composition");

  const invalidEnum = copy(verified);
  invalidEnum.records[0].values.find((entry) => entry.fieldId === "D12.F089").value = "medical miracle";
  expectError(() => adaptAnnotationToConstraints(invalidEnum, context), "VISUAL_ANNOTATION_VALUE_TYPE_INVALID", "Ontology enums must reject unlisted values");
}

function checkPrivateMappingBijection() {
  const fixture = getAuthenticatedFixture();
  const matrixOptions = {
    candidatesPerArm: 3,
    secret: "integration-secret",
    reviewerId: "integration_matrix_reviewer",
    signedAt: "2026-08-05T05:30:00.000Z",
    taskBatchParents: fixture.taskBatchParents
  };
  const matrices = buildExperimentMatrix(fixture.taskBatchArtifact, matrixOptions, fixture.authority);
  const publicArtifact = copy(matrices.publicArtifact);
  const privateArtifact = copy(matrices.privateArtifact);
  privateArtifact.payload.privateMapping[privateArtifact.payload.privateMapping.length - 1] = copy(privateArtifact.payload.privateMapping[0]);
  const matrixBindingDigest = contentDigest({
    publicCells: publicArtifact.payload.cells,
    publicPairs: publicArtifact.payload.pairs,
    privateMapping: privateArtifact.payload.privateMapping
  });
  publicArtifact.payload.matrixBindingDigest = matrixBindingDigest;
  privateArtifact.payload.matrixBindingDigest = matrixBindingDigest;
  const resignedPublic = fixture.authority.sign({ ...publicArtifact, payload: publicArtifact.payload });
  const resignedPrivate = fixture.authority.sign({ ...privateArtifact, payload: privateArtifact.payload });
  expectError(() => calculateExperimentOutcome({
    publicArtifact: resignedPublic,
    privateArtifact: resignedPrivate,
    ratingsArtifact: {},
    evaluationArtifacts: [],
    taskBatchArtifact: fixture.taskBatchArtifact,
    matrixOptions
  }, fixture.authority), "VISUAL_PILOT_MATRIX_INVALID", "Private mapping must be an exact cell bijection");
}

function checkApplicabilityEnvelope() {
  const contexts = enumerateApplicabilityContexts(getOntologyCatalog());
  expect(contexts.length === 640, `Applicability contract must enumerate 640 contexts, received ${contexts.length}`);
  contexts.forEach((context) => {
    const fields = selectApplicableFields(context);
    expect(fields.length >= 35 && fields.length <= 70, `${context.category}/${context.slotId} must activate 35-70 ontology fields, received ${fields.length}`);
  });
}

function checkAnnotationBatchContract() {
  const fixture = getAuthenticatedFixture();
  const compared = compareAnnotationBatches(fixture.leftAnnotationArtifact, fixture.rightAnnotationArtifact, {
    authority: fixture.authority,
    preparedManifestArtifact: fixture.preparedManifestArtifact
  });
  expect(compared.reports.length === 30 && compared.summary.sampleCoverage === 1 && compared.summary.medianReviewMinutes.combined > 0,
    "Signed batch agreement must report complete paired coverage and review time");
  const incomplete = {
    schemaVersion: fixture.leftAnnotationArtifact.payload.schemaVersion,
    ontologyVersion: fixture.leftAnnotationArtifact.payload.ontologyVersion,
    mode: fixture.leftAnnotationArtifact.payload.mode,
    annotatorId: "incomplete_annotator",
    records: []
  };
  expectError(() => createAnnotationBatchArtifact(incomplete, {
    reviewerId: "integration_annotation_reviewer",
    signedAt: "2026-08-05T05:05:00.000Z"
  }, fixture.preparedManifestArtifact, fixture.authority), "VISUAL_ANNOTATION_BATCH_ENVELOPE_INVALID", "Incomplete real-pilot batches must be rejected before signing");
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
  const fixture = getAuthenticatedFixture();
  const matrixOptions = {
    candidatesPerArm: 3,
    secret: "integration-evaluator-secret",
    reviewerId: "integration_matrix_reviewer",
    signedAt: "2026-08-05T05:30:00.000Z",
    taskBatchParents: fixture.taskBatchParents
  };
  const publicArtifact = buildExperimentMatrix(fixture.taskBatchArtifact, matrixOptions, fixture.authority).publicArtifact;
  const publicLabel = publicArtifact.payload.cells[0].publicLabel;
  const vector = evaluateCandidate({
    candidateId: "integration_candidate",
    publicLabel,
    publicArtifact,
    fidelityFindings: [],
    scores: { taskCompletion: 4, visualQuality: 4, commercialReadiness: 4, referencePatternMatch: 3, suiteConsistency: null },
    evidenceRefs: ["evidence://integration/full-image"],
    evaluatorId: "integration_evaluator",
    evaluatedAt: "2026-08-05T05:40:00.000Z"
  }, fixture.authority);
  expect(vector.artifactType === "signed-evaluation-vector-v2" && /^[a-f0-9]{64}$/.test(vector.payloadDigest), "Evaluator vectors must carry a deterministic signed content digest");
  const tampered = copy(vector);
  tampered.payload.taskCompletion = 5;
  expectError(() => validateEvaluationArtifact(tampered, publicArtifact, fixture.authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Tampered evaluator vectors must be rejected");
}

function checkBatchPromptCompileContract() {
  expect(typeof pilotRunner.compileTaskBatch === "function", "Runner must expose the real 6-12 task batch compiler");
  const fixture = getAuthenticatedFixture();
  expectError(() => createTaskBatchArtifact({ platform: "TEMU", tasks: [] }, {
    reviewerId: "integration_task_reviewer",
    signedAt: "2026-08-05T05:20:00.000Z"
  }, fixture.taskBatchParents, fixture.authority), "VISUAL_TASK_BATCH_ENVELOPE_INVALID", "Task signing must reject batches outside 6-12 tasks");
  const output = pilotRunner.compileTaskBatch({
    taskBatchArtifact: fixture.taskBatchArtifact,
    taskBatchParents: fixture.taskBatchParents,
    matrixOptions: {
      candidatesPerArm: 3,
      secret: "integration-compile-secret",
      reviewerId: "integration_matrix_reviewer",
      signedAt: "2026-08-05T05:30:00.000Z"
    }
  }, fixture.authority);
  expect(output.tasks.length === 6 && new Set(output.tasks.map((task) => task.category)).size >= 3, "Runner must compile 6-12 tasks across at least three categories");
  output.tasks.forEach((task) => {
    expect(task.baseline.executionPackage.renderedPromptText !== task.optimized.executionPackage.renderedPromptText && task.baseline.fingerprint !== task.optimized.fingerprint, "Each task must emit real baseline and optimized prompt execution packages");
    expect(task.baseline.executionPackage.versions.compilerVersion === require("../services/promptExecutionPackage").PROMPT_COMPILER_VERSION, "Runner must emit the actual prompt compiler version");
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
