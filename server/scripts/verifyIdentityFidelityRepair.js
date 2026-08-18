const assert = require("assert/strict");

const {
  identityAnchorCatalog,
  normalizeIdentityFidelityChecks,
  planFidelityRepair
} = require("../services/fidelityRepairPlanner");

const evidence = (assetId, region, confidence = 0.96) => [{ assetId, region, confidence }];
const identity = {
  schemaVersion: "product-identity-ir-v2",
  canonicalPrimaryAssetId: "asset_product",
  referenceAssets: [{ assetId: "asset_product", role: "canonical_product_identity", order: 0, view: "front", confidence: 0.99 }],
  components: [
    { componentId: "body", type: "body", name: "Bottle", parentComponentId: null, geometry: "cylinder", proportions: "tall", material: "glass", color: "clear", evidence: evidence("asset_product", [0.2, 0.2, 0.8, 0.95]) },
    { componentId: "neck_band", type: "band", name: "Neck band", parentComponentId: "body", geometry: "narrow ring", proportions: "thin", material: "metal", color: "gold", evidence: evidence("asset_product", [0.3, 0.15, 0.7, 0.3]) }
  ],
  relations: [{ type: "above", subject: "neck_band", objects: ["body"] }],
  textAnchors: [{ anchorId: "package_name", type: "package_text", textClassification: "product_name", text: "FRAME", source: "image_text", authorization: "visual_identity_only", evidence: evidence("asset_product", [0.35, 0.45, 0.65, 0.6]) }],
  logoAnchors: [], colorRegions: [], materialRegions: [],
  verifiedFacts: {}, visualObservations: [],
  mustPreserve: ["asset_product", "body", "neck_band", "package_name"],
  allowedChanges: [], uncertainties: []
};
const generatedAsset = { id: "asset_generated" };
const relationAnchorId = "relation:0:neck_band:above:body";
const resolvedCreative = {
  productCount: 1,
  grouping: "single",
  cameraView: "front",
  elevation: "eye_level",
  compositionFamily: "editorial",
  contactSurface: "none",
  copy: { source: "none", text: null, factRef: null }
};

const catalog = identityAnchorCatalog(identity);
assert.deepEqual(catalog.map((entry) => entry.anchorId), ["body", "neck_band", relationAnchorId, "package_name"]);
assert.equal(catalog.every((entry) => entry.required && entry.evidence.length > 0), true,
  "Every identity fidelity check is derived from server-owned evidence");

const providerChecks = catalog.map((entry) => ({
  anchorId: entry.anchorId,
  required: false,
  expected: "provider-controlled expected value",
  actual: entry.anchorId === "neck_band" ? "missing" : "visible",
  status: entry.anchorId === "neck_band" ? "failed" : "passed",
  confidence: 0.97,
  evidence: [{ assetId: generatedAsset.id, region: [0.2, 0.2, 0.8, 0.8], confidence: 0.97 }]
}));
providerChecks.push({
  anchorId: "provider_invented_anchor", required: true, expected: "invented", actual: "missing",
  status: "failed", confidence: 1,
  evidence: [{ assetId: generatedAsset.id, region: [0, 0, 1, 1], confidence: 1 }]
});

const normalized = normalizeIdentityFidelityChecks({
  checks: providerChecks,
  productIdentityIr: identity,
  generatedAsset
});
assert.deepEqual(normalized.checks.map((entry) => entry.anchorId), catalog.map((entry) => entry.anchorId),
  "Provider-invented anchor IDs never enter the server report");
assert.equal(normalized.unknownAnchorIds.includes("provider_invented_anchor"), true);
assert.equal(normalized.status, "manual_review_required",
  "A provider-invented anchor fails closed instead of being mixed into an automatic identity repair");
const repairableNormalized = normalizeIdentityFidelityChecks({
  checks: providerChecks.filter((entry) => entry.anchorId !== "provider_invented_anchor"),
  productIdentityIr: identity,
  generatedAsset
});
const failedBand = repairableNormalized.checks.find((entry) => entry.anchorId === "neck_band");
assert.equal(failedBand.required, true, "Provider cannot downgrade a server-owned required anchor");
assert.deepEqual(failedBand.expected, catalog.find((entry) => entry.anchorId === "neck_band").expected,
  "Provider cannot rewrite the expected identity");
assert.deepEqual(Object.keys(failedBand), ["anchorId", "required", "expected", "actual", "status", "confidence", "evidence"]);

const missingAndLowConfidence = normalizeIdentityFidelityChecks({
  checks: providerChecks
    .filter((entry) => !["neck_band", "provider_invented_anchor"].includes(entry.anchorId))
    .map((entry) => entry.anchorId === "package_name"
      ? { ...entry, confidence: 0.4, evidence: [{ ...entry.evidence[0], confidence: 0.4 }] }
      : entry),
  productIdentityIr: identity,
  generatedAsset
});
assert.equal(missingAndLowConfidence.checks.find((entry) => entry.anchorId === "neck_band").status, "unknown",
  "A missing required check fails closed to manual review");
assert.equal(missingAndLowConfidence.checks.find((entry) => entry.anchorId === "package_name").status, "unknown",
  "Low-confidence evidence cannot become a pass or identity failure");
assert.equal(missingAndLowConfidence.status, "manual_review_required");
const duplicateAnchor = normalizeIdentityFidelityChecks({
  checks: [...providerChecks.filter((entry) => entry.anchorId !== "provider_invented_anchor"), providerChecks[0]],
  productIdentityIr: identity,
  generatedAsset
});
assert.equal(duplicateAnchor.status, "manual_review_required",
  "Duplicate provider checks for one server anchor fail closed instead of choosing a convenient result");
const lowConfidenceIdentity = structuredClone(identity);
lowConfidenceIdentity.components.find((component) => component.componentId === "neck_band").evidence[0].confidence = 0.4;
const lowConfidenceSource = normalizeIdentityFidelityChecks({
  checks: providerChecks.filter((entry) => entry.anchorId !== "provider_invented_anchor"),
  productIdentityIr: lowConfidenceIdentity,
  generatedAsset
});
assert.equal(lowConfidenceSource.status, "manual_review_required",
  "A low-confidence server identity anchor cannot be upgraded by a confident Provider result");

const report = {
  status: repairableNormalized.status,
  failureCategory: "identity_fidelity",
  checks: repairableNormalized.checks
};
const repair = planFidelityRepair({
  report,
  productIdentityIr: identity,
  generatedAsset,
  resolvedCreative,
  providerCapabilities: { guidedEdit: true }
});
assert.deepEqual(repair.failedAnchors, ["neck_band"]);
assert.equal(repair.repairMode, "guided_edit");
assert.equal(repair.editableRegion, "product_only");
assert.deepEqual(repair.preservedCreative, resolvedCreative);
assert.notEqual(repair.preservedCreative, resolvedCreative, "Repair output does not expose mutable server state");
assert.deepEqual(repair.requestPatch.identityAnchorIds, ["neck_band"]);
assert.equal(repair.requestPatch.editableRegion, "product_only");
assert.equal(repair.requestPatch.evidence.length, 1);
assert.equal("appendPrompt" in repair, false);
assert.equal(JSON.stringify(repair).includes("appendPrompt"), false,
  "Identity repair is structural and never stacks the original Prompt");

const regenerate = planFidelityRepair({
  report,
  productIdentityIr: identity,
  generatedAsset,
  resolvedCreative,
  providerCapabilities: { guidedEdit: false }
});
assert.equal(regenerate.repairMode, "regenerate");
assert.equal(regenerate.editableRegion, "product_only");

const manualReview = planFidelityRepair({
  report: { status: "manual_review_required", failureCategory: "verification_unavailable", checks: missingAndLowConfidence.checks },
  productIdentityIr: identity,
  generatedAsset,
  resolvedCreative,
  providerCapabilities: { guidedEdit: true }
});
assert.equal(manualReview.repairMode, "manual_review");
assert.deepEqual(manualReview.failedAnchors, []);
assert.equal(manualReview.requestPatch, null,
  "Network/model uncertainty is not disguised as an identity repair");

const creativeRepair = planFidelityRepair({
  report: { status: "failed", failureCategory: "creative_repetition", checks: [] },
  productIdentityIr: identity,
  resolvedCreative,
  providerCapabilities: {}
});
assert.equal(creativeRepair.repairMode, "replan_creative");
assert.deepEqual(creativeRepair.productIdentityIr, identity);
assert.notEqual(creativeRepair.productIdentityIr, identity);
assert.deepEqual(creativeRepair.failedAnchors, []);
assert.equal(creativeRepair.requestPatch, null);

assert.throws(() => planFidelityRepair({
  report: { status: "failed", failureCategory: "identity_fidelity", checks: [{ ...failedBand, anchorId: "forged" }] },
  productIdentityIr: identity,
  generatedAsset,
  resolvedCreative,
  providerCapabilities: { guidedEdit: true }
}), (error) => error?.code === "FIDELITY_REPAIR_CONTEXT_INVALID",
"Repair planning rejects provider/client anchor IDs outside the current ProductIdentityIR");

console.log(JSON.stringify({ ok: true, cases: 21 }, null, 2));
