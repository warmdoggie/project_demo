const { createHttpError } = require("../utils/errors");
const { CONSTRAINT_PACK_ARTIFACT_TYPE, validateResearchConstraintPack } = require("../visualResearch/constraintAdapter");
const { validateVisualConstraintPack } = require("./constraintCompiler");

function renderSection(title, lines) {
  return lines.length ? `【${title}】\n${lines.join("\n")}` : "";
}

function renderRules(pack, sections) {
  return sections.flatMap((section) => pack[section]).map((item) => `- ${item.text} [${item.sourceKey}]`);
}

function verificationInput(artifact, dependencies, authority) {
  if (dependencies !== undefined || authority !== undefined) return { artifact, dependencies, authority };
  const keys = artifact && typeof artifact === "object" && !Array.isArray(artifact) ? Object.keys(artifact) : [];
  if (keys.length !== 3 || !["artifact", "dependencies", "authority"].every((key) => Object.prototype.hasOwnProperty.call(artifact, key))) {
    throw createHttpError(400, "VISUAL_CONSTRAINT_PACK_INVALID", "Prompt rendering requires a signed pack verification context");
  }
  return artifact;
}

function renderVisualConstraintSections(artifact, dependencies, authority) {
  if (artifact == null) return null;
  const context = verificationInput(artifact, dependencies, authority);
  const pack = context.artifact?.artifactType === CONSTRAINT_PACK_ARTIFACT_TYPE
    ? validateResearchConstraintPack(context.artifact, context.dependencies, context.authority)
    : validateVisualConstraintPack(context.artifact, context.dependencies, context.authority);
  return {
    visualRequirements: renderSection("结构化视觉要求", [
      "商品身份与事实优先。",
      ...renderRules(pack, ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections"])
    ]),
    visualEvidence: renderSection("结构化视觉证据", renderRules(pack, ["copyRules", "negativeConstraints"])),
    visualReview: renderSection("结构化视觉复核", renderRules(pack, ["evaluationRules", "manualReviewTriggers"]))
  };
}

module.exports = { renderVisualConstraintSections };
