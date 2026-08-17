const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { contentDigest } = require("../visualOntology/artifactSchema");
const {
  createAnnotationAgreementArtifact,
  createAnnotationBatchArtifact,
  createResolvedAnnotationBatchArtifact,
  enumerateApplicabilityContexts,
  selectApplicableFields
} = require("../visualOntology/annotationSchema");
const { compareAnnotationBatches } = require("../visualOntology/annotationAgreement");
const { approveFabeEntries, createFabeRegistry, selectApprovedFabe } = require("../visualOntology/fabeRegistry");
const { VISUAL_CONSTRAINT_COMPILER_VERSION, VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION } = require("../visualOntology/constraintCompiler");
const { VISUAL_ONTOLOGY_VERSION, getOntologyCatalog } = require("../visualOntology/ontologyCatalog");
const { VISUAL_PATTERN_VERSION, createPatternSelectionArtifact, listPatterns } = require("../visualOntology/patternCatalog");
const { buildExperimentMatrix, calculateExperimentOutcome, createRatingsArtifact } = require("../visualOntology/pilotExperiment");
const { evaluateCandidate } = require("../visualOntology/pilotEvaluator");
const { createPreparedManifestArtifact, validatePreparedManifestArtifact } = require("../visualOntology/sampleManifest");
const { createTaskBatchArtifact } = require("../visualOntology/taskBatch");
const { buildFactRegistry } = require("../services/promptFactRegistry");
const { compilePromptItem } = require("../services/promptCompiler");
const { PROMPT_COMPILER_VERSION } = require("../services/promptExecutionPackage");
const { getSlotSkill } = require("../services/temuSlotSkills");
const pilotRunner = require("./runVisualOntologyPilot");

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function caughtCode(action) {
  try { action(); } catch (error) { return error?.code; }
  return undefined;
}

function expectCode(action, codes, message) {
  const accepted = Array.isArray(codes) ? codes : [codes];
  const code = caughtCode(action);
  expect(accepted.includes(code), `${message}: expected ${accepted.join("|")}, received ${code}`);
}

const ARM_INVARIANT_CODE = "VISUAL_PILOT_ARM_INVARIANT_INVALID";

function failArmInvariant(message) {
  const error = new Error(message);
  error.code = ARM_INVARIANT_CODE;
  throw error;
}

function assertArmInvariant(compiledTask, sourceTask, chain) {
  let phase = "task identity";
  try {
    const expectedTaskKeys = ["artifactHashes", "baseline", "category", "optimized", "packArtifact", "sampleId", "slotId", "taskId", "taskInputDigest", "versions"];
    if (!compiledTask || Object.keys(compiledTask).sort().join(",") !== expectedTaskKeys.join(",")) {
      failArmInvariant(`Compiled task fields changed outside the canonical runner contract: ${compiledTask?.taskId || "unknown task"}`);
    }
    if (!sourceTask || compiledTask.taskId !== sourceTask.taskId || compiledTask.category !== sourceTask.category
      || compiledTask.slotId !== sourceTask.slotId || compiledTask.sampleId !== sourceTask.sampleId) {
      failArmInvariant(`Compiled task identity changed outside visualConstraintPack: ${compiledTask.taskId}`);
    }
    const baselineInput = copy(sourceTask.baselineInput);
    if (Object.hasOwn(baselineInput.constraints || {}, "visualConstraintPack")) {
      failArmInvariant(`Baseline input contains visualConstraintPack: ${sourceTask.taskId}`);
    }
    const dependencies = {
      taskId: sourceTask.taskId,
      factRegistry: sourceTask.baselineInput.registry,
      preparedManifestArtifact: chain.preparedManifestArtifact,
      fabeApprovalArtifacts: chain.taskBatchParents.fabeApprovalArtifacts,
      annotationBatchArtifact: chain.resolvedAnnotationArtifact,
      taskBatchArtifact: chain.taskBatchArtifact,
      patternSelectionArtifacts: chain.patternSelectionArtifacts,
      annotationSourceArtifacts: chain.taskBatchParents.annotationSourceArtifacts,
      annotationAgreementArtifact: chain.taskBatchParents.annotationAgreementArtifact
    };
    const optimizedInput = copy(sourceTask.baselineInput);
    optimizedInput.constraints.visualConstraintPack = { artifact: compiledTask.packArtifact, dependencies, authority };
    const optimizedWithoutPack = { ...optimizedInput, constraints: { ...optimizedInput.constraints } };
    delete optimizedWithoutPack.constraints.visualConstraintPack;
    if (!isDeepStrictEqual(baselineInput, optimizedWithoutPack)) {
      failArmInvariant(`Generation inputs differ outside visualConstraintPack: ${sourceTask.taskId}`);
    }

    phase = "baseline recompile";
    const expectedBaseline = compilePromptItem(baselineInput);
    phase = "optimized recompile";
    const expectedOptimized = compilePromptItem(optimizedInput);
    phase = "execution package comparison";
    if (!isDeepStrictEqual(compiledTask.baseline.executionPackage, expectedBaseline)
      || !isDeepStrictEqual(compiledTask.optimized.executionPackage, expectedOptimized)
      || compiledTask.baseline.fingerprint !== expectedBaseline.inputFingerprint
      || compiledTask.optimized.fingerprint !== expectedOptimized.inputFingerprint) {
      failArmInvariant(`Compiled execution package differs from canonical production output: ${sourceTask.taskId}`);
    }
    const expectedArtifactHashes = {
      taskBatch: chain.taskBatchArtifact.payloadDigest,
      preparedManifest: sourceTask.preparedManifestDigest,
      fabeApprovals: sourceTask.fabeApprovalDigests,
      annotationBatch: sourceTask.annotationBatchDigest,
      patternSelection: sourceTask.patternSelectionDigest,
      constraintPack: compiledTask.packArtifact.payloadDigest
    };
    const expectedVersions = {
      ontology: VISUAL_ONTOLOGY_VERSION,
      pattern: VISUAL_PATTERN_VERSION,
      visualConstraintCompiler: VISUAL_CONSTRAINT_COMPILER_VERSION,
      visualConstraintSchema: VISUAL_CONSTRAINT_PACK_SCHEMA_VERSION,
      promptCompiler: PROMPT_COMPILER_VERSION
    };
    if (compiledTask.taskInputDigest !== contentDigest(sourceTask)
      || !isDeepStrictEqual(compiledTask.artifactHashes, expectedArtifactHashes)
      || !isDeepStrictEqual(compiledTask.versions, expectedVersions)) {
      failArmInvariant(`Compiled task provenance or versions changed outside visualConstraintPack: ${sourceTask.taskId}`);
    }

    const baselineSemantics = copy(compiledTask.baseline.executionPackage);
    const optimizedSemantics = copy(compiledTask.optimized.executionPackage);
    if (Object.hasOwn(baselineSemantics, "visualConstraintRuleSources")
      || !Array.isArray(optimizedSemantics.visualConstraintRuleSources)
      || !optimizedSemantics.visualConstraintRuleSources.length) {
      failArmInvariant(`Visual-constraint source mapping must exist only on the optimized arm: ${sourceTask.taskId}`);
    }
    delete baselineSemantics.renderedPromptText;
    delete optimizedSemantics.renderedPromptText;
    delete baselineSemantics.inputFingerprint;
    delete optimizedSemantics.inputFingerprint;
    delete optimizedSemantics.visualConstraintRuleSources;
    if (!isDeepStrictEqual(baselineSemantics, optimizedSemantics)) {
      failArmInvariant(`Execution semantics differ outside visualConstraintPack rendering: ${sourceTask.taskId}`);
    }
    if (compiledTask.versions.promptCompiler !== expectedBaseline.versions.compilerVersion
      || compiledTask.versions.promptCompiler !== expectedOptimized.versions.compilerVersion) {
      failArmInvariant(`Compiler version binding differs between arms: ${sourceTask.taskId}`);
    }
  } catch (error) {
    if (error?.code === ARM_INVARIANT_CODE) throw error;
    failArmInvariant(`Arm invariant validation failed during ${phase} for ${sourceTask?.taskId || compiledTask?.taskId || "unknown task"}: ${error.message}`);
  }
}

function sha(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

const KEY_ID = "task-7-offline-key";
const APPROVAL_SECRET = "task-7-test-only-approval-secret";
const BLINDING_SECRET = "task-7-test-only-blinding-secret";
const authority = createHmacArtifactAuthority({ keyId: KEY_ID, secret: APPROVAL_SECRET });

function buildManifest(datasetVersion = "task-7-valid-chain-v2") {
  const categories = ["face", "brow", "eye", "lip", "skincare"];
  const samples = Array.from({ length: 30 }, (_, index) => {
    const listingIndex = index % 12;
    const sampleId = `task7_sample_${String(index + 1).padStart(3, "0")}`;
    return {
      sampleId,
      listingId: `task7_listing_${String(listingIndex + 1).padStart(3, "0")}`,
      productFamilyId: `task7_family_${String(listingIndex + 1).padStart(3, "0")}`,
      normalizedCategory: categories[listingIndex % categories.length],
      sourceType: "internal_research",
      sourceUrlOrInternalSource: `internal://task7/${sampleId}.png`,
      assetRef: `local://task7/${sampleId}.png`,
      slot: "hero",
      evidenceLevel: "curated_reference",
      sha256: sha(`sha:${sampleId}`),
      perceptualHash: sha(`phash:${sampleId}`).slice(0, 16),
      capturedAt: "2026-08-05T00:00:00.000Z",
      width: 1200,
      height: 1200,
      reviewStatus: "approved",
      rightsStatus: "approved_internal_research",
      rightsReviewedBy: "task7_rights_reviewer",
      rightsReviewedAt: "2026-08-05T00:10:00.000Z"
    };
  });
  return {
    schemaVersion: "visual-pilot-manifest-v1",
    datasetVersion,
    platform: "TEMU",
    provenanceRecords: [{
      refId: "reference_ppt_slide_12",
      source: "internal://reviewed_cosmetics_patterns.pptx#slide=12",
      rightsStatus: "approved_internal_research",
      reviewStatus: "approved",
      reviewedBy: "task7_rights_reviewer",
      reviewedAt: "2026-08-05T00:10:00.000Z"
    }],
    samples
  };
}

function assignmentsFor(manifest) {
  const listingIds = [...new Set(manifest.samples.map((sample) => sample.listingId))];
  return Object.fromEntries(listingIds.map((listingId, index) => [listingId, ["discovery", "validation", "golden"][index % 3]]));
}

function annotationContext(sample, overrides = {}) {
  return {
    category: sample.normalizedCategory,
    slotId: sample.slot,
    hasCopy: false,
    hasPerson: false,
    hasProps: false,
    isSuite: false,
    isComparison: false,
    isSkuSeries: false,
    ...overrides
  };
}

function disputedFieldFor(context) {
  return selectApplicableFields(context).find((field) => field.dataType === "enum" && field.allowedValues.length > 1);
}

function annotationRecord(sample, index, side, contextOverrides) {
  const context = annotationContext(sample, contextOverrides);
  const disputed = index === 0 ? disputedFieldFor(context) : null;
  const startedAt = new Date(Date.UTC(2026, 7, 5, 1, index)).toISOString();
  return {
    sampleId: sample.sampleId,
    ontologyVersion: "visual-ontology-v0.1",
    context,
    openDescription: `Task 7 ${side} review for ${sample.sampleId}`,
    startedAt,
    completedAt: new Date(Date.parse(startedAt) + 10 * 60000).toISOString(),
    values: selectApplicableFields(context).map((field) => {
      if (disputed && field.fieldId === disputed.fieldId) {
        return {
          fieldId: field.fieldId,
          state: "observed",
          value: side === "left" ? field.allowedValues[0] : field.allowedValues[1],
          confidence: 0.95,
          evidenceRegions: [{ x: 0, y: 0, width: 1, height: 1 }],
          note: `${side} visible`
        };
      }
      return { fieldId: field.fieldId, state: "not_observable", value: null, confidence: 0, evidenceRegions: [], note: "" };
    })
  };
}

function annotationBatch(manifest, side, firstContextOverrides) {
  return {
    schemaVersion: "visual-annotation-batch-v2",
    ontologyVersion: "visual-ontology-v0.1",
    mode: "real_pilot",
    annotatorId: `task7_annotator_${side}`,
    records: manifest.samples.map((sample, index) => annotationRecord(sample, index, side, index === 0 ? firstContextOverrides : undefined))
  };
}

const productFacts = {
  productName: "NOVA Lip Gloss",
  brand: "NOVA",
  packageText: ["NOVA"],
  sourceAssetIds: ["asset_product_001"],
  skus: [{ id: "03", label: "03 Rose", color: "silver", specification: "5 ml" }]
};
const factRegistry = buildFactRegistry(productFacts);

function promptInput(category) {
  return {
    slotInstanceId: `task7_${category}_hero`,
    slotIndex: 1,
    facts: productFacts,
    registry: factRegistry,
    skill: getSlotSkill("hero"),
    constraints: {
      platform: "TEMU",
      category,
      generationProvider: "apimart-gemini",
      visualStyle: "干净高级的商业视觉",
      approvedCopy: {},
      claimRegistry: [],
      productVisualIr: {
        productCount: 1,
        geometry: { containerShape: "玻璃管", capShape: "圆柱形盖", proportions: "高挑紧凑" },
        materials: ["透明玻璃"],
        colors: [{ role: "液体颜色", value: "rose", confidence: 0.92 }],
        identityAnchors: [],
        uncertainties: []
      },
      styleIr: {
        sourceType: "image_reference",
        composition: { layoutFamily: "紧凑非对称主视觉", visualDensity: "low", negativeSpace: "top_left" },
        camera: { viewAngle: "front_three_quarter", lensCharacter: "商业产品镜头" },
        lighting: { key: "左上方大面积柔光", contrast: "medium", shadow: "柔和落地阴影" },
        palette: { dominant: ["暖桃色", "奶油色"], accent: ["银色"], relationship: "暖色相邻" },
        materials: ["半透明亚克力"],
        typography: { hierarchy: "单行标题", character: "现代无衬线" },
        graphicMotifs: ["柔和弧形高光"],
        sourceAssetIds: ["asset_style_001"],
        excludedIdentity: ["参考产品", "参考标志", "参考包装文字"]
      },
      userDirection: "保持产品身份完全一致"
    },
    creativeIr: {
      slotId: "hero",
      objective: "清晰呈现产品",
      creativeDirection: "干净高级的商业视觉",
      composition: { layoutType: "single_focus", productAnchor: "center", productScalePercent: 62, productRotationDegrees: 0, productCount: 1, negativeSpaceZone: "top_left", depthLayers: ["foreground_product", "background_graphics"] },
      camera: { shotType: "medium_closeup", viewAngle: "front_three_quarter", elevation: "eye_level", lensStyle: "commercial_product", depthOfField: "medium" },
      lighting: { keyLight: "softbox_left", fillLight: "soft_front", contrast: "medium", shadowStyle: "soft_ground_shadow" },
      background: { type: "studio_gradient", palette: ["brand_primary", "soft_white"], texture: "clean", environment: null },
      copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: [], claimRefs: [] },
      strategyId: "temu.hero.task7.safe.v1",
      productPresentation: { grouping: "compact", occlusion: "none", contactSurface: "acrylic pedestal" },
      artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: ["柔和弧形高光"] },
      referenceControl: { productIdentityAssetIds: ["asset_product_001"], styleAssetIds: ["asset_style_001"] },
      props: [{ type: "surface", name: "soft acrylic pedestal", position: "bottom_center" }]
    },
    assets: [
      { assetId: "asset_product_001", role: "product_identity", order: 0 },
      { assetId: "asset_style_001", role: "style_reference", order: 1 }
    ],
    versions: { skillCatalog: "temu-skill-catalog-v1", policy: "temu-policy-v1" }
  };
}

function buildChain() {
  const manifest = buildManifest();
  const assignments = assignmentsFor(manifest);
  const preparedManifestArtifact = createPreparedManifestArtifact(manifest, assignments, {
    reviewId: "task7_manifest_review",
    reviewerId: "task7_manifest_reviewer",
    reviewedAt: "2026-08-05T00:20:00.000Z"
  }, authority);
  const leftRaw = annotationBatch(manifest, "left");
  const rightRaw = annotationBatch(manifest, "right");
  const leftAnnotationArtifact = createAnnotationBatchArtifact(leftRaw, {
    reviewerId: "task7_left_reviewer",
    signedAt: "2026-08-05T02:00:00.000Z"
  }, preparedManifestArtifact, authority);
  const rightAnnotationArtifact = createAnnotationBatchArtifact(rightRaw, {
    reviewerId: "task7_right_reviewer",
    signedAt: "2026-08-05T02:05:00.000Z"
  }, preparedManifestArtifact, authority);
  const disputed = disputedFieldFor(leftRaw.records[0].context);
  const agreementArtifact = createAnnotationAgreementArtifact({
    preparedManifestArtifact,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    adjudication: {
      status: "approved",
      resolutions: [{ sampleId: manifest.samples[0].sampleId, fieldId: disputed.fieldId, selection: "left" }]
    }
  }, { reviewerId: "task7_gate2_reviewer", signedAt: "2026-08-05T02:10:00.000Z" }, authority);
  const resolvedAnnotationArtifact = createResolvedAnnotationBatchArtifact({
    preparedManifestArtifact,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    agreementArtifact
  }, authority);
  const fabeApprovalArtifact = approveFabeEntries(createFabeRegistry([{
    claimId: "brand_name",
    feature: "精准涂抹头",
    advantage: "便于控制涂抹位置",
    benefit: "实现干净利落的涂抹效果",
    evidence: [{ type: "product_fact", ref: "product_name" }],
    claimType: "common",
    priority: "primary"
  }]), {
    approvedClaimIds: ["brand_name"],
    factRegistry,
    productFactDigest: contentDigest(factRegistry),
    reviewId: "task7_fabe_review",
    reviewerId: "task7_fabe_reviewer",
    reviewedAt: "2026-08-05T02:20:00.000Z"
  }, authority);
  const selectedSamples = manifest.samples.slice(0, 6);
  const patternByScope = new Map();
  selectedSamples.forEach((sample) => {
    const scope = `${sample.normalizedCategory}/${sample.slot}`;
    if (patternByScope.has(scope)) return;
    const patterns = listPatterns({ category: sample.normalizedCategory, slotId: sample.slot });
    patternByScope.set(scope, createPatternSelectionArtifact({
      category: sample.normalizedCategory,
      slotId: sample.slot,
      preparedManifestArtifact,
      preparedManifestDigest: preparedManifestArtifact.payloadDigest,
      ...(patterns.length ? { patternId: patterns[0].patternId } : {
        reason: `No approved ${scope} pattern`,
        knownBiases: [`no-approved-${sample.normalizedCategory}-pattern`]
      })
    }, {
      reviewId: `task7_pattern_${sample.normalizedCategory}`,
      reviewerId: "task7_pattern_reviewer",
      reviewedAt: "2026-08-05T02:30:00.000Z"
    }, authority));
  });
  const patternSelectionArtifacts = [...patternByScope.values()];
  const taskBatchParents = {
    preparedManifestArtifact,
    fabeApprovalArtifacts: [fabeApprovalArtifact],
    annotationBatchArtifact: resolvedAnnotationArtifact,
    patternSelectionArtifacts,
    annotationSourceArtifacts: [leftAnnotationArtifact, rightAnnotationArtifact],
    annotationAgreementArtifact: agreementArtifact
  };
  const tasks = selectedSamples.map((sample, index) => ({
    taskId: `task7_visual_${String(index + 1).padStart(3, "0")}`,
    category: sample.normalizedCategory,
    slotId: sample.slot,
    sampleId: sample.sampleId,
    preparedManifestDigest: preparedManifestArtifact.payloadDigest,
    fabeApprovalDigests: [fabeApprovalArtifact.payloadDigest],
    annotationBatchDigest: resolvedAnnotationArtifact.payloadDigest,
    patternSelectionDigest: patternByScope.get(`${sample.normalizedCategory}/${sample.slot}`).payloadDigest,
    baselineInput: promptInput(sample.normalizedCategory),
    optimizedRequest: { mode: "signed_visual_constraints", requestedBy: "task7_verifier" }
  }));
  const taskBatchArtifact = createTaskBatchArtifact({ platform: "TEMU", tasks }, {
    reviewerId: "task7_task_reviewer",
    signedAt: "2026-08-05T03:00:00.000Z"
  }, taskBatchParents, authority);
  const matrixOptions = {
    candidatesPerArm: 3,
    secret: BLINDING_SECRET,
    reviewerId: "task7_matrix_reviewer",
    signedAt: "2026-08-05T03:10:00.000Z",
    taskBatchParents
  };
  return {
    manifest,
    assignments,
    preparedManifestArtifact,
    leftRaw,
    rightRaw,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    agreementArtifact,
    resolvedAnnotationArtifact,
    fabeApprovalArtifact,
    patternSelectionArtifacts,
    patternByScope,
    taskBatchParents,
    tasks,
    taskBatchArtifact,
    matrixOptions
  };
}

const chain = buildChain();
const compiled = pilotRunner.compileTaskBatch({
  taskBatchArtifact: chain.taskBatchArtifact,
  taskBatchParents: chain.taskBatchParents,
  matrixOptions: {
    candidatesPerArm: chain.matrixOptions.candidatesPerArm,
    secret: chain.matrixOptions.secret,
    reviewerId: chain.matrixOptions.reviewerId,
    signedAt: chain.matrixOptions.signedAt
  }
}, authority);
expect(compiled.tasks.length === 6 && new Set(compiled.tasks.map((task) => task.category)).size === 5, "Valid chain must compile six tasks across five beauty areas");
expect(compiled.tasks.every((task) => task.baseline.executionPackage.versions.compilerVersion === "prompt-compiler-v4"
  && task.optimized.executionPackage.versions.compilerVersion === "prompt-compiler-v4"
  && task.baseline.executionPackage.versions.creativeSchemaVersion === "creative-ir-v3"
  && task.optimized.executionPackage.versions.creativeSchemaVersion === "creative-ir-v3"), "Valid chain must use current production prompt contracts for both arms");
const sourceTasksById = new Map(chain.taskBatchArtifact.payload.tasks.map((task) => [task.taskId, task]));
compiled.tasks.forEach((task) => assertArmInvariant(task, sourceTasksById.get(task.taskId), chain));
const mutatedObjectiveTask = copy(compiled.tasks[0]);
mutatedObjectiveTask.optimized.executionPackage.objective = "MUTATED OUTSIDE VISUAL CONSTRAINT PACK";
expectCode(() => assertArmInvariant(mutatedObjectiveTask, sourceTasksById.get(mutatedObjectiveTask.taskId), chain),
  ARM_INVARIANT_CODE, "Optimized objective mutation must fail the independent arm invariant");
const mutatedNestedTask = copy(compiled.tasks[0]);
mutatedNestedTask.optimized.executionPackage.creativePlan.composition.productAnchor = "mutated_anchor";
expectCode(() => assertArmInvariant(mutatedNestedTask, sourceTasksById.get(mutatedNestedTask.taskId), chain),
  ARM_INVARIANT_CODE, "Nested optimized semantic mutation must fail the independent arm invariant");
const collisionPack = compiled.tasks[0].packArtifact.payload;
expect(collisionPack.sourceIndex.some((source) => source.sourceKey === "fact:brand_name")
  && collisionPack.sourceIndex.some((source) => source.sourceType === "fabe" && source.sourceKey !== "fact:brand_name"),
"Fact/FABE source-key collisions must retain distinct artifact-qualified identities");

const evaluationArtifacts = compiled.privateArtifact.payload.privateMapping.map((entry, index) => {
  const score = entry.arm === "optimized" ? 4 : 3;
  return evaluateCandidate({
    candidateId: `task7_candidate_${entry.publicLabel}`,
    publicLabel: entry.publicLabel,
    publicArtifact: compiled.publicArtifact,
    fidelityFindings: [],
    scores: { taskCompletion: score, visualQuality: score, commercialReadiness: score, referencePatternMatch: score, suiteConsistency: score },
    evidenceRefs: [`evidence://task7/${entry.publicLabel}`],
    evaluatorId: "task7_blind_evaluator",
    evaluatedAt: `2026-08-05T04:${String(index).padStart(2, "0")}:00.000Z`
  }, authority);
});
const privateByLabel = new Map(compiled.privateArtifact.payload.privateMapping.map((entry) => [entry.publicLabel, entry]));
const ratings = compiled.publicArtifact.payload.pairs.map((pair) => ({
  pairId: pair.pairId,
  preference: privateByLabel.get(pair.leftLabel).arm === "optimized" ? "left" : "right"
}));
const ratingsArtifact = createRatingsArtifact({
  publicArtifact: compiled.publicArtifact,
  evaluationArtifacts,
  ratings,
  raterId: "task7_blind_rater",
  completedAt: "2026-08-05T05:00:00.000Z"
}, authority);
const experimentInput = {
  publicArtifact: compiled.publicArtifact,
  privateArtifact: compiled.privateArtifact,
  ratingsArtifact,
  evaluationArtifacts,
  taskBatchArtifact: chain.taskBatchArtifact,
  matrixOptions: chain.matrixOptions
};
const outcome = calculateExperimentOutcome(experimentInput, authority);
expect(outcome.decision === "expand" && outcome.denominators.baselineCandidates === 18 && outcome.denominators.optimizedCandidates === 18,
  "Valid full signed chain must derive the bound 36-candidate outcome");
const packRuleCounts = compiled.tasks.map((task) => [
  "identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"
].reduce((count, section) => count + task.packArtifact.payload[section].length, 0));
expect(Math.min(...packRuleCounts) >= 15 && Math.max(...packRuleCounts) <= 30,
  `Every signed pack must contain 15-30 rules: ${Math.min(...packRuleCounts)}-${Math.max(...packRuleCounts)}`);

const adversarial = {};
const forgedFabe = copy(chain.fabeApprovalArtifact);
forgedFabe.payload.claims[0].benefit = "forged unapproved benefit";
forgedFabe.payloadDigest = contentDigest(forgedFabe.payload);
expectCode(() => selectApprovedFabe(forgedFabe, authority), "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Self-authored/rehashed approval must fail");
adversarial.selfAuthoredApproval = true;

const wrongAuthority = createHmacArtifactAuthority({ keyId: "task-7-wrong-key", secret: "task-7-wrong-secret" });
expectCode(() => validatePreparedManifestArtifact(chain.preparedManifestArtifact, wrongAuthority), "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Wrong key must fail");
const wrongType = copy(chain.preparedManifestArtifact);
wrongType.artifactType = "signed-wrong-type-v2";
expectCode(() => validatePreparedManifestArtifact(wrongType, authority), "VISUAL_ARTIFACT_TYPE_INVALID", "Wrong type must fail");
const otherManifest = buildManifest("task-7-other-parent-v2");
const otherPrepared = createPreparedManifestArtifact(otherManifest, assignmentsFor(otherManifest), {
  reviewId: "task7_other_manifest_review",
  reviewerId: "task7_manifest_reviewer",
  reviewedAt: "2026-08-05T00:25:00.000Z"
}, authority);
expectCode(() => compareAnnotationBatches(chain.leftAnnotationArtifact, chain.rightAnnotationArtifact, {
  authority,
  preparedManifestArtifact: otherPrepared
}), "VISUAL_ARTIFACT_PARENT_INVALID", "Wrong parent must fail");
adversarial.wrongKeyTypeParent = true;

const contexts = enumerateApplicabilityContexts(getOntologyCatalog());
const contextCounts = contexts.map((context) => selectApplicableFields(context).length);
expect(contexts.length === 640 && Math.min(...contextCounts) >= 35 && Math.max(...contextCounts) <= 70,
  `Every one of 640 contexts must activate 35-70 fields: ${Math.min(...contextCounts)}-${Math.max(...contextCounts)}`);
adversarial.applicabilityContexts = contexts.length;

const mismatchRaw = annotationBatch(chain.manifest, "right", { hasProps: true });
const mismatchArtifact = createAnnotationBatchArtifact(mismatchRaw, {
  reviewerId: "task7_context_mismatch_reviewer",
  signedAt: "2026-08-05T02:06:00.000Z"
}, chain.preparedManifestArtifact, authority);
expectCode(() => compareAnnotationBatches(chain.leftAnnotationArtifact, mismatchArtifact, {
  authority,
  preparedManifestArtifact: chain.preparedManifestArtifact
}), "VISUAL_ANNOTATION_CONTEXT_MISMATCH", "Paired context mismatch must fail");
adversarial.pairedContextMismatch = true;

const undersizedPayload = copy(chain.preparedManifestArtifact.payload);
undersizedPayload.samples = undersizedPayload.samples.slice(0, 6);
const undersizedArtifact = authority.sign({
  artifactType: chain.preparedManifestArtifact.artifactType,
  payloadSchemaVersion: chain.preparedManifestArtifact.payloadSchemaVersion,
  payload: undersizedPayload,
  parentDigests: [],
  reviewerId: chain.preparedManifestArtifact.reviewerId,
  signedAt: chain.preparedManifestArtifact.signedAt
});
expectCode(() => validatePreparedManifestArtifact(undersizedArtifact, authority), ["SAMPLE_REAL_PILOT_ENVELOPE_INVALID", "VISUAL_PREPARED_MANIFEST_CONTENT_INVALID"], "Fabricated undersized signed manifest must fail");
adversarial.undersizedManifest = true;

const leakingManifest = buildManifest("task-7-split-leak-v2");
leakingManifest.samples[1].productFamilyId = leakingManifest.samples[0].productFamilyId;
expectCode(() => createPreparedManifestArtifact(leakingManifest, assignmentsFor(leakingManifest), {
  reviewId: "task7_split_review",
  reviewerId: "task7_manifest_reviewer",
  reviewedAt: "2026-08-05T00:30:00.000Z"
}, authority), "SAMPLE_SPLIT_COMPONENT_LEAKAGE", "Split component leakage must fail");
adversarial.splitLeakage = true;

expectCode(() => createPatternSelectionArtifact({
  category: "cosmetics",
  slotId: "hero",
  preparedManifestArtifact: chain.preparedManifestArtifact,
  preparedManifestDigest: chain.preparedManifestArtifact.payloadDigest,
  patternId: "invented.task7.pattern"
}, { reviewId: "invented_pattern_review", reviewerId: "task7_pattern_reviewer", reviewedAt: "2026-08-05T02:31:00.000Z" }, authority),
  "VISUAL_PATTERN_NOT_FOUND", "Invented pattern card must fail");
adversarial.inventedPattern = true;

const categoryMismatchTasks = copy(chain.tasks);
categoryMismatchTasks[0].category = "eye";
expectCode(() => createTaskBatchArtifact({ platform: "TEMU", tasks: categoryMismatchTasks }, {
  reviewerId: "task7_task_reviewer",
  signedAt: "2026-08-05T03:00:00.000Z"
}, chain.taskBatchParents, authority), "VISUAL_TASK_SAMPLE_CONTEXT_MISMATCH", "Task/sample category mismatch must fail");
adversarial.taskSampleMismatch = true;

const incompleteGate2 = {
  preparedManifestArtifact: chain.preparedManifestArtifact,
  leftAnnotationArtifact: chain.leftAnnotationArtifact,
  rightAnnotationArtifact: chain.rightAnnotationArtifact,
  adjudication: { status: "approved", resolutions: [] }
};
expectCode(() => createAnnotationAgreementArtifact(incompleteGate2, {
  reviewerId: "task7_gate2_reviewer",
  signedAt: "2026-08-05T02:10:00.000Z"
}, authority), "VISUAL_ANNOTATION_ADJUDICATION_INVALID", "Incomplete Gate 2 resolution must fail");
const bypassParents = {
  preparedManifestArtifact: chain.preparedManifestArtifact,
  fabeApprovalArtifacts: [chain.fabeApprovalArtifact],
  annotationBatchArtifact: chain.leftAnnotationArtifact,
  patternSelectionArtifacts: chain.patternSelectionArtifacts
};
expectCode(() => pilotRunner.compileTaskBatch({
  taskBatchArtifact: chain.taskBatchArtifact,
  taskBatchParents: bypassParents,
  matrixOptions: { candidatesPerArm: 3, secret: BLINDING_SECRET, reviewerId: "task7_matrix_reviewer", signedAt: "2026-08-05T03:10:00.000Z" }
}, authority), "VISUAL_PILOT_RESOLVED_ANNOTATION_REQUIRED", "Gate 2 bypass must fail");
adversarial.gate2Bypass = true;

const suppliedBaselineTasks = copy(chain.tasks);
suppliedBaselineTasks[0].baselineInput.constraints.visualConstraintPack = { artifact: "caller" };
expectCode(() => createTaskBatchArtifact({ platform: "TEMU", tasks: suppliedBaselineTasks }, {
  reviewerId: "task7_task_reviewer",
  signedAt: "2026-08-05T03:00:00.000Z"
}, chain.taskBatchParents, authority), "VISUAL_TASK_PACK_SUPPLIED", "Caller-supplied baseline pack must fail");
const suppliedOptimizedTasks = copy(chain.tasks);
suppliedOptimizedTasks[0].optimizedRequest.visualConstraintPack = { artifact: "caller" };
expectCode(() => createTaskBatchArtifact({ platform: "TEMU", tasks: suppliedOptimizedTasks }, {
  reviewerId: "task7_task_reviewer",
  signedAt: "2026-08-05T03:00:00.000Z"
}, chain.taskBatchParents, authority), "VISUAL_TASK_PACK_SUPPLIED", "Caller-supplied optimized pack must fail");
adversarial.callerSuppliedPack = true;
adversarial.armInvariant = true;
adversarial.armInvariantMutations = 2;

const extraFabe = approveFabeEntries(createFabeRegistry([{
  claimId: "unused_parent_claim",
  feature: "unused feature",
  advantage: "unused advantage",
  benefit: "unused benefit",
  evidence: [{ type: "product_fact", ref: "product_name" }],
  claimType: "common",
  priority: "secondary"
}]), {
  approvedClaimIds: ["unused_parent_claim"],
  factRegistry,
  productFactDigest: contentDigest(factRegistry),
  reviewId: "task7_unused_fabe_review",
  reviewerId: "task7_fabe_reviewer",
  reviewedAt: "2026-08-05T02:21:00.000Z"
}, authority);
expectCode(() => createTaskBatchArtifact({ platform: "TEMU", tasks: chain.tasks }, {
  reviewerId: "task7_task_reviewer",
  signedAt: "2026-08-05T03:00:00.000Z"
}, { ...chain.taskBatchParents, fabeApprovalArtifacts: [chain.fabeApprovalArtifact, extraFabe] }, authority),
  "VISUAL_TASK_PARENT_COVERAGE_INVALID", "Unused signed parent must fail exact coverage");
adversarial.unusedParents = true;

const unicodeTasks = copy(chain.tasks);
unicodeTasks[0].taskId = "é_task";
unicodeTasks[1].taskId = "e\u0301_task";
const unicodeReview = { reviewerId: "task7_task_reviewer", signedAt: "2026-08-05T03:00:00.000Z" };
const unicodeA = createTaskBatchArtifact({ platform: "TEMU", tasks: unicodeTasks }, unicodeReview, chain.taskBatchParents, authority);
const unicodeB = createTaskBatchArtifact({ platform: "TEMU", tasks: [...unicodeTasks].reverse() }, unicodeReview, chain.taskBatchParents, authority);
expect(unicodeA.payloadDigest === unicodeB.payloadDigest && isDeepStrictEqual(unicodeA.payload, unicodeB.payload), "Unicode task ordering must be locale-independent and input-order deterministic");
adversarial.unicodeDeterminism = true;

const secondMatrices = buildExperimentMatrix(chain.taskBatchArtifact, { ...chain.matrixOptions, secret: "task7-second-blind-secret" }, authority);
expectCode(() => calculateExperimentOutcome({ ...experimentInput, publicArtifact: secondMatrices.publicArtifact }, authority),
  "VISUAL_PILOT_BINDING_INVALID", "Swapped public matrix must fail");
expectCode(() => calculateExperimentOutcome({ ...experimentInput, privateArtifact: secondMatrices.privateArtifact }, authority),
  "VISUAL_PILOT_BINDING_INVALID", "Swapped private matrix must fail");
adversarial.swappedMatrices = true;

function resignedMatrixMutation(mutate) {
  const publicArtifact = copy(compiled.publicArtifact);
  const privateArtifact = copy(compiled.privateArtifact);
  mutate(publicArtifact.payload, privateArtifact.payload);
  const matrixBindingDigest = contentDigest({
    publicCells: publicArtifact.payload.cells,
    publicPairs: publicArtifact.payload.pairs,
    privateMapping: privateArtifact.payload.privateMapping
  });
  publicArtifact.payload.matrixBindingDigest = matrixBindingDigest;
  privateArtifact.payload.matrixBindingDigest = matrixBindingDigest;
  return {
    publicArtifact: authority.sign({ ...publicArtifact, payload: publicArtifact.payload }),
    privateArtifact: authority.sign({ ...privateArtifact, payload: privateArtifact.payload })
  };
}
const matrixMutations = [
  resignedMatrixMutation((publicPayload, privatePayload) => {
    const pair = publicPayload.pairs[0];
    pair.candidateIndex = 99;
    publicPayload.cells.filter((cell) => [pair.leftLabel, pair.rightLabel].includes(cell.publicLabel)).forEach((cell) => { cell.candidateIndex = 99; });
    privatePayload.privateMapping.filter((entry) => [pair.leftLabel, pair.rightLabel].includes(entry.publicLabel)).forEach((entry) => { entry.candidateIndex = 99; });
  }),
  resignedMatrixMutation((publicPayload, privatePayload) => {
    const pair = publicPayload.pairs[0];
    privatePayload.privateMapping.filter((entry) => [pair.leftLabel, pair.rightLabel].includes(entry.publicLabel)).forEach((entry) => { entry.category = "wrong_category"; });
  }),
  resignedMatrixMutation((publicPayload, privatePayload) => {
    const pair = publicPayload.pairs[0];
    privatePayload.privateMapping.filter((entry) => [pair.leftLabel, pair.rightLabel].includes(entry.publicLabel)).forEach((entry) => { entry.arm = entry.arm === "baseline" ? "optimized" : "baseline"; });
  }),
  resignedMatrixMutation((publicPayload) => { publicPayload.cells.reverse(); })
];
expect(matrixMutations.every((mutation) => caughtCode(() => calculateExperimentOutcome({ ...experimentInput, ...mutation }, authority)) === "VISUAL_PILOT_MATRIX_INVALID"),
  "Candidate/category/arm/order canonical matrix mutations must fail");
adversarial.canonicalMatrixMutations = matrixMutations.length;

const tamperedEvaluations = copy(evaluationArtifacts);
tamperedEvaluations[0].payload.visualQuality = 0;
expectCode(() => calculateExperimentOutcome({ ...experimentInput, evaluationArtifacts: tamperedEvaluations }, authority),
  "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Tampered evaluator digest must fail");
const tamperedRatings = copy(ratingsArtifact);
tamperedRatings.payload.ratings[0].preference = "tie";
expectCode(() => calculateExperimentOutcome({ ...experimentInput, ratingsArtifact: tamperedRatings }, authority),
  "VISUAL_ARTIFACT_SIGNATURE_INVALID", "Tampered ratings digest must fail");
adversarial.tamperedEvaluationRating = true;

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "task7-visual-v2-"));
function writeJson(name, value) {
  const filePath = path.join(tempRoot, name);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n", "utf8");
  return filePath;
}
function readJson(filePath) { return JSON.parse(fs.readFileSync(filePath, "utf8")); }
function runnerIo() {
  let stdout = "";
  let stderr = "";
  return { io: { stdout: { write: (value) => { stdout += value; } }, stderr: { write: (value) => { stderr += value; } } }, result: () => ({ stdout, stderr }) };
}
const taskPath = writeJson("task.json", {
  taskBatchArtifact: chain.taskBatchArtifact,
  taskBatchParents: chain.taskBatchParents,
  matrixOptions: {
    candidatesPerArm: chain.matrixOptions.candidatesPerArm,
    secret: chain.matrixOptions.secret,
    reviewerId: chain.matrixOptions.reviewerId,
    signedAt: chain.matrixOptions.signedAt
  }
});
const compiledDir = path.join(tempRoot, "compiled");
const compileIo = runnerIo();
expect(pilotRunner.main(["compile", "--task", taskPath, "--out", compiledDir], compileIo.io, { authority }) === 0 && !compileIo.result().stderr,
  "Offline production runner compile must succeed");
const compiledPublic = readJson(path.join(compiledDir, "compiled-constraints.json"));
const blindReview = readJson(path.join(compiledDir, "public-matrix.json"));
const privateCustody = readJson(path.join(compiledDir, "private-matrix.json"));
const privateMap = new Map(privateCustody.privateArtifact.payload.privateMapping.map((entry) => [entry.publicLabel, entry]));
const evaluationDraft = { evaluations: blindReview.payload.cells.map((cell, index) => {
  const score = privateMap.get(cell.publicLabel).arm === "optimized" ? 4 : 3;
  return {
    candidateId: `task7_runner_${cell.publicLabel}`,
    publicLabel: cell.publicLabel,
    fidelityFindings: [],
    scores: { taskCompletion: score, visualQuality: score, commercialReadiness: score, referencePatternMatch: score, suiteConsistency: score },
    evidenceRefs: [`evidence://task7-runner/${cell.publicLabel}`],
    evaluatorId: "task7_runner_evaluator",
    evaluatedAt: `2026-08-05T06:${String(index).padStart(2, "0")}:00.000Z`
  };
}) };
const ratingDraft = {
  ratings: blindReview.payload.pairs.map((pair) => ({ pairId: pair.pairId, preference: privateMap.get(pair.leftLabel).arm === "optimized" ? "left" : "right" })),
  raterId: "task7_runner_rater",
  completedAt: "2026-08-05T07:00:00.000Z"
};
const evaluationsPath = writeJson("evaluation-drafts.json", evaluationDraft);
const ratingsPath = writeJson("ratings-draft.json", ratingDraft);
const reportPath = path.join(tempRoot, "report.json");
const reportIo = runnerIo();
expect(pilotRunner.main([
  "report", "--public-matrix", path.join(compiledDir, "public-matrix.json"),
  "--private-matrix", path.join(compiledDir, "private-matrix.json"),
  "--ratings", ratingsPath, "--evaluations", evaluationsPath, "--out", reportPath
], reportIo.io, { authority }) === 0 && !reportIo.result().stderr, "Offline production runner report must succeed");
const publicReport = readJson(reportPath);
const restrictedReport = readJson(path.join(tempRoot, "report-artifacts.json"));

function recursiveStrings(value, found = []) {
  if (typeof value === "string") found.push(value);
  else if (Array.isArray(value)) value.forEach((entry) => recursiveStrings(entry, found));
  else if (value && typeof value === "object") Object.values(value).forEach((entry) => recursiveStrings(entry, found));
  return found;
}
const publicSurfaces = { compiledPublic, blindReview, publicReport, stdout: `${compileIo.result().stdout}${reportIo.result().stdout}` };
const publicStrings = recursiveStrings(publicSurfaces);
const restrictedFiles = [taskPath, path.join(compiledDir, "private-matrix.json"), ratingsPath, evaluationsPath, path.join(tempRoot, "report-artifacts.json")];
const restrictedHashes = new Set(restrictedFiles.map((filePath) => sha(fs.readFileSync(filePath))));
const publicHashes = new Set(publicStrings.filter((value) => /^[a-f0-9]{64}$/.test(value)));
const leakedRestrictedFiles = restrictedFiles.filter((filePath) => publicStrings.includes(filePath) || publicHashes.has(sha(fs.readFileSync(filePath))));
const oracleHypotheses = 2 ** blindReview.payload.pairs.length;
const recoveredMappings = leakedRestrictedFiles.includes(evaluationsPath) && oracleHypotheses === 262144 ? blindReview.payload.cells.length : 0;
expect(leakedRestrictedFiles.length === 0 && recoveredMappings === 0, `Public digest/provenance oracle must recover 0/36: ${recoveredMappings}`);
expect(!publicStrings.includes(APPROVAL_SECRET) && !publicStrings.includes(BLINDING_SECRET) && !publicStrings.includes("privateMapping")
  && ![...restrictedHashes].some((digest) => publicHashes.has(digest)), "Public runner output must not leak secrets, private mapping, or restricted commitments");
expect(restrictedReport.provenance.inputs.some((input) => input.path === evaluationsPath), "Restricted report custody must retain raw-input provenance");
adversarial.publicOracleRecovery = recoveredMappings;
adversarial.secretLeakage = false;

console.log(JSON.stringify({
  ok: true,
  task13Status: "blocked_pending_final_broad_review",
  offline: true,
  providerCalls: 0,
  chain: {
    samples: chain.manifest.samples.length,
    listings: new Set(chain.manifest.samples.map((sample) => sample.listingId)).size,
    categories: new Set(chain.manifest.samples.map((sample) => sample.normalizedCategory)).size,
    tasks: chain.tasks.length,
    candidates: evaluationArtifacts.length,
    preparedManifestDigest: chain.preparedManifestArtifact.payloadDigest,
    resolvedAnnotationDigest: chain.resolvedAnnotationArtifact.payloadDigest,
    taskBatchDigest: chain.taskBatchArtifact.payloadDigest,
    publicMatrixDigest: compiled.publicArtifact.payloadDigest,
    privateMatrixDigest: compiled.privateArtifact.payloadDigest,
    evaluationBatchDigest: ratingsArtifact.payload.evaluationBatchDigest,
    ratingsDigest: ratingsArtifact.payloadDigest,
    decision: outcome.decision
  },
  applicability: { contexts: contexts.length, minimum: Math.min(...contextCounts), maximum: Math.max(...contextCounts) },
  contracts: {
    corpus: { images: [30, 60], listings: [12, 20], categories: [4, 5] },
    constraintPackRules: { minimum: Math.min(...packRuleCounts), maximum: Math.max(...packRuleCounts), approvedBounds: [15, 30] },
    task4ResolvedGate2Only: true,
    publicAgreementRestrictedCustody: true
  },
  adversarial
}, null, 2));
