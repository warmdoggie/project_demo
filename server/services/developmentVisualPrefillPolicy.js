const { createHttpError } = require("../utils/errors");

const REVIEW_CONFIDENCE_THRESHOLD = 0.80;

function requiresEvidence(field) {
  return field.evidenceType === "observation";
}

function reviewFlags({ values, fields, repaired }) {
  const metadata = new Map(fields.map((field) => [field.fieldId, field]));
  return values.flatMap((entry) => {
    const field = metadata.get(entry.fieldId);
    const reasons = [];
    if (entry.confidence < REVIEW_CONFIDENCE_THRESHOLD) reasons.push("low_confidence");
    if (entry.state === "unknown") reasons.push("unknown");
    if (entry.state === "not_observable") reasons.push("not_observable");
    if (field.errorSeverity === "critical") reasons.push("critical");
    if (repaired) reasons.push("contract_repaired");
    if (entry.state === "observed" && requiresEvidence(field) && !entry.evidenceRegions.length) reasons.push("missing_evidence");
    return reasons.length ? [{ fieldId: entry.fieldId, reasons }] : [];
  });
}

function assertDevelopmentAdmin(actor, env = process.env) {
  if (env.NODE_ENV !== "development" || actor?.role !== "admin") {
    throw createHttpError(403, "DEVELOPMENT_VISUAL_PREFILL_FORBIDDEN", "Development administrator visual prefill is not allowed");
  }
}

module.exports = { REVIEW_CONFIDENCE_THRESHOLD, assertDevelopmentAdmin, requiresEvidence, reviewFlags };
