const { validateAnnotationRecord } = require("./annotationSchema");
const { getFieldDefinition } = require("./ontologyCatalog");
const { deepFreeze } = require("./artifactSchema");

const SECTIONS = ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections", "copyRules", "negativeConstraints", "evaluationRules", "manualReviewTriggers"];

function operatorFor(field) {
  return field.dataType === "array" ? "includes" : "equals";
}

function sectionFor(field) {
  if (field.evidenceType === "fact") return null;
  if (field.evidenceType === "evaluation") return "evaluationRules";
  if (field.evidenceType === "inference" || field.constraintStrength === "soft" || field.generationMapping === "style_direction") return "styleDirections";
  if (field.constraintStrength === "negative" || field.generationMapping === "negative_constraint") return "negativeConstraints";
  if (field.generationMapping === "copy_rule") return "copyRules";
  if (["required_visual", "slot_target", "commercial_target"].includes(field.generationMapping)) return "requiredVisuals";
  if (field.generationMapping === "evaluation_rule" || field.generationMapping === "suite_rule") return "evaluationRules";
  return "compositionTargets";
}

function adaptAnnotationToConstraints(record, context) {
  const normalized = validateAnnotationRecord(record, context);
  const result = Object.fromEntries(SECTIONS.map((section) => [section, []]));
  normalized.values.filter((entry) => entry.state === "observed").forEach((entry) => {
    const field = getFieldDefinition(entry.fieldId);
    const sourceRef = `annotation:${normalized.sampleId}:${entry.fieldId}`;
    if (entry.confidence < 0.8) {
      if (field.constraintStrength === "hard" || field.errorSeverity === "critical" || ["identity_lock", "copy_rule"].includes(field.generationMapping)) {
        result.manualReviewTriggers.push({ code: `annotation_review_${entry.fieldId}`, text: `Review low-confidence ${field.nameZh}`, strength: "review", sourceRef, fieldId: entry.fieldId });
      }
      return;
    }
    const section = sectionFor(field);
    if (!section) return;
    result[section].push({
      code: `annotation_${entry.fieldId}`,
      text: `${field.nameZh}: ${Array.isArray(entry.value) ? entry.value.join(", ") : entry.value}`,
      strength: section === "styleDirections" ? "direction" : section === "copyRules" ? "copy" : section === "negativeConstraints" ? "negative" : section === "evaluationRules" ? "evaluation" : "target",
      sourceRef,
      fieldId: entry.fieldId,
      operator: operatorFor(field),
      value: entry.value
    });
  });
  return deepFreeze(result);
}

module.exports = { adaptAnnotationToConstraints };
