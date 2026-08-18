const { createHttpError } = require("../utils/errors");

const ANCHOR_FIELDS = Object.freeze(["textAnchors", "logoAnchors", "colorRegions", "materialRegions"]);
const CHECK_STATUSES = new Set(["passed", "failed", "unknown"]);
const MIN_EVIDENCE_CONFIDENCE = 0.8;
const NON_IDENTITY_FAILURES = new Set([
  "authentication", "configuration", "rate_limit", "timeout", "upstream", "unknown", "verification_unavailable"
]);

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function relationAnchorId(relation, index) {
  return `relation:${index}:${text(relation?.subject)}:${text(relation?.type)}:${(relation?.objects || []).map(text).join(",")}`;
}

function sourceEvidence(item) {
  return Array.isArray(item?.evidence) ? clone(item.evidence) : [];
}

function expectedComponent(component) {
  return Object.fromEntries([
    "type", "name", "parentComponentId", "geometry", "proportions", "material", "color"
  ].filter((field) => component?.[field] !== undefined).map((field) => [field, clone(component[field])]));
}

function expectedAnchor(anchor) {
  return Object.fromEntries(Object.entries(anchor || {})
    .filter(([field]) => !["anchorId", "evidence", "source", "authorization"].includes(field))
    .map(([field, value]) => [field, clone(value)]));
}

function identityAnchorCatalog(productIdentityIr = {}) {
  const components = Array.isArray(productIdentityIr.components) ? productIdentityIr.components : [];
  const byComponentId = new Map(components.map((component) => [text(component?.componentId), component]));
  const catalog = components.map((component) => ({
    anchorId: text(component.componentId),
    required: true,
    expected: expectedComponent(component),
    evidence: sourceEvidence(component)
  }));
  for (const [index, relation] of (Array.isArray(productIdentityIr.relations) ? productIdentityIr.relations : []).entries()) {
    const componentIds = [relation?.subject, ...(Array.isArray(relation?.objects) ? relation.objects : [])].map(text);
    catalog.push({
      anchorId: relationAnchorId(relation, index),
      required: true,
      expected: {
        type: text(relation?.type),
        subject: text(relation?.subject),
        objects: (Array.isArray(relation?.objects) ? relation.objects : []).map(text)
      },
      evidence: componentIds.flatMap((componentId) => sourceEvidence(byComponentId.get(componentId)))
    });
  }
  for (const field of ANCHOR_FIELDS) {
    for (const anchor of (Array.isArray(productIdentityIr[field]) ? productIdentityIr[field] : [])) {
      catalog.push({
        anchorId: text(anchor?.anchorId),
        required: true,
        expected: expectedAnchor(anchor),
        evidence: sourceEvidence(anchor)
      });
    }
  }
  const ids = catalog.map((entry) => entry.anchorId);
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length
    || catalog.some((entry) => !entry.evidence.length)) {
    throw createHttpError(409, "FIDELITY_REPAIR_CONTEXT_INVALID",
      "ProductIdentityIR does not expose a complete server-owned fidelity anchor catalog");
  }
  return clone(catalog);
}

function normalizedGeneratedEvidence(value, generatedAssetId) {
  if (!Array.isArray(value) || !value.length) return [];
  const normalized = [];
  for (const entry of value) {
    const region = entry?.region;
    const confidence = Number(entry?.confidence);
    const assetId = text(entry?.assetId);
    if (assetId !== generatedAssetId || !Array.isArray(region) || region.length !== 4
      || !region.every((number) => Number.isFinite(number) && number >= 0 && number <= 1)
      || region[0] >= region[2] || region[1] >= region[3]
      || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) return [];
    normalized.push({ assetId, region: [...region], confidence });
  }
  return normalized;
}

function normalizeIdentityFidelityChecks({ checks, productIdentityIr, generatedAsset } = {}) {
  const catalog = identityAnchorCatalog(productIdentityIr);
  const input = Array.isArray(checks) ? checks : [];
  const generatedAssetId = text(generatedAsset?.id);
  if (!generatedAssetId) {
    throw createHttpError(409, "FIDELITY_REPAIR_CONTEXT_INVALID", "Generated fidelity evidence asset is missing");
  }
  const catalogIds = new Set(catalog.map((entry) => entry.anchorId));
  const unknownAnchorIds = [...new Set(input.map((entry) => text(entry?.anchorId))
    .filter((anchorId) => anchorId && !catalogIds.has(anchorId)))];
  const seenInputIds = new Set();
  const duplicateAnchorIds = [...new Set(input.map((entry) => text(entry?.anchorId)).filter((anchorId) => {
    if (!anchorId || !catalogIds.has(anchorId)) return false;
    if (seenInputIds.has(anchorId)) return true;
    seenInputIds.add(anchorId);
    return false;
  }))];
  const checksById = new Map();
  for (const check of input) {
    const anchorId = text(check?.anchorId);
    if (!catalogIds.has(anchorId) || checksById.has(anchorId)) continue;
    checksById.set(anchorId, check);
  }
  let hasUncertainEvidence = unknownAnchorIds.length > 0 || duplicateAnchorIds.length > 0;
  const normalizedChecks = catalog.map((anchor) => {
    const check = checksById.get(anchor.anchorId);
    const evidence = normalizedGeneratedEvidence(check?.evidence, generatedAssetId);
    const confidence = Number(check?.confidence);
    const trustedConfidence = Number.isFinite(confidence) && confidence >= 0 && confidence <= 1
      ? confidence : 0;
    const suppliedStatus = CHECK_STATUSES.has(check?.status) ? check.status : "unknown";
    const trustedSourceEvidence = anchor.evidence.every((entry) => (
      Number.isFinite(entry?.confidence) && entry.confidence >= MIN_EVIDENCE_CONFIDENCE
    ));
    const status = trustedSourceEvidence && check && evidence.length && trustedConfidence >= MIN_EVIDENCE_CONFIDENCE
      && evidence.every((entry) => entry.confidence >= MIN_EVIDENCE_CONFIDENCE)
      ? suppliedStatus : "unknown";
    if (status === "unknown") hasUncertainEvidence = true;
    return {
      anchorId: anchor.anchorId,
      required: true,
      expected: clone(anchor.expected),
      actual: check?.actual === undefined ? null : clone(check.actual),
      status,
      confidence: trustedConfidence,
      evidence
    };
  });
  const status = hasUncertainEvidence
    ? "manual_review_required"
    : normalizedChecks.some((check) => check.required && check.status === "failed") ? "failed" : "passed";
  return { checks: normalizedChecks, status, unknownAnchorIds, duplicateAnchorIds };
}

function invalidRepairContext(message) {
  throw createHttpError(409, "FIDELITY_REPAIR_CONTEXT_INVALID", message);
}

function validatedReportChecks(report, productIdentityIr) {
  const catalog = identityAnchorCatalog(productIdentityIr);
  const catalogById = new Map(catalog.map((entry) => [entry.anchorId, entry]));
  const checks = Array.isArray(report?.checks) ? report.checks : [];
  const ids = checks.map((check) => text(check?.anchorId));
  if (ids.some((id) => !catalogById.has(id)) || new Set(ids).size !== ids.length) {
    invalidRepairContext("Fidelity report contains an unknown or duplicate identity anchor");
  }
  for (const check of checks) {
    const canonical = catalogById.get(check.anchorId);
    if (check.required !== true || !CHECK_STATUSES.has(check.status)
      || JSON.stringify(check.expected) !== JSON.stringify(canonical.expected)
      || !Array.isArray(check.evidence)) {
      invalidRepairContext("Fidelity report is not bound to the server-owned identity catalog");
    }
  }
  return clone(checks);
}

function planFidelityRepair({ report, productIdentityIr, resolvedCreative, providerCapabilities } = {}) {
  if (report?.failureCategory === "creative_repetition") {
    return {
      repairMode: "replan_creative",
      productIdentityIr: clone(productIdentityIr),
      editableRegion: null,
      failedAnchors: [],
      preservedCreative: null,
      requestPatch: null
    };
  }
  const checks = validatedReportChecks(report, productIdentityIr);
  if (NON_IDENTITY_FAILURES.has(text(report?.failureCategory))
    || report?.status === "manual_review_required"
    || checks.some((check) => check.required && check.status === "unknown")) {
    return {
      repairMode: "manual_review",
      editableRegion: null,
      failedAnchors: [],
      preservedCreative: clone(resolvedCreative),
      requestPatch: null
    };
  }
  const failed = checks.filter((check) => check.required && check.status === "failed");
  if (report?.failureCategory !== "identity_fidelity" || report?.status !== "failed" || !failed.length) {
    invalidRepairContext("Fidelity report does not contain a repairable identity failure");
  }
  const failedAnchors = failed.map((check) => check.anchorId);
  return {
    repairMode: providerCapabilities?.guidedEdit === true ? "guided_edit" : "regenerate",
    editableRegion: "product_only",
    failedAnchors,
    preservedCreative: clone(resolvedCreative),
    requestPatch: {
      identityAnchorIds: [...failedAnchors],
      evidence: failed.map((check) => ({ anchorId: check.anchorId, evidence: clone(check.evidence) })),
      editableRegion: "product_only"
    }
  };
}

module.exports = {
  MIN_EVIDENCE_CONFIDENCE,
  identityAnchorCatalog,
  normalizeIdentityFidelityChecks,
  planFidelityRepair,
  relationAnchorId
};
