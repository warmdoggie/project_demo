const assert = require("node:assert/strict");
const { createVisualResearchService } = require("../services/visualResearchService");
const { createHmacArtifactAuthority } = require("../visualOntology/artifactAuthority");
const { renderVisualConstraintSections } = require("../visualOntology/promptConstraintAdapter");
const { VISUAL_ONTOLOGY_VERSION } = require("../visualOntology/ontologyCatalog");
const { providerContract } = require("../visualResearch/providerQuote");
const {
  compileResearchConstraintPack,
  createVisualResearchKnowledgeArtifact,
  validateResearchConstraintPack,
  validateVisualResearchKnowledge
} = require("../visualResearch/constraintAdapter");

const owner = { id: "owner-research-1", role: "operator" };
const admin = { id: "admin-research-1", role: "admin" };
const authority = createHmacArtifactAuthority({
  keyId: "visual-research-knowledge-test-key",
  secret: "test-only-visual-research-knowledge-secret"
});
const publishedAt = "2026-08-14T08:00:00.000Z";
const manifestDigest = "a".repeat(64);
const researchQuestion = "Which visual patterns should be reused?";
const canonicalModel = providerContract({
  roleConfig: { provider: "mock", model: "vision-test" },
  observationCostCny: 0,
  synthesisCostCny: 0,
  manifestDigest,
  ontologyVersion: VISUAL_ONTOLOGY_VERSION,
  analysisContractVersion: "visual-research-observation-v1",
  researchQuestion
});

function rule({ ruleId, section, statement, fieldId, appliesTo, evidenceStrength = "curated_correlation", evidenceProvenance = null }) {
  return {
    ruleId,
    section,
    statement,
    appliesTo: appliesTo || {
      categories: ["face", "brow", "eye", "lip", "skincare"],
      slots: ["hero", "product_detail"]
    },
    supportingEvidence: [{ sampleId: "sample-1", fieldIds: [fieldId] }],
    contradictingEvidence: [],
    confidence: 0.9,
    evidenceStrength,
    evidenceProvenance,
    ...(evidenceStrength === "verified_performance" && evidenceProvenance ? { businessEvidenceRef: evidenceProvenance.evidenceId } : {}),
    rationale: `Observed support for ${ruleId}.`
  };
}

const synthesis = {
  schemaVersion: "visual-research-synthesis-v1",
  summary: "Owner-reviewed visual research fixture.",
  clusters: [],
  outliers: [],
  denominators: { curated: 1, included: 1, ready: 1, failed: 0, excluded: 0 },
  rules: [
    rule({
      ruleId: "critical-accepted",
      section: "identityLocks",
      statement: "Keep the confirmed product category unchanged.",
      fieldId: "D01.F001",
      evidenceStrength: "verified_performance",
      evidenceProvenance: { evidenceId: "experiment-1", evidenceType: "controlled_experiment", measuredAt: "2026-08-01T00:00:00.000Z" }
    }),
    rule({ ruleId: "scoped-edited", section: "compositionTargets", statement: "Place the product on the left.", fieldId: "D03.F017", appliesTo: { categories: ["face"], slots: ["hero"] } }),
    rule({ ruleId: "rejected", section: "copyRules", statement: "Add a promotional headline.", fieldId: "D03.F017" }),
    rule({ ruleId: "uncertain", section: "negativeConstraints", statement: "Avoid secondary props.", fieldId: "D03.F017" }),
    rule({ ruleId: "ordinary-undecided", section: "styleDirections", statement: "Use a restrained studio mood.", fieldId: "D03.F017" })
  ]
};

function decision(ruleId, value, extra = {}) {
  const source = synthesis.rules.find((item) => item.ruleId === ruleId);
  return {
    ruleId,
    decision: value,
    machineStatement: source.statement,
    ...extra,
    decidedBy: owner.id,
    decidedAt: "2026-08-14T07:59:00.000Z"
  };
}

function storedRun(id, { decisions, rules = synthesis.rules } = {}) {
  return {
    id,
    projectId: "project-research-1",
    ownerUserId: owner.id,
    researchQuestion,
    status: "awaiting_decisions",
    manifestDigest,
    model: canonicalModel,
    approvals: {
      smoke: { approvedBy: owner.id, approvedAt: publishedAt, provider: "mock", requestedModel: "vision-test", imageCount: 1, estimatedCalls: 1, estimatedCostCny: 0 },
      remaining: { approvedBy: owner.id, approvedAt: publishedAt, provider: "mock", requestedModel: "vision-test", imageCount: 0, estimatedCalls: 0, estimatedCostCny: 0 }
    },
    samples: [{
      sampleId: "sample-1",
      manifestSampleId: "manifest-sample-1",
      referenceAssetId: "asset-1",
      status: "ready",
      attempts: 1,
      observation: {
        sampleId: "sample-1",
        values: [
          { fieldId: "D01.F001", state: "observed" },
          { fieldId: "D03.F017", state: "observed" }
        ]
      }
    }],
    synthesis: { ...synthesis, rules },
    decisions,
    createdBy: owner.id,
    createdAt: "2026-08-14T07:00:00.000Z",
    updatedAt: "2026-08-14T07:59:00.000Z"
  };
}

async function main() {
  const accepted = decision("critical-accepted", "accepted", { rationale: "Identity evidence is authoritative." });
  const edited = decision("scoped-edited", "edited", { editedStatement: "Place the product centrally with clear breathing room.", rationale: "Owner adjustment." });
  const rejected = decision("rejected", "rejected", { rationale: "Copy is not approved." });
  const uncertain = decision("uncertain", "uncertain", { rationale: "Evidence is mixed." });
  const neutralDirectEdit = decision("scoped-edited", "edited", { editedStatement: "采用居中主体和克制的留白背景。" });
  const neutralDirectArtifact = createVisualResearchKnowledgeArtifact({
    run: storedRun("run-direct-neutral", { decisions: [accepted, neutralDirectEdit, rejected, uncertain] }),
    actor: owner,
    authority,
    signedAt: publishedAt,
    observationBatchDigest: "c".repeat(64)
  });
  assert.equal(
    validateVisualResearchKnowledge(neutralDirectArtifact, authority).rules.find((item) => item.ruleId === "scoped-edited").ownerDecision.editedStatement,
    "采用居中主体和克制的留白背景。",
    "direct signed knowledge retains neutral Chinese owner edits"
  );
  const independentlySignedCausalPayload = JSON.parse(JSON.stringify(neutralDirectArtifact.payload));
  independentlySignedCausalPayload.rules.find((item) => item.ruleId === "scoped-edited").ownerDecision.editedStatement = "Use this layout because it increases sales";
  const independentlySignedCausalArtifact = authority.sign({
    artifactType: neutralDirectArtifact.artifactType,
    payloadSchemaVersion: neutralDirectArtifact.payloadSchemaVersion,
    payload: independentlySignedCausalPayload,
    parentDigests: neutralDirectArtifact.parentDigests,
    reviewerId: neutralDirectArtifact.reviewerId,
    signedAt: neutralDirectArtifact.signedAt
  });
  assert.throws(
    () => validateVisualResearchKnowledge(independentlySignedCausalArtifact, authority),
    { code: "VISUAL_RESEARCH_SYNTHESIS_INVALID" },
    "independently signed knowledge rejects causal owner edits"
  );
  const causalEdited = decision("scoped-edited", "edited", { editedStatement: "Use this layout because it increases sales" });
  const directCausalRun = storedRun("run-direct-causal", { decisions: [accepted, causalEdited, rejected, uncertain] });
  assert.throws(
    () => createVisualResearchKnowledgeArtifact({
      run: directCausalRun,
      actor: owner,
      authority,
      signedAt: publishedAt,
      observationBatchDigest: "b".repeat(64)
    }),
    { code: "VISUAL_RESEARCH_SYNTHESIS_INVALID" },
    "direct knowledge construction rejects causal owner edits"
  );
  const criticalRule = rule({ ruleId: "critical-undecided", section: "identityLocks", statement: "Keep the confirmed product category unchanged.", fieldId: "D01.F001" });
  const criticalUncertain = {
    ruleId: criticalRule.ruleId,
    decision: "uncertain",
    machineStatement: criticalRule.statement,
    rationale: "Owner has not resolved the critical evidence.",
    decidedBy: owner.id,
    decidedAt: "2026-08-14T07:59:00.000Z"
  };
  let db = {
    visualResearchRuns: [
      storedRun("run-publish", { decisions: [accepted, edited, rejected, uncertain] }),
      storedRun("run-critical-undecided", {
        decisions: [],
        rules: [criticalRule]
      }),
      storedRun("run-critical-uncertain", { decisions: [criticalUncertain], rules: [criticalRule] }),
      storedRun("run-owner-actions", {
        decisions: [],
        rules: [rule({ ruleId: "owner-edit", section: "compositionTargets", statement: "Keep the product centrally dominant.", fieldId: "D03.F017" })]
      })
    ],
    visualResearchKnowledgeSnapshots: [],
    visualAnnotationProjects: [{
      id: "project-research-1",
      status: "prepared",
      preparedManifestDigest: manifestDigest,
      preparedManifest: { payloadDigest: manifestDigest }
    }],
    visualAnnotationSamples: [{
      id: "sample-1",
      projectId: "project-research-1",
      manifestSample: { normalizedCategory: "face", slot: "hero" }
    }]
  };
  const service = createVisualResearchService({
    readDatabase: async () => db,
    updateDatabase: async (updater) => { db = await updater(db); return db; },
    createId: (prefix) => `${prefix}-1`,
    clock: () => new Date(publishedAt),
    projectService: { getProjectInternal: async () => null },
    artifactAuthority: authority
  });

  await assert.rejects(
    () => service.publishKnowledge({ runId: "run-critical-undecided", actor: owner }),
    { code: "VISUAL_RESEARCH_CRITICAL_DECISIONS_INCOMPLETE" },
    "critical D01 evidence requires an explicit owner decision"
  );
  await assert.rejects(
    () => service.publishKnowledge({ runId: "run-critical-uncertain", actor: owner }),
    { code: "VISUAL_RESEARCH_CRITICAL_DECISIONS_INCOMPLETE" },
    "critical D01 evidence cannot remain uncertain"
  );
  await assert.rejects(
    () => service.recordRuleDecision({
      runId: "run-owner-actions",
      ruleId: "owner-edit",
      decision: "edited",
      editedStatement: "Use this layout because it increases sales",
      actor: owner
    }),
    { code: "VISUAL_RESEARCH_SYNTHESIS_INVALID" },
    "owner edits cannot reintroduce unsupported commercial causality"
  );
  await assert.rejects(
    () => service.recordRuleDecision({ runId: "run-owner-actions", ruleId: "owner-edit", decision: "accepted", actor: admin }),
    { code: "VISUAL_RESEARCH_OWNER_REQUIRED" },
    "administrators cannot author another owner's research decisions"
  );
  const neutralChineseEdit = await service.recordRuleDecision({
    runId: "run-owner-actions",
    ruleId: "owner-edit",
    decision: "edited",
    editedStatement: "采用居中主体和克制的留白背景。",
    actor: owner
  });
  assert.equal(neutralChineseEdit.decisions[0].editedStatement, "采用居中主体和克制的留白背景。", "neutral Chinese owner edits remain valid");
  await assert.rejects(
    () => service.publishKnowledge({ runId: "run-owner-actions", actor: admin }),
    { code: "VISUAL_RESEARCH_OWNER_REQUIRED" },
    "administrators cannot publish another owner's visual research knowledge"
  );

  const knowledgeArtifact = await service.publishKnowledge({ runId: "run-publish", actor: owner });
  const knowledge = validateVisualResearchKnowledge(knowledgeArtifact, authority);
  const publishedRun = await service.getRunPublic("run-publish", owner);
  assert.deepEqual(publishedRun.availableTaskScopes, [{ category: "face", slotId: "hero" }]);
  const servicePreview = await service.compileConstraintPreview({
    runId: "run-publish",
    task: { taskId: "service-preview", category: "face", slotId: "hero" },
    actor: owner
  });
  assert.equal(servicePreview.generationApprovalRequired, true);
  assert.deepEqual(servicePreview.includedRuleIds, ["critical-accepted", "scoped-edited"]);
  const wrongDeciderPayload = JSON.parse(JSON.stringify(knowledgeArtifact.payload));
  wrongDeciderPayload.rules.find((item) => item.ruleId === "critical-accepted").ownerDecision.decidedBy = admin.id;
  const wrongDeciderArtifact = authority.sign({
    artifactType: knowledgeArtifact.artifactType,
    payloadSchemaVersion: knowledgeArtifact.payloadSchemaVersion,
    payload: wrongDeciderPayload,
    parentDigests: knowledgeArtifact.parentDigests,
    reviewerId: owner.id,
    signedAt: knowledgeArtifact.signedAt
  });
  assert.throws(
    () => validateVisualResearchKnowledge(wrongDeciderArtifact, authority),
    { code: "VISUAL_RESEARCH_KNOWLEDGE_INVALID" },
    "signed decision authors must match the bound owner"
  );
  const wrongReviewerArtifact = authority.sign({
    artifactType: knowledgeArtifact.artifactType,
    payloadSchemaVersion: knowledgeArtifact.payloadSchemaVersion,
    payload: knowledgeArtifact.payload,
    parentDigests: knowledgeArtifact.parentDigests,
    reviewerId: admin.id,
    signedAt: knowledgeArtifact.signedAt
  });
  assert.throws(
    () => validateVisualResearchKnowledge(wrongReviewerArtifact, authority),
    { code: "VISUAL_RESEARCH_KNOWLEDGE_INVALID" },
    "signed artifact reviewer must match the bound owner"
  );
  assert.equal(knowledge.manifestDigest, manifestDigest);
  assert.equal(knowledge.ownerId, owner.id);
  assert.equal(knowledge.decisionTimestamp, publishedAt);
  assert.match(knowledge.observationBatchDigest, /^[a-f0-9]{64}$/);
  assert.match(knowledge.synthesisDigest, /^[a-f0-9]{64}$/);
  assert.equal(Object.isFrozen(knowledgeArtifact) && Object.isFrozen(knowledgeArtifact.payload.rules), true, "published knowledge is immutable");
  assert.equal(db.visualResearchKnowledgeSnapshots.length, 1, "one signed knowledge snapshot is persisted atomically");
  assert.equal(db.visualResearchRuns.find((run) => run.id === "run-publish").status, "published");

  const byId = new Map(knowledge.rules.map((item) => [item.ruleId, item]));
  assert.equal(byId.get("critical-accepted").machineStatement, "Keep the confirmed product category unchanged.");
  assert.equal(byId.get("critical-accepted").evidenceStrength, "verified_performance");
  assert.deepEqual(byId.get("critical-accepted").evidenceProvenance, {
    evidenceId: "experiment-1", evidenceType: "controlled_experiment", measuredAt: "2026-08-01T00:00:00.000Z"
  });
  assert.equal(byId.get("scoped-edited").machineStatement, "Place the product on the left.", "edited rules preserve the machine statement");
  assert.equal(byId.get("scoped-edited").ownerDecision.editedStatement, "Place the product centrally with clear breathing room.");
  assert.equal(byId.get("rejected").ownerDecision.decision, "rejected", "rejected rules remain in signed audit data");
  assert.equal(byId.get("uncertain").ownerDecision.decision, "uncertain", "uncertain rules remain in signed audit data");
  assert.equal(byId.get("ordinary-undecided").ownerDecision, null, "non-critical D03 rules may remain undecided");

  const task = { taskId: "generation-face-hero", category: "face", slotId: "hero" };
  assert.throws(
    () => compileResearchConstraintPack({ knowledgeArtifact, task: { ...task, category: "home" }, authority }),
    { code: "VISUAL_RESEARCH_CONSTRAINT_TASK_INVALID" },
    "research task categories must come from the ontology catalog"
  );
  for (const [invalidTask, message] of [
    [{ ...task, slotId: "detail" }, "research task slots must come from the ontology catalog"],
    [{ ...task, category: "face " }, "research task categories reject trailing whitespace"],
    [{ ...task, slotId: "hero " }, "research task slots reject trailing whitespace"]
  ]) {
    assert.throws(
      () => compileResearchConstraintPack({ knowledgeArtifact, task: invalidTask, authority }),
      { code: "VISUAL_RESEARCH_CONSTRAINT_TASK_INVALID" },
      message
    );
  }
  const packArtifact = compileResearchConstraintPack({ knowledgeArtifact, task, authority });
  const pack = validateResearchConstraintPack(packArtifact, { knowledgeArtifact, task }, authority);
  assert.throws(
    () => validateResearchConstraintPack(packArtifact, undefined, authority),
    { code: "VISUAL_RESEARCH_CONSTRAINT_CONTEXT_INVALID" },
    "research packs require explicit signed-knowledge verification context"
  );
  assert.deepEqual(pack.identityLocks.map((item) => item.code), ["critical-accepted"], "accepted rules are copied into their section");
  assert.equal(pack.identityLocks[0].evidenceStrength, "verified_performance");
  assert.deepEqual(pack.identityLocks[0].evidenceProvenance, {
    evidenceId: "experiment-1", evidenceType: "controlled_experiment", measuredAt: "2026-08-01T00:00:00.000Z"
  });
  assert.deepEqual(pack.compositionTargets.map((item) => item.code), ["scoped-edited"], "matching edited rules enter the scoped pack");
  assert.equal(pack.compositionTargets[0].machineStatement, "Place the product on the left.");
  assert.equal(pack.compositionTargets[0].text, "Place the product centrally with clear breathing room.");
  assert.equal(JSON.stringify(pack).includes("Add a promotional headline."), false, "rejected rules never enter compiled packs");
  assert.equal(JSON.stringify(pack).includes("Avoid secondary props."), false, "uncertain rules never enter compiled packs");
  assert.equal(JSON.stringify(pack).includes("Use a restrained studio mood."), false, "undecided rules never enter compiled packs");

  const otherTask = { taskId: "generation-skincare-detail", category: "skincare", slotId: "product_detail" };
  const otherPack = validateResearchConstraintPack(
    compileResearchConstraintPack({ knowledgeArtifact, task: otherTask, authority }),
    { knowledgeArtifact, task: otherTask },
    authority
  );
  assert.equal(otherPack.compositionTargets.length, 0, "category and slot scope exclude non-matching rules");
  assert.deepEqual(otherPack.identityLocks.map((item) => item.code), ["critical-accepted"], "unscoped accepted rules remain applicable");

  const multilingualSections = renderVisualConstraintSections(packArtifact, { knowledgeArtifact, task }, authority);
  const multilingualRendered = [multilingualSections.visualRequirements, multilingualSections.visualEvidence, multilingualSections.visualReview].join("\n");
  assert.match(multilingualRendered, /Keep the confirmed product category unchanged\./,
    "signed English research identity rules remain available to multilingual prompts");
  assert.match(multilingualRendered, /Place the product centrally with clear breathing room\./,
    "signed English research composition rules remain available to multilingual prompts");
  const localizedKnowledgeArtifact = createVisualResearchKnowledgeArtifact({
    run: storedRun("run-render-localized", {
      decisions: [
        decision("critical-accepted", "edited", { editedStatement: "保持已确认的产品类别不变。" }),
        decision("scoped-edited", "edited", { editedStatement: "产品主体居中，并保留清晰留白。" }),
        rejected,
        uncertain
      ]
    }),
    actor: owner,
    authority,
    signedAt: publishedAt,
    observationBatchDigest: "c".repeat(64)
  });
  const localizedPackArtifact = compileResearchConstraintPack({ knowledgeArtifact: localizedKnowledgeArtifact, task, authority });
  const sections = renderVisualConstraintSections(localizedPackArtifact, { knowledgeArtifact: localizedKnowledgeArtifact, task }, authority);
  const rendered = [sections.visualRequirements, sections.visualEvidence, sections.visualReview].join("\n");
  assert.match(rendered, /保持已确认的产品类别不变。/);
  assert.match(rendered, /产品主体居中，并保留清晰留白。/);
  assert.doesNotMatch(rendered, /Keep the confirmed|Place the product|Add a promotional headline|Avoid secondary props|Use a restrained studio mood/);
  assert.equal(sections.ruleSources.length, 2, "localized research rendering preserves per-rule provenance metadata");
  assert.equal(sections.ruleSources.every((item) => item.sourceKey.startsWith("research:")), true);

  const tampered = JSON.parse(JSON.stringify(packArtifact));
  tampered.payload.compositionTargets[0].text = "Tampered research rule.";
  assert.throws(
    () => renderVisualConstraintSections(tampered, { knowledgeArtifact, task }, authority),
    { code: "VISUAL_ARTIFACT_SIGNATURE_INVALID" },
    "research prompt rendering verifies the signed pack"
  );
  const tamperedEvidence = JSON.parse(JSON.stringify(knowledgeArtifact));
  tamperedEvidence.payload.rules[0].evidenceStrength = "curated_correlation";
  assert.throws(
    () => validateVisualResearchKnowledge(tamperedEvidence, authority),
    { code: "VISUAL_ARTIFACT_SIGNATURE_INVALID" },
    "evidence strength cannot change without invalidating the signed knowledge"
  );

  console.log(JSON.stringify({
    ok: true,
    auditedRules: knowledge.rules.length,
    compiledRules: pack.identityLocks.length + pack.compositionTargets.length,
    criticalField: "D01.F001",
    ordinaryField: "D03.F017"
  }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
