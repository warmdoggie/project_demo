const crypto = require("node:crypto");
const { buildFactRegistry } = require("../../services/promptFactRegistry");
const { getSlotSkill } = require("../../services/temuSlotSkills");
const { createHmacArtifactAuthority } = require("../../visualOntology/artifactAuthority");
const { contentDigest } = require("../../visualOntology/artifactSchema");
const { createAnnotationAgreementArtifact, createAnnotationBatchArtifact, createResolvedAnnotationBatchArtifact, selectApplicableFields } = require("../../visualOntology/annotationSchema");
const { approveFabeEntries, createFabeRegistry } = require("../../visualOntology/fabeRegistry");
const { createPatternSelectionArtifact, listPatterns } = require("../../visualOntology/patternCatalog");
const { createPreparedManifestArtifact } = require("../../visualOntology/sampleManifest");

const REVIEW_BASE = "2026-08-04T00:00:00.000Z";

function copy(value) {
  return JSON.parse(JSON.stringify(value));
}

function roundtrip(value) {
  return copy(value);
}

function buildRealManifestInput() {
  const categories = ["cosmetics", "home", "electronics", "apparel"];
  const samples = Array.from({ length: 30 }, (_, index) => {
    const listingIndex = index % 12;
    const sampleId = `real_sample_${String(index + 1).padStart(3, "0")}`;
    return {
      sampleId,
      listingId: `real_listing_${String(listingIndex + 1).padStart(3, "0")}`,
      productFamilyId: `real_family_${String(listingIndex + 1).padStart(3, "0")}`,
      normalizedCategory: categories[listingIndex % categories.length],
      sourceType: "internal_research",
      sourceUrlOrInternalSource: `internal://visual-pilot/${sampleId}.png`,
      assetRef: `local://visual-pilot/${sampleId}.png`,
      slot: "hero",
      evidenceLevel: "curated_reference",
      sha256: crypto.createHash("sha256").update(`sha:${sampleId}`).digest("hex"),
      perceptualHash: crypto.createHash("sha256").update(`phash:${sampleId}`).digest("hex").slice(0, 16),
      capturedAt: "2026-08-01T00:00:00.000Z",
      width: 1200,
      height: 1200,
      reviewStatus: "approved",
      rightsStatus: "approved_internal_research",
      rightsReviewedBy: "fixture_reviewer",
      rightsReviewedAt: "2026-08-02T00:00:00.000Z"
    };
  });
  return {
    manifest: {
      schemaVersion: "visual-pilot-manifest-v1",
      datasetVersion: "fixture-dataset-v2",
      platform: "TEMU",
      provenanceRecords: [{
        refId: "reference_ppt_slide_12",
        source: "internal://reviewed_cosmetics_patterns.pptx#slide=12",
        rightsStatus: "approved_internal_research",
        reviewStatus: "approved",
        reviewedBy: "fixture_reviewer",
        reviewedAt: "2026-08-02T00:00:00.000Z"
      }],
      samples
    },
    splitAssignments: Object.fromEntries(Array.from({ length: 12 }, (_, index) => [
      `real_listing_${String(index + 1).padStart(3, "0")}`,
      ["discovery", "validation", "golden"][index % 3]
    ]))
  };
}

function annotationContext(sample) {
  return {
    category: sample.normalizedCategory,
    slotId: sample.slot,
    hasCopy: false,
    hasPerson: false,
    hasProps: false,
    isSuite: false,
    isComparison: false,
    isSkuSeries: false
  };
}

function observedValue(fieldId) {
  return {
    "D01.F002": "NOVA",
    "D02.F011": "identity",
    "D03.F019": 0.68,
    "D03.F020": "balanced",
    "D03.F025": "diagonal",
    "D04.F032": "partial",
    "D10.F075": "subordinate",
    "D12.F094": "fresh",
    "D14.F106": "critical",
    "D14.F110": ["compliance"]
  }[fieldId];
}

function annotationRecord(sample, index, mandatoryOverflow = false) {
  const context = annotationContext(sample);
  if (index === 1) context.hasProps = true;
  const observed = index === 0
    ? new Set(["D01.F002", "D02.F011", "D03.F019", "D03.F020", "D03.F025", "D12.F094"])
    : index === 1 ? new Set(["D04.F032", "D10.F075"]) : new Set();
  if (mandatoryOverflow && index === 0) {
    observed.add("D14.F106");
    observed.add("D14.F110");
  }
  const startedAt = new Date(Date.parse("2026-08-03T00:00:00.000Z") + index * 900000).toISOString();
  const completedAt = new Date(Date.parse(startedAt) + 600000).toISOString();
  return {
    sampleId: sample.sampleId,
    ontologyVersion: "visual-ontology-v0.1",
    context,
    openDescription: `Reviewed ${sample.sampleId}`,
    startedAt,
    completedAt,
    values: selectApplicableFields(context).map((field) => observed.has(field.fieldId)
      ? { fieldId: field.fieldId, state: "observed", value: observedValue(field.fieldId), confidence: 0.92, evidenceRegions: [{ x: 0.1, y: 0.1, width: 0.5, height: 0.5 }], note: "" }
      : { fieldId: field.fieldId, state: "not_observable", value: null, confidence: 0, evidenceRegions: [], note: "" })
  };
}

function promptInput({ category = "cosmetics" } = {}) {
  const facts = {
    productName: "NOVA Lip Gloss",
    brand: "NOVA",
    packageText: ["NOVA", "03 ROSE"],
    lockedText: ["NOVA", "03 ROSE"],
    claims: [],
    sourceAssetIds: ["asset_product_001"],
    skus: [{ id: "03", label: "03 Rose", color: "silver", specification: "5 ml" }]
  };
  return {
    slotInstanceId: "visual_constraint_slot_01",
    slotIndex: 1,
    facts,
    registry: buildFactRegistry(facts),
    skill: getSlotSkill("hero"),
    constraints: {
      platform: "TEMU",
      category,
      generationProvider: "apimart-gemini",
      visualStyle: "clean premium beauty",
      approvedCopy: {},
      claimRegistry: [],
      productVisualIr: {
        productCount: 1,
        geometry: { containerShape: "glass tube", capShape: "cylinder", proportions: "tall compact" },
        materials: ["clear glass"],
        colors: [{ role: "liquid", value: "silver", confidence: 0.92 }],
        identityAnchors: [],
        uncertainties: []
      },
      styleIr: {
        sourceType: "image_reference",
        composition: { layoutFamily: "compact asymmetric hero", visualDensity: "low", negativeSpace: "top_left" },
        camera: { viewAngle: "front_three_quarter", lensCharacter: "commercial product" },
        lighting: { key: "large soft source upper left", contrast: "medium-low", shadow: "soft grounded" },
        palette: { dominant: ["warm peach", "cream"], accent: ["silver"], relationship: "analogous warm" },
        materials: ["translucent acrylic"],
        typography: { hierarchy: "single headline", character: "modern sans serif" },
        graphicMotifs: ["soft curved highlight"],
        sourceAssetIds: ["asset_style_001"],
        excludedIdentity: ["reference product", "reference logo", "reference package text"]
      },
      userDirection: "Keep the product identity exact"
    },
    creativeIr: {
      slotId: "hero",
      objective: "Present the NOVA product clearly",
      creativeDirection: "clean premium beauty",
      composition: { layoutType: "single_focus", productAnchor: "center", productScalePercent: 62, productRotationDegrees: 0, productCount: 1, negativeSpaceZone: "top_left", depthLayers: ["foreground_product", "background_graphics"] },
      camera: { shotType: "medium_closeup", viewAngle: "front_three_quarter", elevation: "eye_level", lensStyle: "commercial_product", depthOfField: "medium" },
      lighting: { keyLight: "softbox_left", fillLight: "soft_front", contrast: "medium", shadowStyle: "soft_ground_shadow" },
      background: { type: "studio_gradient", palette: ["brand_primary", "soft_white"], texture: "clean", environment: null },
      copy: { approvedCopyId: null, zone: "top_left", alignment: "left", factRefs: [], claimRefs: [] },
      strategyId: "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1",
      productPresentation: { grouping: "compact", occlusion: "none", contactSurface: "acrylic pedestal" },
      artDirection: { visualDensity: "low", styleStrength: "medium", graphicMotifs: ["soft curved highlight"] },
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

function buildSignedParents({ claimId = "fabe_001", claimIds, duplicateSelectedFabe = false, includeExtraFabe = false, mandatoryOverflow = false } = {}) {
  const authority = createHmacArtifactAuthority({ keyId: "task-4-fixture-key", secret: "task-4-offline-fixture-secret" });
  const { manifest, splitAssignments } = buildRealManifestInput();
  const preparedManifestArtifact = roundtrip(createPreparedManifestArtifact(manifest, splitAssignments, {
    reviewId: "manifest_review_task_4",
    reviewerId: "manifest_reviewer",
    reviewedAt: REVIEW_BASE
  }, authority));
  const factRegistry = buildFactRegistry({
    productName: "NOVA Lip Gloss",
    brand: "NOVA",
    packageText: ["NOVA"],
    sourceAssetIds: ["asset_product_001"],
    skus: [{ id: "03", label: "03 Rose", color: "silver", specification: "5 ml" }]
  });
  const selectedClaimIds = claimIds || [claimId];
  const fabeApprovalArtifact = roundtrip(approveFabeEntries(createFabeRegistry(selectedClaimIds.map((selectedClaimId, index) => ({
    claimId: selectedClaimId,
    feature: `Silicone applicator ${index + 1}`,
    advantage: `precise lip edge ${index + 1}`,
    benefit: `controlled application ${index + 1}`,
    evidence: [{ type: "product_fact", ref: "product_name" }],
    claimType: "unique",
    priority: index === 0 ? "primary" : "secondary"
  }))), {
    approvedClaimIds: selectedClaimIds,
    factRegistry,
    productFactDigest: contentDigest(factRegistry),
    reviewId: "fabe_review_task_4",
    reviewerId: "fabe_reviewer",
    reviewedAt: "2026-08-04T01:00:00.000Z"
  }, authority));
  const fabeApprovalArtifacts = [fabeApprovalArtifact];
  const selectedFabeApprovalArtifacts = [fabeApprovalArtifact];
  if (duplicateSelectedFabe) {
    const duplicateArtifact = roundtrip(approveFabeEntries(createFabeRegistry(selectedClaimIds.map((selectedClaimId, index) => ({
      claimId: selectedClaimId,
      feature: `Silicone applicator ${index + 1}`,
      advantage: `precise lip edge ${index + 1}`,
      benefit: `controlled application ${index + 1}`,
      evidence: [{ type: "product_fact", ref: "product_name" }],
      claimType: "unique",
      priority: index === 0 ? "primary" : "secondary"
    }))), {
      approvedClaimIds: selectedClaimIds,
      factRegistry,
      productFactDigest: contentDigest(factRegistry),
      reviewId: "duplicate_fabe_review_task_4",
      reviewerId: "second_fabe_reviewer",
      reviewedAt: "2026-08-04T01:02:00.000Z"
    }, authority));
    fabeApprovalArtifacts.push(duplicateArtifact);
    selectedFabeApprovalArtifacts.push(duplicateArtifact);
  }
  if (includeExtraFabe) {
    fabeApprovalArtifacts.push(roundtrip(approveFabeEntries(createFabeRegistry([{
      claimId: "unreferenced_fabe",
      feature: "Unused feature",
      advantage: "unused advantage",
      benefit: "unused benefit",
      evidence: [{ type: "product_fact", ref: "product_name" }],
      claimType: "common",
      priority: "secondary"
    }]), {
      approvedClaimIds: ["unreferenced_fabe"],
      factRegistry,
      productFactDigest: contentDigest(factRegistry),
      reviewId: "unreferenced_fabe_review_task_4",
      reviewerId: "fabe_reviewer",
      reviewedAt: "2026-08-04T01:05:00.000Z"
    }, authority)));
  }
  const annotationBatch = {
    schemaVersion: "visual-annotation-batch-v2",
    ontologyVersion: "visual-ontology-v0.1",
    mode: "real_pilot",
    annotatorId: "annotation_fixture_author",
    records: manifest.samples.map((sample, index) => annotationRecord(sample, index, mandatoryOverflow))
  };
  const leftAnnotationArtifact = roundtrip(createAnnotationBatchArtifact(annotationBatch, {
    reviewerId: "annotation_reviewer",
    signedAt: "2026-08-04T02:00:00.000Z"
  }, preparedManifestArtifact, authority));
  const rightAnnotationArtifact = roundtrip(createAnnotationBatchArtifact({ ...copy(annotationBatch), annotatorId: "annotation_fixture_peer" }, {
    reviewerId: "annotation_peer_reviewer",
    signedAt: "2026-08-04T02:05:00.000Z"
  }, preparedManifestArtifact, authority));
  const agreementInput = {
    preparedManifestArtifact,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    adjudication: { status: "approved", resolutions: [] }
  };
  const annotationAgreementArtifact = roundtrip(createAnnotationAgreementArtifact(agreementInput, {
    reviewerId: "gate_2_reviewer",
    signedAt: "2026-08-04T02:10:00.000Z"
  }, authority));
  const annotationBatchArtifact = roundtrip(createResolvedAnnotationBatchArtifact({
    preparedManifestArtifact,
    leftAnnotationArtifact,
    rightAnnotationArtifact,
    agreementArtifact: annotationAgreementArtifact
  }, authority));
  const selectedSamples = manifest.samples.slice(0, 6);
  const patternByScope = new Map();
  selectedSamples.forEach((sample) => {
    const scope = `${sample.normalizedCategory}/${sample.slot}`;
    if (patternByScope.has(scope)) return;
    const patterns = listPatterns({ category: sample.normalizedCategory, slotId: sample.slot });
    const selection = {
      category: sample.normalizedCategory,
      slotId: sample.slot,
      preparedManifestArtifact,
      preparedManifestDigest: preparedManifestArtifact.payloadDigest,
      ...(patterns.length
        ? { patternId: patterns[0].patternId }
        : { reason: `No approved ${scope} pattern`, knownBiases: [`no-approved-${sample.normalizedCategory}-pattern`] })
    };
    patternByScope.set(scope, roundtrip(createPatternSelectionArtifact(selection, {
      reviewId: `pattern_review_${sample.normalizedCategory}`,
      reviewerId: "pattern_reviewer",
      reviewedAt: "2026-08-04T03:00:00.000Z"
    }, authority)));
  });
  return { authority, factRegistry, preparedManifestArtifact, fabeApprovalArtifact, fabeApprovalArtifacts, selectedFabeApprovalArtifacts, leftAnnotationArtifact, rightAnnotationArtifact, annotationAgreementArtifact, annotationBatchArtifact, selectedSamples, patternByScope };
}

function createVisualConstraintFixture(options = {}) {
  const parents = buildSignedParents(options);
  const { createTaskBatchArtifact } = require("../../visualOntology/taskBatch");
  const patternSelectionArtifacts = [...parents.patternByScope.values()];
  const taskBatchParents = {
    preparedManifestArtifact: parents.preparedManifestArtifact,
    fabeApprovalArtifacts: parents.fabeApprovalArtifacts,
    annotationBatchArtifact: parents.annotationBatchArtifact,
    patternSelectionArtifacts,
    annotationSourceArtifacts: [parents.leftAnnotationArtifact, parents.rightAnnotationArtifact],
    annotationAgreementArtifact: parents.annotationAgreementArtifact
  };
  const tasks = parents.selectedSamples.map((sample, index) => {
    const patternArtifact = parents.patternByScope.get(`${sample.normalizedCategory}/${sample.slot}`);
    return {
      taskId: `visual_task_${String(index + 1).padStart(3, "0")}`,
      category: sample.normalizedCategory,
      slotId: sample.slot,
      sampleId: sample.sampleId,
      preparedManifestDigest: parents.preparedManifestArtifact.payloadDigest,
      fabeApprovalDigests: parents.selectedFabeApprovalArtifacts.map((artifact) => artifact.payloadDigest).sort(),
      annotationBatchDigest: parents.annotationBatchArtifact.payloadDigest,
      patternSelectionDigest: patternArtifact.payloadDigest,
      baselineInput: promptInput({ category: sample.normalizedCategory }),
      optimizedRequest: { mode: "signed_visual_constraints", requestedBy: "task_4_fixture" }
    };
  });
  const taskBatchArtifact = roundtrip(createTaskBatchArtifact({ platform: "TEMU", tasks }, {
    reviewerId: "task_batch_reviewer",
    signedAt: "2026-08-04T04:00:00.000Z"
  }, taskBatchParents, parents.authority));
  const selectedTask = tasks[0];
  const patternSelectionArtifact = parents.patternByScope.get(`${selectedTask.category}/${selectedTask.slotId}`);
  const dependencies = {
    taskId: selectedTask.taskId,
    factRegistry: parents.factRegistry,
    preparedManifestArtifact: parents.preparedManifestArtifact,
    fabeApprovalArtifacts: parents.fabeApprovalArtifacts,
    annotationBatchArtifact: parents.annotationBatchArtifact,
    taskBatchArtifact,
    patternSelectionArtifacts,
    annotationSourceArtifacts: [parents.leftAnnotationArtifact, parents.rightAnnotationArtifact],
    annotationAgreementArtifact: parents.annotationAgreementArtifact
  };
  return { ...parents, taskBatchParents, taskBatchArtifact, tasks, selectedTask, patternSelectionArtifact, dependencies };
}

function visualConstraintInput() {
  return createVisualConstraintFixture().dependencies;
}

function createPromptVisualConstraintInputs() {
  const fixture = createVisualConstraintFixture();
  const { compileVisualConstraintPack } = require("../../visualOntology/constraintCompiler");
  const baselineInput = copy(fixture.selectedTask.baselineInput);
  const optimizedInput = copy(fixture.selectedTask.baselineInput);
  const artifact = compileVisualConstraintPack(fixture.dependencies, fixture.authority);
  optimizedInput.constraints.visualConstraintPack = { artifact, dependencies: fixture.dependencies, authority: fixture.authority };
  return { baselineInput, optimizedInput, artifact, dependencies: fixture.dependencies, authority: fixture.authority };
}

module.exports = {
  buildRealManifestInput,
  createPromptVisualConstraintInputs,
  createVisualConstraintFixture,
  promptInput,
  visualConstraintInput
};
