const { createHttpError } = require("../utils/errors");
const { validateAnnotationRecord } = require("./annotationSchema");
const { deepFreeze, SHA256_PATTERN } = require("./artifactSchema");
const { getFieldDefinition } = require("./ontologyCatalog");

const SECTIONS = ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"];
const SECTION_BY_MAPPING = Object.freeze({
  identity_lock: "identityLocks",
  required_visual: "requiredVisuals",
  commercial_target: "requiredVisuals",
  slot_target: "compositionTargets",
  composition_target: "compositionTargets",
  background_target: "styleDirections",
  color_target: "styleDirections",
  lighting_target: "styleDirections",
  material_target: "styleDirections",
  style_direction: "styleDirections",
  copy_rule: "copyRules",
  negative_constraint: "negativeConstraints",
  evaluation_rule: "evaluationRules",
  suite_rule: "evaluationRules"
});

function fail(code, message, details) {
  throw createHttpError(400, code, message, details);
}

function isPlainObject(value) {
  return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function operatorFor(field) {
  return field.dataType === "array" ? "includes" : "equals";
}

function sectionFor(field) {
  if (field.evidenceType === "fact") return null;
  if (field.evidenceType === "inference") return "styleDirections";
  if (field.evidenceType === "evaluation") return "evaluationRules";
  return SECTION_BY_MAPPING[field.generationMapping];
}

function strengthFor(field) {
  if (field.constraintStrength === "hard") return "hard";
  if (field.constraintStrength === "negative") return "negative";
  if (field.constraintStrength === "soft") return "direction";
  if (field.evidenceType === "inference") return "direction";
  if (field.evidenceType === "evaluation") return "evaluation";
  if (field.generationMapping === "negative_constraint") return "negative";
  if (field.generationMapping === "style_direction") return "direction";
  if (field.generationMapping === "identity_lock") return "hard";
  if (field.generationMapping === "copy_rule") return "copy";
  return "target";
}

function validateAdapterInput(batch, context) {
  const contextKeys = ["sampleId", "category", "slotId", "manifestDigest", "preparedManifest"];
  const supportedSchema = batch?.schemaVersion === "visual-annotation-batch-v2" || batch?.schemaVersion === "visual-resolved-annotation-batch-v2";
  if (!isPlainObject(batch) || !supportedSchema || !SHA256_PATTERN.test(batch.batchDigest)
    || !SHA256_PATTERN.test(batch.manifestArtifactDigest) || !Array.isArray(batch.records)
    || !isPlainObject(context) || Object.keys(context).length !== contextKeys.length
    || contextKeys.some((key) => !Object.prototype.hasOwnProperty.call(context, key))
    || ![context.sampleId, context.category, context.slotId].every((value) => typeof value === "string" && value.trim())
    || !SHA256_PATTERN.test(context.manifestDigest) || context.manifestDigest !== batch.manifestArtifactDigest
    || !isPlainObject(context.preparedManifest) || context.preparedManifest.platform !== "TEMU" || !Array.isArray(context.preparedManifest.samples)) {
    fail("VISUAL_CONSTRAINT_ANNOTATION_CONTEXT_INVALID", "Annotation constraints require a verified signed batch, manifest, sample, category, and slot");
  }
  const sample = context.preparedManifest.samples.find((item) => item.sampleId === context.sampleId);
  const record = batch.records.find((item) => item.sampleId === context.sampleId);
  if (!sample || !record || sample.normalizedCategory !== context.category || sample.slot !== context.slotId
    || record.context?.category !== context.category || record.context?.slotId !== context.slotId) {
    fail("VISUAL_CONSTRAINT_ANNOTATION_CONTEXT_INVALID", "Annotation source sample, category, and slot must match the verified manifest", { sampleId: context.sampleId });
  }
  return validateAnnotationRecord({ sampleId: record.sampleId, ontologyVersion: record.ontologyVersion, values: record.values }, record.context);
}

function adaptAnnotationToConstraints(annotationBatch, context) {
  const record = validateAdapterInput(annotationBatch, context);
  const result = Object.fromEntries(SECTIONS.map((section) => [section, []]));
  record.values.filter((entry) => entry.state === "observed").forEach((entry) => {
    const field = getFieldDefinition(entry.fieldId);
    const sourceRef = `annotation:${record.sampleId}:${entry.fieldId}`;
    if (entry.confidence < 0.8) {
      if (field.constraintStrength === "hard" || field.errorSeverity === "critical") {
        result.manualReviewTriggers.push({
          code: `annotation_review_${entry.fieldId}`,
          text: `Review low-confidence ${field.nameZh}`,
          strength: "review",
          sourceRef,
          fieldId: entry.fieldId
        });
      }
      return;
    }
    const section = sectionFor(field);
    if (!section) return;
    if (!SECTION_BY_MAPPING[field.generationMapping]) {
      fail("VISUAL_CONSTRAINT_ANNOTATION_MAPPING_INVALID", "Ontology generation mapping is unsupported", { fieldId: field.fieldId });
    }
    result[section].push({
      code: `annotation_${entry.fieldId}`,
      text: `${field.nameZh}: ${Array.isArray(entry.value) ? entry.value.join(", ") : entry.value}`,
      strength: strengthFor(field),
      sourceRef,
      fieldId: entry.fieldId,
      operator: operatorFor(field),
      value: entry.value
    });
  });
  return deepFreeze(result);
}

module.exports = { adaptAnnotationToConstraints };
