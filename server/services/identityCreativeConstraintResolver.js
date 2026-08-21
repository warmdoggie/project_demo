const { createHttpError } = require("../utils/errors");
const { canonicalForbidNegative, forbiddenPhraseValues } = require("./identityCreativeForbidPolicy");

const PRIORITY = Object.freeze([
  "verified_identity",
  "user_requirement",
  "slot_goal",
  "verified_fact",
  "style",
  "suite_diversity",
  "planner"
]);

const FIELD_ALIASES = Object.freeze({
  viewAngle: "cameraView",
  contactMode: "contactSurface"
});
const CREATIVE_FIELDS = new Set([
  "productCount", "grouping", "cameraView", "elevation", "contactSurface", "productState", "slotType",
  "commercialObjective", "narrativeMode", "shotScale", "compositionFamily", "interaction", "environment",
  "light", "lightingContrast", "shadowStyle", "informationDensity", "copyRole", "backgroundType", "complianceCopy", "copy", "props",
  "stylePalette", "styleMaterials", "typographyStyle", "graphicMotifs", "preserveIdentity"
]);
const PRESERVE_IDENTITY_TARGETS = new Set(["product_identity", "logo", "packaging_text", "color", "material", "structure"]);
const DESIGNED_SURFACES = new Set([
  "soft acrylic pedestal", "acrylic pedestal", "mirror pedestal", "stone surface", "fabric surface", "designed_surface"
]);
const SLOT_STATES = Object.freeze({
  hero: Object.freeze(["display_ready"]),
  core_selling_point: Object.freeze(["feature_revealed", "display_ready", "detail_exposed"]),
  usage_scene: Object.freeze(["actively_used"]),
  product_detail: Object.freeze(["detail_exposed", "feature_revealed"]),
  comparison: Object.freeze(["open_arrangement"]),
  dimensions: Object.freeze(["multi_view_mapped"]),
  multi_angle: Object.freeze(["multi_view_mapped"])
});

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function normalized(value) {
  return String(value || "").normalize("NFKC").trim().toLowerCase();
}

function canonicalField(field) {
  return FIELD_ALIASES[field] || field;
}

function addCandidate(candidates, field, value, source, sourceKey) {
  const canonical = canonicalField(field);
  if (!CREATIVE_FIELDS.has(canonical) || value === undefined || value === null || value === "") return;
  candidates.push({ field: canonical, value: clone(value), source, sourceKey });
}

function candidatesFrom(value, source, sourceKey) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const candidates = [];
  for (const [field, fieldValue] of Object.entries(value)) addCandidate(candidates, field, fieldValue, source, sourceKey);
  for (const [field, fieldValue] of Object.entries(value.camera || {})) addCandidate(candidates, field, fieldValue, source, `${sourceKey}.camera`);
  for (const [field, fieldValue] of Object.entries(value.composition || {})) addCandidate(candidates, field, fieldValue, source, `${sourceKey}.composition`);
  for (const [field, fieldValue] of Object.entries(value.productPresentation || {})) addCandidate(candidates, field, fieldValue, source, `${sourceKey}.productPresentation`);
  if (value.background && typeof value.background === "object" && !Array.isArray(value.background)) {
    addCandidate(candidates, "backgroundType", value.background.type, source, `${sourceKey}.background`);
    addCandidate(candidates, "environment", value.background.environment, source, `${sourceKey}.background`);
  }
  for (const nested of ["required", "hardRequirements"]) {
    if (value[nested] && typeof value[nested] === "object" && !Array.isArray(value[nested])) {
      candidates.push(...candidatesFrom(value[nested], source, `${sourceKey}.${nested}`));
    }
  }
  return candidates;
}

function styleIrCandidatesFrom(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const candidates = [];
  addCandidate(candidates, "compositionFamily", value.composition?.layoutFamily, "style", "style.composition.layoutFamily");
  addCandidate(candidates, "informationDensity", value.composition?.visualDensity, "style", "style.composition.visualDensity");
  addCandidate(candidates, "light", value.lighting?.key, "style", "style.lighting.key");
  addCandidate(candidates, "lightingContrast", value.lighting?.contrast, "style", "style.lighting.contrast");
  addCandidate(candidates, "shadowStyle", value.lighting?.shadow, "style", "style.lighting.shadow");
  addCandidate(candidates, "stylePalette", value.palette, "style", "style.palette");
  addCandidate(candidates, "styleMaterials", value.materials, "style", "style.materials");
  addCandidate(candidates, "typographyStyle", value.typography, "style", "style.typography");
  addCandidate(candidates, "graphicMotifs", value.graphicMotifs, "style", "style.graphicMotifs");
  return candidates;
}

function unresolvable(message, conflicts) {
  throw createHttpError(409, "UNRESOLVABLE_CONSTRAINT", `UNRESOLVABLE_CONSTRAINT: ${message}`, { conflicts: clone(conflicts) });
}

function sameValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function resolveFields(candidates) {
  const resolved = {};
  const decisions = [];
  const byField = new Map();
  for (const candidate of candidates) {
    if (!byField.has(candidate.field)) byField.set(candidate.field, []);
    byField.get(candidate.field).push(candidate);
  }
  for (const [field, fieldCandidates] of byField) {
    const ordered = [...fieldCandidates].sort((left, right) => PRIORITY.indexOf(left.source) - PRIORITY.indexOf(right.source));
    const bestPriority = PRIORITY.indexOf(ordered[0].source);
    const best = ordered.filter((candidate) => PRIORITY.indexOf(candidate.source) === bestPriority);
    const distinctBest = best.filter((candidate, index) => best.findIndex((other) => sameValue(other.value, candidate.value)) === index);
    if (distinctBest.length > 1) {
      unresolvable(`equal-priority ${field} values conflict`, distinctBest.map((candidate) => ({ field, source: candidate.source, sourceKey: candidate.sourceKey, value: candidate.value })));
    }
    const winner = ordered[0];
    resolved[field] = clone(winner.value);
    for (const removed of ordered.slice(1)) {
      if (sameValue(removed.value, winner.value)) continue;
      decisions.push({
        field,
        action: "removed_lower_priority",
        keptSource: winner.source,
        keptValue: clone(winner.value),
        removedSource: removed.source,
        removedValue: clone(removed.value)
      });
    }
  }
  return { resolved, decisions, byField };
}

function forbiddenValues(userRequirements) {
  if (!userRequirements || typeof userRequirements !== "object") return [];
  const values = [
    ...(Array.isArray(userRequirements.forbidden) ? userRequirements.forbidden : []),
    ...(Array.isArray(userRequirements.forbiddenChanges) ? userRequirements.forbiddenChanges : []),
    ...(Array.isArray(userRequirements.forbiddenSurfaces) ? userRequirements.forbiddenSurfaces : [])
  ];
  try {
    return forbiddenPhraseValues(values);
  } catch (error) {
    unresolvable("user prohibition must contain canonical safe noun-phrase IR", [{ field: "forbidden", reason: error.message }]);
  }
}

function surfaceIsForbidden(surface, forbidden) {
  const candidate = normalized(surface);
  return forbidden.some((value) => {
    const prohibition = normalized(value);
    if (!prohibition) return false;
    if (prohibition.includes("pedestal")) return DESIGNED_SURFACES.has(candidate) || candidate.includes("pedestal");
    return candidate.includes(prohibition) || prohibition.includes(candidate);
  });
}

function validateIdentityCount(byField) {
  const productCounts = byField.get("productCount") || [];
  const identityCount = productCounts.find((candidate) => candidate.source === "verified_identity");
  if (!identityCount) return;
  const conflicts = productCounts.filter((candidate) => candidate !== identityCount && !sameValue(candidate.value, identityCount.value));
  const groupingCandidates = byField.get("grouping") || [];
  if (Number(identityCount.value) === 1) {
    conflicts.push(...groupingCandidates.filter((candidate) => ["paired", "compact", "series"].includes(candidate.value)));
  }
  if (conflicts.length) {
    unresolvable("verified product count conflicts with grouping or requested count", [
      { field: "productCount/grouping", source: identityCount.source, value: identityCount.value },
      ...conflicts.map((candidate) => ({ field: "productCount/grouping", source: candidate.source, value: candidate.value }))
    ]);
  }
}

function winningCandidate(byField, field, value) {
  return [...(byField.get(field) || [])]
    .sort((left, right) => PRIORITY.indexOf(left.source) - PRIORITY.indexOf(right.source))
    .find((candidate) => sameValue(candidate.value, value));
}

function validateCountAndGrouping(resolved, byField, decisions) {
  if (resolved.productCount !== undefined && resolved.grouping === undefined) {
    const count = Number(resolved.productCount);
    if (!Number.isSafeInteger(count) || count < 1) {
      unresolvable("productCount is invalid", [{ field: "productCount", productCount: resolved.productCount }]);
    }
    resolved.grouping = count === 1 ? "single" : count === 2 ? "paired" : "series";
    decisions.push({ field: "grouping", action: "derived_from_product_count", keptSource: "server", keptValue: resolved.grouping });
  }
  if (resolved.grouping !== undefined && resolved.productCount === undefined) {
    if (!new Set(["single", "paired", "compact", "series"]).has(resolved.grouping)) {
      unresolvable("grouping is invalid", [{ field: "grouping", grouping: resolved.grouping }]);
    }
    resolved.productCount = resolved.grouping === "single" ? 1 : 2;
    decisions.push({ field: "productCount", action: "derived_from_grouping", keptSource: "server", keptValue: resolved.productCount });
  }
  if (resolved.productCount === undefined || resolved.grouping === undefined) return;
  const count = Number(resolved.productCount);
  const invalid = (resolved.grouping === "single" && count !== 1)
    || (resolved.grouping === "paired" && count !== 2)
    || (["compact", "series"].includes(resolved.grouping) && count < 2);
  if (!invalid) return;
  const countCandidate = winningCandidate(byField, "productCount", resolved.productCount);
  const groupingCandidate = winningCandidate(byField, "grouping", resolved.grouping);
  const countPriority = PRIORITY.indexOf(countCandidate?.source);
  const groupingPriority = PRIORITY.indexOf(groupingCandidate?.source);
  if (countPriority < groupingPriority) {
    const replacement = count === 1 ? "single" : count === 2 ? "paired" : "series";
    decisions.push({ field: "grouping", action: "rewritten_for_product_count", keptSource: countCandidate.source, keptValue: replacement, removedSource: groupingCandidate.source, removedValue: resolved.grouping });
    resolved.grouping = replacement;
    return;
  }
  if (groupingPriority < countPriority) {
    const replacement = resolved.grouping === "single" ? 1 : 2;
    decisions.push({ field: "productCount", action: "rewritten_for_grouping", keptSource: groupingCandidate.source, keptValue: replacement, removedSource: countCandidate.source, removedValue: resolved.productCount });
    resolved.productCount = replacement;
    return;
  }
  unresolvable("productCount and grouping are incompatible", [{ field: "productCount/grouping", productCount: resolved.productCount, grouping: resolved.grouping }]);
}

function validatePreserveIdentity(resolved, byField, decisions) {
  if (resolved.preserveIdentity === undefined) return;
  const candidate = winningCandidate(byField, "preserveIdentity", resolved.preserveIdentity);
  const values = resolved.preserveIdentity;
  if (candidate?.source !== "user_requirement" || !Array.isArray(values) || !values.length
    || new Set(values).size !== values.length || values.some((value) => !PRESERVE_IDENTITY_TARGETS.has(value))) {
    unresolvable("preserveIdentity must contain bounded user identity targets", [{ field: "preserveIdentity", source: candidate?.source, values }]);
  }
  decisions.push({
    field: "preserveIdentity",
    action: "enforced_user_preservation",
    keptSource: "user_requirement",
    keptValue: clone(values)
  });
}

function validateCamera(resolved, byField, decisions) {
  const compatible = {
    front: new Set(["eye_level"]),
    front_three_quarter: new Set(["eye_level"]),
    side: new Set(["eye_level"]),
    top_down: new Set(["top_down", "high"]),
    low_angle: new Set(["low"]),
    eye_level: new Set(["eye_level"]),
    multiple: new Set(["eye_level"])
  };
  const supportedElevations = new Set(["eye_level", "top_down", "low", "high"]);
  if (resolved.cameraView && !compatible[resolved.cameraView]) {
    unresolvable("camera view is unsupported", [{ field: "cameraView", cameraView: resolved.cameraView }]);
  }
  if (resolved.elevation && !supportedElevations.has(resolved.elevation)) {
    unresolvable("camera elevation is unsupported", [{ field: "elevation", elevation: resolved.elevation }]);
  }
  if (resolved.cameraView && !resolved.elevation) {
    resolved.elevation = resolved.cameraView === "top_down" ? "top_down" : resolved.cameraView === "low_angle" ? "low" : "eye_level";
    decisions.push({ field: "elevation", action: "derived_from_camera_view", keptSource: "server", keptValue: resolved.elevation });
  }
  if (!resolved.cameraView && resolved.elevation) {
    resolved.cameraView = ["top_down", "high"].includes(resolved.elevation) ? "top_down" : resolved.elevation === "low" ? "low_angle" : "eye_level";
    decisions.push({ field: "cameraView", action: "derived_from_elevation", keptSource: "server", keptValue: resolved.cameraView });
  }
  const allowed = compatible[resolved.cameraView];
  if (!allowed || !resolved.elevation || allowed.has(resolved.elevation)) return;
  const viewCandidate = winningCandidate(byField, "cameraView", resolved.cameraView);
  const elevationCandidate = winningCandidate(byField, "elevation", resolved.elevation);
  const viewPriority = PRIORITY.indexOf(viewCandidate?.source);
  const elevationPriority = PRIORITY.indexOf(elevationCandidate?.source);
  if (viewPriority < elevationPriority) {
    const replacement = resolved.cameraView === "top_down" ? "top_down" : resolved.cameraView === "low_angle" ? "low" : "eye_level";
    decisions.push({ field: "elevation", action: "rewritten_for_camera_view", keptSource: viewCandidate.source, keptValue: replacement, removedSource: elevationCandidate.source, removedValue: resolved.elevation });
    resolved.elevation = replacement;
    return;
  }
  if (elevationPriority < viewPriority) {
    const replacement = ["top_down", "high"].includes(resolved.elevation) ? "top_down" : resolved.elevation === "low" ? "low_angle" : "eye_level";
    decisions.push({ field: "cameraView", action: "rewritten_for_elevation", keptSource: elevationCandidate.source, keptValue: replacement, removedSource: viewCandidate.source, removedValue: resolved.cameraView });
    resolved.cameraView = replacement;
    return;
  }
  unresolvable("camera view and elevation are incompatible", [{ field: "cameraView/elevation", cameraView: resolved.cameraView, elevation: resolved.elevation }]);
}

function validateSlotState(resolved, candidates, decisions) {
  const allowed = SLOT_STATES[resolved.slotType];
  if (!allowed || !resolved.productState || allowed.includes(resolved.productState)) return;
  const stateCandidate = candidates.find((candidate) => candidate.field === "productState" && sameValue(candidate.value, resolved.productState));
  if (stateCandidate && PRIORITY.indexOf(stateCandidate.source) > PRIORITY.indexOf("slot_goal")) {
    const replacement = allowed[0];
    decisions.push({ field: "productState", action: "rewritten_for_slot_semantics", keptSource: "slot_goal", keptValue: replacement, removedSource: stateCandidate.source, removedValue: resolved.productState });
    resolved.productState = replacement;
    return;
  }
  unresolvable("product state conflicts with slot semantics", [{ field: "slotType/productState", slotType: resolved.slotType, productState: resolved.productState, source: stateCandidate?.source }]);
}

function resolveIdentityCreativeConstraints(input = {}) {
  const sources = [
    [input.identity, "verified_identity", "identity"],
    [input.userRequirements, "user_requirement", "userRequirements"],
    [input.slotGoal, "slot_goal", "slotGoal"],
    [input.verifiedFacts, "verified_fact", "verifiedFacts"],
    [input.style, "style", "style"],
    [input.diversityAssignment || input.suiteDiversity, "suite_diversity", "diversityAssignment"],
    [input.planner, "planner", "planner"]
  ];
  const candidates = [
    ...sources.flatMap(([value, source, sourceKey]) => candidatesFrom(value, source, sourceKey)),
    ...styleIrCandidatesFrom(input.style)
  ];
  const { resolved, decisions, byField } = resolveFields(candidates);
  validateIdentityCount(byField);
  validatePreserveIdentity(resolved, byField, decisions);

  const forbidden = forbiddenValues(input.userRequirements);
  if (forbidden.length && resolved.contactSurface && surfaceIsForbidden(resolved.contactSurface, forbidden)) {
    const contactWinner = winningCandidate(byField, "contactSurface", resolved.contactSurface);
    if (contactWinner?.source === "verified_identity") {
      unresolvable("user prohibition conflicts with verified identity", [{ field: "contactSurface/forbidden", source: contactWinner.source, value: resolved.contactSurface, forbidden }]);
    }
    for (const candidate of byField.get("contactSurface") || []) {
      if (candidate.value === "none") continue;
      decisions.push({ field: "contactSurface", action: "rewritten_for_user_prohibition", keptSource: "user_requirement", keptValue: "none", removedSource: candidate.source, removedValue: clone(candidate.value) });
    }
    resolved.contactSurface = "none";
  }

  if (forbidden.length && Array.isArray(resolved.props)) {
    const propsWinner = winningCandidate(byField, "props", resolved.props);
    const removedProps = resolved.props.filter((prop) => surfaceIsForbidden(prop?.name || prop?.value || prop?.type || prop, forbidden));
    if (removedProps.length && propsWinner?.source === "verified_identity") {
      unresolvable("user prohibition conflicts with verified identity props", [{ field: "props/forbidden", source: propsWinner.source, values: removedProps }]);
    }
    if (removedProps.length) {
      resolved.props = resolved.props.filter((prop) => !removedProps.includes(prop));
      decisions.push({ field: "props", action: "removed_for_user_prohibition", keptSource: "user_requirement", keptValue: clone(resolved.props), removedSource: propsWinner?.source, removedValue: clone(removedProps) });
    }
  }

  validateCountAndGrouping(resolved, byField, decisions);
  validateCamera(resolved, byField, decisions);
  validateSlotState(resolved, candidates, decisions);

  const identity = input.identity && typeof input.identity === "object" ? input.identity : {};
  const forbiddenChanges = [];
  if (Array.isArray(identity.mustPreserve) && identity.mustPreserve.length) {
    forbiddenChanges.push({
      field: "verified_identity",
      values: clone(identity.mustPreserve),
      source: "verified_identity",
      text: "Do not alter verified product components, relations, text, logos, colors, materials, or product-identity asset roles."
    });
  }
  forbiddenChanges.push(...forbidden.map((value) => ({ field: "user_forbidden", value, source: "user_requirement", text: canonicalForbidNegative(value) })));
  if (Array.isArray(resolved.preserveIdentity) && resolved.preserveIdentity.length) {
    forbiddenChanges.push({
      field: "user_preserve_identity",
      values: clone(resolved.preserveIdentity),
      source: "user_requirement",
      text: `Do not alter user-preserved identity targets: ${resolved.preserveIdentity.join(", ")}.`
    });
  }

  return {
    allowedChanges: clone(Array.isArray(identity.allowedChanges) ? identity.allowedChanges : []),
    forbiddenChanges,
    resolvedCreative: resolved,
    decisions
  };
}

module.exports = { PRIORITY, resolveIdentityCreativeConstraints };
