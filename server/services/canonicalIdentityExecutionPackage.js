const { createHttpError } = require("../utils/errors");
const { fingerprintPromptInput, stableValue } = require("./promptExecutionPackage");
const { getPromptPipeline } = require("./promptPipelineRegistry");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function same(left, right) {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

function mismatch(reason) {
  throw createHttpError(409, "IDENTITY_PROVENANCE_MISMATCH",
    "Identity generation must match the confirmed server-owned creative plan", { reason });
}

function verifiedIdentityFacts(plan) {
  const facts = plan?.factsSnapshot;
  if (!facts || typeof facts !== "object" || Array.isArray(facts)) mismatch("verified fact snapshot is missing");
  const verifiedClaims = (plan.claimRegistry || [])
    .filter((claim) => ["verified", "approved"].includes(claim?.status))
    .map((claim) => claim.value);
  return {
    ...clone(facts),
    claims: verifiedClaims,
    skuFacts: (facts.skuFacts || []).map((sku) => ({
      ...clone(sku),
      facts: { ...clone(sku.facts), claims: [] }
    }))
  };
}

function canonicalAssets(db, plan) {
  const identityReferences = plan.productIdentityIr?.referenceAssets;
  const styleAssetIds = plan.styleReferenceAssetIds;
  if (!Array.isArray(identityReferences) || !Array.isArray(styleAssetIds)) mismatch("reference asset linkage is missing");
  const identityAssets = identityReferences.map((reference) => {
    const asset = db.assets?.find((candidate) => candidate.id === reference.assetId && candidate.taskId === plan.taskId);
    if (!asset) mismatch(`identity asset ${reference.assetId} is unavailable`);
    return { ...clone(asset), assetId: reference.assetId, role: reference.role, order: reference.order };
  });
  const styleAssets = styleAssetIds.map((assetId, index) => {
    const asset = db.assets?.find((candidate) => candidate.id === assetId && candidate.taskId === plan.taskId);
    if (!asset) mismatch(`style asset ${assetId} is unavailable`);
    return { ...clone(asset), assetId, role: "style_reference", order: identityReferences.length + index };
  });
  return [...identityAssets, ...styleAssets];
}

function compileIdentityExecutionPackage({ plan, creativeItem, concept, assets, hardRequirements, versions, fidelityRepairPlan }) {
  const identityForResolution = {
    ...plan.productIdentityIr,
    ...(Number.isInteger(plan.productVisualIr?.productCount) ? { productCount: plan.productVisualIr.productCount } : {})
  };
  const executionPackage = getPromptPipeline("identity_creative_v1").compilePrompt({
    identity: plan.productIdentityIr,
    constraintInput: {
      identity: identityForResolution,
      userRequirements: hardRequirements,
      slotGoal: { slotType: creativeItem.slotType },
      verifiedFacts: verifiedIdentityFacts(plan),
      style: plan.styleIr,
      diversityAssignment: creativeItem.diversityAssignment,
      planner: {}
    },
    concept,
    reviewedObservations: plan.reviewedObservations || null,
    diversityAssignment: creativeItem.diversityAssignment,
    layoutIr: creativeItem.layoutIr,
    copy: creativeItem.copy,
    assets,
    versions,
    fidelityRepairPlan
  });
  return {
    ...executionPackage,
    inputFingerprint: fingerprintPromptInput({
      pipelineVersion: "identity_creative_v1",
      identity: plan.productIdentityIr,
      concept,
      reviewedObservations: plan.reviewedObservations || null,
      diversityAssignment: creativeItem.diversityAssignment,
      layoutIr: creativeItem.layoutIr,
      copy: creativeItem.copy,
      fidelityRepairPlan,
      assetManifest: executionPackage.assetManifest,
      versions
    })
  };
}

function compileCanonicalIdentityRepairExecutionPackage(db, plan, item, fidelityRepairPlan) {
  const rebuilt = recompileCanonicalIdentityExecutionPackage(db, plan, item);
  return compileIdentityExecutionPackage({
    plan,
    creativeItem: rebuilt.creativeItem,
    concept: rebuilt.concept,
    assets: canonicalAssets(db, plan),
    hardRequirements: rebuilt.hardRequirements,
    versions: rebuilt.versions,
    fidelityRepairPlan
  });
}

function recompileCanonicalIdentityExecutionPackage(db, plan, item) {
  if (!plan?.productIdentityIr || !item || item.pipelineVersion !== "identity_creative_v1") {
    mismatch("identity Plan or Prompt Item is incomplete");
  }
  const creativeItem = item.creativePlan;
  if (!creativeItem || typeof creativeItem !== "object" || Array.isArray(creativeItem)) mismatch("creativePlan is missing");
  const concept = plan.conceptSet?.concepts?.find((candidate) => candidate.conceptId === creativeItem.conceptId);
  if (!concept) mismatch("creative concept is not present in the confirmed Plan");
  const assignment = plan.diversityAssignments?.find((candidate) => candidate.slotInstanceId === creativeItem.slotInstanceId);
  if (!assignment || !same(assignment, creativeItem.diversityAssignment)) mismatch("suite diversity assignment does not match the confirmed Plan");
  const hardRequirements = plan.hardRequirementSnapshot?.bySlot?.[creativeItem.slotInstanceId];
  if (!hardRequirements || !same(hardRequirements, item.hardRequirements)) mismatch("hard requirements do not match the confirmed Plan");
  const versions = plan.versionBundle;
  if (!versions || typeof versions !== "object" || Array.isArray(versions)) mismatch("compiler version bundle is missing");
  for (const field of ["slotType", "slotInstanceId", "slotIndex", "conceptId", "diversityAssignment", "layoutIr", "copy"]) {
    if (!same(item[field], creativeItem[field])) mismatch(`${field} does not match creativePlan`);
  }
  const canonical = compileIdentityExecutionPackage({
    plan,
    creativeItem,
    concept,
    assets: canonicalAssets(db, plan),
    hardRequirements,
    versions
  });
  return { canonical, concept, creativeItem, hardRequirements, versions };
}

function assertCanonicalIdentityPromptItem(db, plan, item) {
  const rebuilt = recompileCanonicalIdentityExecutionPackage(db, plan, item);
  const { canonical, creativeItem, versions } = rebuilt;
  const expected = {
    renderedPromptText: canonical.renderedPromptText,
    chinesePrompt: canonical.renderedPromptText,
    negativeInstructions: canonical.negativeInstructions,
    negativePrompt: canonical.negativeInstructions.map((instruction) => instruction.text || instruction).join("，"),
    assetManifest: canonical.assetManifest,
    resolvedCreative: canonical.resolvedCreative,
    constraintDecisions: canonical.constraintDecisions,
    identityCoverage: canonical.identityCoverage,
    versions: canonical.versions,
    inputFingerprint: canonical.inputFingerprint,
    lockedFacts: [...plan.productIdentityIr.mustPreserve],
    standardAssetIds: plan.productIdentityIr.referenceAssets.map((reference) => reference.assetId),
    styleReferenceAssetIds: [...plan.styleReferenceAssetIds],
    englishAdCopy: creativeItem.copy.text || ""
  };
  for (const [field, value] of Object.entries(expected)) {
    if (!same(item[field], value)) mismatch(`Prompt Item ${field} does not match canonical compilation`);
  }
  if (!same(item.versions, versions)) mismatch("Prompt Item versions do not match the confirmed Plan");
  return rebuilt;
}

module.exports = {
  assertCanonicalIdentityPromptItem,
  compileCanonicalIdentityRepairExecutionPackage,
  compileIdentityExecutionPackage,
  recompileCanonicalIdentityExecutionPackage
};
