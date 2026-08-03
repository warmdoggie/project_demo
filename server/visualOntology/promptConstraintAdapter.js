const { validateVisualConstraintPack } = require("./constraintCompiler");

function renderSection(title, lines) {
  return lines.length ? `【${title}】\n${lines.join("\n")}` : "";
}

function renderRules(pack, sections) {
  return sections.flatMap((section) => pack[section]).map((item) => `- ${item.text} [${item.sourceRef}]`);
}

function renderVisualConstraintSections(pack) {
  if (pack == null) return null;
  validateVisualConstraintPack(pack);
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
