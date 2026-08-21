const crypto = require("crypto");
const { createHttpError } = require("../utils/errors");
const { PRIORITY } = require("./identityCreativeConstraintResolver");
const { reusesVisualIdentityText } = require("./visualIdentityCopyAuthorization");
const { mustAvoidTexts } = require("./identityCreativeForbidPolicy");
const { NANO_BANANA_MODELS, NANO_BODY_KEYS } = require("../providers/nanoBananaRequestCompiler");

const NANO_SIZES = new Set(["auto", "1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"]);
const ROLE_PRIORITY = Object.freeze({ canonical_product_identity: 0, product_identity_detail: 1, style_reference: 2 });
const CAMERA_ELEVATIONS = Object.freeze({
  front: new Set(["eye_level"]),
  front_three_quarter: new Set(["eye_level"]),
  side: new Set(["eye_level"]),
  top_down: new Set(["top_down", "high"]),
  low_angle: new Set(["low"]),
  eye_level: new Set(["eye_level"]),
  multiple: new Set(["eye_level"])
});
const DIVERSITY_FIELDS = Object.freeze([
  "commercialObjective", "narrativeMode", "shotScale", "viewAngle", "compositionFamily", "contactMode"
]);

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function result(check, passed, expected, actual) {
  return { check, passed: Boolean(passed), expected: clone(expected), actual: clone(actual) };
}

function bodyAndControls(request) {
  const compiled = request && typeof request === "object" && !Array.isArray(request) ? request : {};
  const body = compiled.body && typeof compiled.body === "object" && !Array.isArray(compiled.body) ? compiled.body : compiled;
  return { compiled, body };
}

function relationId(relation, index) {
  return `relation:${index}:${String(relation?.subject || "")}:${String(relation?.type || "")}:${(relation?.objects || []).join(",")}`;
}

function identityIds(identity) {
  const anchors = ["textAnchors", "logoAnchors", "colorRegions", "materialRegions"]
    .flatMap((field) => Array.isArray(identity?.[field]) ? identity[field].map((item) => String(item?.anchorId || "").trim()) : [])
    .filter(Boolean);
  const components = (Array.isArray(identity?.components) ? identity.components : [])
    .map((item) => String(item?.componentId || "").trim()).filter(Boolean);
  const relations = (Array.isArray(identity?.relations) ? identity.relations : []).map(relationId);
  const assets = (Array.isArray(identity?.referenceAssets) ? identity.referenceAssets : [])
    .map((item) => String(item?.assetId || "").trim()).filter(Boolean);
  return { anchors, components, relations, assets, all: [...assets, ...components, ...relations, ...anchors] };
}

function occurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let cursor = 0;
  while ((cursor = haystack.indexOf(needle, cursor)) >= 0) {
    count += 1;
    cursor += needle.length;
  }
  return count;
}

function sameSet(left, right) {
  return left.length === new Set(left).size
    && right.length === new Set(right).size
    && left.length === right.length
    && left.every((value) => right.includes(value));
}

function checkIdentityCoverage(input, prompt) {
  const ids = identityIds(input.productIdentityIr);
  const coverage = input.suiteContext?.identityCoverage || {};
  const required = Array.isArray(coverage.requiredIds) ? coverage.requiredIds.map(String) : [];
  const covered = Array.isArray(coverage.coveredIds) ? coverage.coveredIds.map(String) : [];
  const expected = [...ids.all];
  const commonComplete = coverage.complete === true && Array.isArray(coverage.missingIds) && coverage.missingIds.length === 0
    && sameSet(required, expected) && sameSet(covered, expected);
  const anchorIds = [...ids.components, ...ids.anchors];
  const anchorCounts = Object.fromEntries(anchorIds.map((id) => [id,
    occurrences(prompt, `(${id})`) + occurrences(prompt, `anchor ${id}:`)
  ]));
  const relationCounts = Object.fromEntries(ids.relations.map((id) => [id, occurrences(prompt, `(${id})`)]));
  return [
    result(
      "identity_anchor_coverage",
      commonComplete && anchorIds.every((id) => anchorCounts[id] === 1),
      { structuredIds: anchorIds, structuralPromptMarkersPerId: 1, complete: true },
      { structuredIds: covered.filter((id) => anchorIds.includes(id)), promptOccurrences: anchorCounts, complete: coverage.complete }
    ),
    result(
      "identity_relation_coverage",
      commonComplete && ids.relations.every((id) => relationCounts[id] === 1),
      { structuredIds: ids.relations, promptOccurrencesPerId: 1 },
      { structuredIds: covered.filter((id) => ids.relations.includes(id)), promptOccurrences: relationCounts }
    ),
    result(
      "identity_control_budget",
      sameSet(required, expected) && sameSet(covered, expected),
      { mappedControlCount: expected.length, duplicateStructuredControls: 0 },
      { requiredCount: required.length, coveredCount: covered.length, duplicateStructuredControls: covered.length - new Set(covered).size }
    )
  ];
}

function digestDataUrl(value) {
  const match = /^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/.exec(String(value || ""));
  if (!match) return null;
  const bytes = Buffer.from(match[2], "base64");
  if (!bytes.length || bytes.toString("base64").replace(/=+$/, "") !== match[2].replace(/=+$/, "")) return null;
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function sortedManifest(value) {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => ({
    assetId: String(entry?.assetId || "").trim(),
    role: String(entry?.role || "").trim(),
    order: entry?.order
  })).sort((left, right) => (
    (ROLE_PRIORITY[left.role] ?? 99) - (ROLE_PRIORITY[right.role] ?? 99)
    || Number(left.order) - Number(right.order)
    || left.assetId.localeCompare(right.assetId)
  ));
}

function checkCanonicalAsset(input, compiled, body) {
  const manifest = sortedManifest(input.assetManifest);
  const references = compiled.qualityControls?.referenceImages;
  const snapshotReferences = compiled.snapshot?.referenceImages;
  const urls = body.image_urls;
  const canonical = manifest.filter((entry) => entry.role === "canonical_product_identity");
  const actualDigests = Array.isArray(urls) ? urls.map(digestDataUrl) : [];
  const expected = manifest.map((entry, order) => ({ ...entry, order }));
  const actual = Array.isArray(references) ? references.map((entry) => ({
    assetId: entry?.assetId,
    role: entry?.role,
    order: entry?.order,
    sha256: entry?.sha256
  })) : [];
  const valid = canonical.length === 1
    && expected[0]?.role === "canonical_product_identity"
    && Array.isArray(references) && Array.isArray(snapshotReferences) && Array.isArray(urls)
    && expected.length === references.length && references.length === snapshotReferences.length && snapshotReferences.length === urls.length
    && expected.every((entry, index) => entry.assetId === references[index]?.assetId
      && entry.role === references[index]?.role && references[index]?.order === index
      && snapshotReferences[index]?.role === entry.role && snapshotReferences[index]?.order === index
      && /^[a-f0-9]{64}$/.test(String(references[index]?.sha256 || ""))
      && references[index].sha256 === snapshotReferences[index]?.sha256
      && references[index].sha256 === actualDigests[index]);
  return result("canonical_asset_order", valid, { canonicalFirst: true, references: expected }, {
    canonicalFirst: actual[0]?.role === "canonical_product_identity",
    references: actual,
    bodyDigests: actualDigests
  });
}

function checkNanoContract(compiled, body, suiteContext) {
  const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body) : [];
  const unsupported = keys.filter((key) => !NANO_BODY_KEYS.includes(key));
  const required = ["model", "prompt", "size", "n", "resolution"];
  const missing = required.filter((key) => !(key in body));
  const hasReferences = Array.isArray(body.image_urls) && body.image_urls.length > 0;
  const expectedOperation = hasReferences ? "guided_edit" : "generation";
  const promptSha256 = crypto.createHash("sha256").update(String(body.prompt || "")).digest("hex");
  const expectedContract = suiteContext?.expectedProviderRequestContract;
  const expectedContractKeys = ["providerContractVersion", "provider", "model", "size", "resolution", "requestedCount", "operationMode"];
  const exactExpectedContract = expectedContract && typeof expectedContract === "object" && !Array.isArray(expectedContract)
    && JSON.stringify(Object.keys(expectedContract).sort()) === JSON.stringify([...expectedContractKeys].sort())
    && expectedContract.providerContractVersion === "nano-banana-generation-v1"
    && expectedContract.provider === "apimart"
    && NANO_BANANA_MODELS.has(String(expectedContract.model || "").toLowerCase())
    && NANO_SIZES.has(String(expectedContract.size || "").toLowerCase())
    && expectedContract.resolution === "2K"
    && expectedContract.requestedCount === 1
    && expectedContract.operationMode === "guided_edit";
  const bodyMatchesExpected = exactExpectedContract
    && body.model === expectedContract.model
    && body.size === expectedContract.size
    && body.resolution === expectedContract.resolution
    && body.n === expectedContract.requestedCount
    && expectedOperation === expectedContract.operationMode
    && compiled.operationMode === expectedContract.operationMode;
  const snapshotMatchesExpected = exactExpectedContract
    && expectedContractKeys.every((key) => compiled.snapshot?.[key] === expectedContract[key]);
  const valid = !unsupported.length && !missing.length
    && NANO_BANANA_MODELS.has(String(body.model || "").toLowerCase())
    && typeof body.prompt === "string" && body.prompt.trim()
    && NANO_SIZES.has(String(body.size || "").toLowerCase())
    && body.n === 1 && body.resolution === "2K"
    && bodyMatchesExpected
    && snapshotMatchesExpected
    && compiled.snapshot?.model === body.model
    && compiled.snapshot?.size === body.size
    && compiled.snapshot?.resolution === body.resolution
    && compiled.snapshot?.requestedCount === body.n
    && compiled.snapshot?.operationMode === expectedOperation
    && compiled.snapshot?.promptSha256 === promptSha256
    && suiteContext?.expectedPromptSha256 === promptSha256;
  return result("nano_contract", valid, {
    keys: required.concat(hasReferences ? ["image_urls"] : []), providerRequestContract: expectedContract || null,
    operationMode: expectedOperation, promptSha256, serverOwnedPromptSha256: suiteContext?.expectedPromptSha256
  }, { keys, unsupported, missing, model: body.model, size: body.size, n: body.n, resolution: body.resolution,
    operationMode: compiled.operationMode, bodyMatchesExpected, snapshotMatchesExpected, snapshot: compiled.snapshot ? {
      providerContractVersion: compiled.snapshot.providerContractVersion,
      provider: compiled.snapshot.provider,
      model: compiled.snapshot.model,
      size: compiled.snapshot.size,
      resolution: compiled.snapshot.resolution,
      requestedCount: compiled.snapshot.requestedCount,
      operationMode: compiled.snapshot.operationMode,
      promptSha256: compiled.snapshot.promptSha256
    } : null });
}

function promptField(prompt, field, value) {
  return prompt.includes(`- ${field}: ${Array.isArray(value) ? value.join(" -> ") : value}`);
}

function checkProductCountAndGrouping(resolved, prompt) {
  const count = Number(resolved?.productCount);
  const grouping = resolved?.grouping;
  const valid = Number.isSafeInteger(count) && count >= 1
    && ((grouping === "single" && count === 1)
      || (grouping === "paired" && count === 2)
      || (["compact", "series"].includes(grouping) && count >= 2))
    && promptField(prompt, "productCount", resolved?.productCount)
    && promptField(prompt, "grouping", grouping);
  return result("product_count_grouping", valid,
    { single: 1, paired: 2, compact: ">=2", series: ">=2", mappedToFinalPrompt: true },
    { productCount: resolved?.productCount, grouping, mappedToFinalPrompt: promptField(prompt, "productCount", resolved?.productCount) && promptField(prompt, "grouping", grouping) });
}

function checkCamera(resolved, prompt) {
  const view = resolved?.cameraView;
  const elevation = resolved?.elevation;
  const mapped = promptField(prompt, "cameraView", view) && promptField(prompt, "elevation", elevation);
  const valid = Boolean(CAMERA_ELEVATIONS[view]?.has(elevation)) && mapped;
  return result("camera_semantics", valid,
    Object.fromEntries(Object.entries(CAMERA_ELEVATIONS).map(([key, values]) => [key, [...values]])),
    { cameraView: view, elevation, mappedToFinalPrompt: mapped });
}

function normalized(value) {
  return String(value || "").normalize("NFKC").trim().toLowerCase();
}

function checkForbiddenSurface(resolved, prompt) {
  const forbidden = Array.isArray(resolved?.forbidden) ? resolved.forbidden.map(normalized).filter(Boolean) : [];
  const contact = normalized(resolved?.contactSurface);
  const props = Array.isArray(resolved?.props) ? resolved.props.map((item) => normalized(item?.name || item?.value || item?.type || item)) : [];
  const pedestalForbidden = forbidden.some((value) => value.includes("pedestal") || value.includes("底座") || value.includes("展台"));
  const designedSurface = (value) => /(?:pedestal|plinth|stand|designed_surface|stone surface|acrylic|mirror pedestal|底座|展台)/u.test(value);
  const conflicts = pedestalForbidden ? [contact, ...props].filter((value) => value && value !== "none" && designedSurface(value)) : [];
  const mapped = forbidden.every((value) => prompt.includes(`Do not include ${value}.`))
    && promptField(prompt, "contactSurface", resolved?.contactSurface);
  return result("forbidden_surface", conflicts.length === 0 && mapped,
    { forbidden, contactSurface: pedestalForbidden ? "none or non-pedestal natural surface" : "compatible", mappedToFinalPrompt: true },
    { contactSurface: resolved?.contactSurface, conflictingValues: conflicts, mappedToFinalPrompt: mapped });
}

function verifiedFactMap(value) {
  const result = new Map();
  if (!value || typeof value !== "object" || Array.isArray(value)) return result;
  for (const [key, fact] of Object.entries(value)) {
    if (["string", "number"].includes(typeof fact)) result.set(key, String(fact).trim());
    if (Array.isArray(fact)) {
      for (const item of fact) {
        if (!item || typeof item !== "object") continue;
        if (item.status && !["verified", "approved"].includes(item.status)) continue;
        const id = String(item.factId || item.claimId || item.id || "").trim();
        const text = item.value ?? item.text ?? item.copy ?? item.claim;
        if (id && ["string", "number"].includes(typeof text)) result.set(id, String(text).trim());
      }
    }
  }
  return result;
}

function checkCopyAuthorization(identity, resolved, prompt) {
  const copy = resolved?.copy && typeof resolved.copy === "object" ? resolved.copy : { source: "none", text: null, factRef: null };
  const facts = verifiedFactMap(identity?.verifiedFacts);
  const visualOnly = ["textAnchors", "logoAnchors"]
    .flatMap((field) => Array.isArray(identity?.[field]) ? identity[field] : [])
    .filter((item) => item?.authorization === "visual_identity_only")
    .flatMap((item) => [item.text, item.value, item.name, item.logo]).filter(Boolean);
  const visualReuse = reusesVisualIdentityText(copy.text, visualOnly);
  const none = copy.source === "none" && (copy.text === null || copy.text === undefined || copy.text === "") && !copy.factRef
    && prompt.includes("addedAdvertisingCopy: none")
    && prompt.includes("Render no headline, callout, typography text, graphic text, slogan, label, or other added words.");
  const verified = copy.source === "verified_claim" && Boolean(copy.factRef)
    && facts.get(String(copy.factRef)) === copy.text
    && prompt.includes(`factRef=${copy.factRef}`) && prompt.includes(`text=${copy.text}`);
  return result("copy_authorization", (none || verified) && !visualReuse,
    { allowed: ["none", "verified_claim with exact factRef"], visualIdentityTextAsAdCopy: false },
    { source: copy.source, text: copy.text, factRef: copy.factRef, matchedFact: facts.get(String(copy.factRef || "")), visualReuse: Boolean(visualReuse) });
}

function checkSuiteDiversity(context, resolved, prompt) {
  const assignments = Array.isArray(context?.assignments) ? context.assignments : [];
  const currentId = String(context?.currentSlotInstanceId || "").trim();
  const assignment = context?.diversityAssignment;
  const current = assignments.find((item) => String(item?.slotInstanceId || "").trim() === currentId);
  const complete = assignments.length > 0 && assignments.every((item) => String(item?.slotInstanceId || "").trim()
    && DIVERSITY_FIELDS.every((field) => item?.[field] !== undefined && item[field] !== null && item[field] !== ""));
  const signatures = assignments.map((item) => DIVERSITY_FIELDS.map((field) => JSON.stringify(item?.[field])).join("|"));
  const currentMatches = current && JSON.stringify(current) === JSON.stringify(assignment);
  const crossFields = [
    ["cameraView", "viewAngle"],
    ["contactSurface", "contactMode"],
    ["compositionFamily", "compositionFamily"]
  ];
  const mismatches = assignment ? crossFields.filter(([resolvedField, assignmentField]) => (
    JSON.stringify(resolved?.[resolvedField]) !== JSON.stringify(assignment?.[assignmentField])
  )).map(([resolvedField, assignmentField]) => ({
    field: resolvedField,
    resolvedValue: resolved?.[resolvedField],
    assignmentValue: assignment?.[assignmentField]
  })) : [];
  const decisions = Array.isArray(context?.constraintDecisions) ? context.constraintDecisions : [];
  const overrideActions = new Set([
    "removed_lower_priority",
    "rewritten_for_product_count",
    "rewritten_for_grouping",
    "rewritten_for_camera_view",
    "rewritten_for_elevation",
    "rewritten_for_slot_semantics",
    "rewritten_for_user_prohibition",
    "removed_for_user_prohibition"
  ]);
  const unexplainedMismatches = mismatches.filter((mismatch) => !decisions.some((decision) => (
    decision?.field === mismatch.field
    && overrideActions.has(decision?.action)
    && PRIORITY.includes(decision?.keptSource)
    && PRIORITY.includes(decision?.removedSource)
    && PRIORITY.indexOf(decision.keptSource) < PRIORITY.indexOf(decision.removedSource)
    && decision?.removedSource === "suite_diversity"
    && JSON.stringify(decision?.removedValue) === JSON.stringify(mismatch.assignmentValue)
    && JSON.stringify(decision?.keptValue) === JSON.stringify(mismatch.resolvedValue)
  )));
  const resolvedCross = assignment && unexplainedMismatches.length === 0;
  const finalPromptMapped = ["cameraView", "contactSurface", "compositionFamily"]
    .every((field) => promptField(prompt, field, resolved?.[field]));
  const valid = complete && currentMatches && resolvedCross
    && finalPromptMapped && (assignments.length === 1 || new Set(signatures).size === assignments.length);
  return result("suite_diversity", valid,
    { currentSlotInstanceId: currentId, currentAssignmentMatches: true, resolvedCrossFields: true, uniqueSignatures: assignments.length },
    { currentAssignmentMatches: Boolean(currentMatches), resolvedCrossFields: Boolean(resolvedCross), finalPromptMapped, unexplainedMismatches, uniqueSignatures: new Set(signatures).size, assignmentCount: assignments.length });
}

function checkPersistedSnapshot(context, compiled) {
  if (context?.enforcePersistedSnapshot !== true) return null;
  const persisted = context.persistedSnapshot;
  const passed = Boolean(persisted) && JSON.stringify(persisted) === JSON.stringify(compiled.snapshot);
  return result("persisted_snapshot_consistency", passed,
    { present: true, snapshot: compiled.snapshot }, { present: Boolean(persisted), snapshot: persisted || null });
}

function checkNegativeInstructionSafety(prompt, context) {
  let actual = [];
  let reason = null;
  try {
    actual = mustAvoidTexts(prompt);
  } catch (error) {
    reason = error.message;
  }
  const expected = Array.isArray(context?.expectedNegativeInstructions) ? context.expectedNegativeInstructions : [];
  const passed = !reason && JSON.stringify(actual) === JSON.stringify(expected);
  return result("negative_instruction_safety", passed,
    { canonicalNegativeInstructions: expected }, { canonicalNegativeInstructions: actual, reason });
}

function checkIdentityRepairScope(input, prompt) {
  const repair = input.fidelityRepairPlan;
  const marker = "[Structured identity repair]";
  if (repair === undefined || repair === null) {
    return result("identity_repair_scope", !prompt.includes(marker),
      { repair: false, repairMarker: false }, { repair: false, repairMarker: prompt.includes(marker) });
  }
  const ids = identityIds(input.productIdentityIr);
  const allowedIds = new Set([...ids.components, ...ids.relations, ...ids.anchors]);
  const failedAnchors = Array.isArray(repair.failedAnchors) ? repair.failedAnchors.map(String) : [];
  const patch = repair.requestPatch;
  const markerCount = occurrences(prompt, marker);
  const expectedEvidenceLine = `- failedAnchorEvidence: ${JSON.stringify(patch?.evidence)}`;
  const exactShape = JSON.stringify(Object.keys(repair).sort())
    === JSON.stringify(["editableRegion", "failedAnchors", "preservedCreative", "repairMode", "requestPatch"].sort());
  const exactPatchShape = patch && typeof patch === "object" && !Array.isArray(patch)
    && JSON.stringify(Object.keys(patch).sort())
      === JSON.stringify(["editableRegion", "evidence", "identityAnchorIds"].sort());
  const valid = exactShape && exactPatchShape
    && ["guided_edit", "regenerate"].includes(repair.repairMode)
    && repair.editableRegion === "product_only" && patch.editableRegion === "product_only"
    && failedAnchors.length > 0 && new Set(failedAnchors).size === failedAnchors.length
    && failedAnchors.every((anchorId) => allowedIds.has(anchorId))
    && JSON.stringify(patch.identityAnchorIds) === JSON.stringify(failedAnchors)
    && Array.isArray(patch.evidence) && patch.evidence.length === failedAnchors.length
    && patch.evidence.every((entry, index) => entry?.anchorId === failedAnchors[index]
      && Array.isArray(entry.evidence) && entry.evidence.length > 0)
    && JSON.stringify(repair.preservedCreative) === JSON.stringify(input.resolvedCreative)
    && markerCount === 1
    && prompt.includes("- editableRegion: product_only")
    && prompt.includes(`- repairMode: ${repair.repairMode}`)
    && prompt.includes(`- failedIdentityAnchors: ${failedAnchors.join(", ")}`)
    && prompt.includes(expectedEvidenceLine)
    && !prompt.includes("appendPrompt");
  return result("identity_repair_scope", valid, {
    editableRegion: "product_only",
    identityAnchorIds: failedAnchors,
    preservedCreative: input.resolvedCreative,
    promptMarkerCount: 1
  }, {
    repairMode: repair.repairMode,
    editableRegion: repair.editableRegion,
    patchEditableRegion: patch?.editableRegion,
    identityAnchorIds: patch?.identityAnchorIds,
    preservedCreative: repair.preservedCreative,
    promptMarkerCount: markerCount
  });
}

function validateFinalGenerationRequest(input = {}) {
  if (input.pipelineVersion !== "identity_creative_v1") return { passed: true, checks: [] };
  const { compiled, body } = bodyAndControls(input.request);
  const prompt = typeof body.prompt === "string" ? body.prompt : "";
  const checks = [
    ...checkIdentityCoverage(input, prompt),
    checkCanonicalAsset(input, compiled, body),
    checkProductCountAndGrouping(input.resolvedCreative, prompt),
    checkCamera(input.resolvedCreative, prompt),
    checkForbiddenSurface(input.resolvedCreative, prompt),
    checkCopyAuthorization(input.productIdentityIr, input.resolvedCreative, prompt),
    checkIdentityRepairScope(input, prompt),
    checkNegativeInstructionSafety(prompt, input.suiteContext),
    checkNanoContract(compiled, body, input.suiteContext),
    checkSuiteDiversity(input.suiteContext, input.resolvedCreative, prompt),
    checkPersistedSnapshot(input.suiteContext, compiled)
  ].filter(Boolean);
  const failed = checks.filter((check) => !check.passed);
  if (failed.length) {
    throw createHttpError(409, "FINAL_REQUEST_REJECTED", "Final provider request failed validation", { checks: failed });
  }
  return { passed: true, checks };
}

module.exports = { validateFinalGenerationRequest };
