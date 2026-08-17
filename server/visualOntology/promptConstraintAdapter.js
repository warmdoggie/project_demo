const { createHttpError } = require("../utils/errors");
const { validateVisualConstraintPack } = require("./constraintCompiler");
const { getFieldDefinition } = require("./ontologyCatalog");
const { reviewLabel } = require("../services/promptReviewLocalization");

const IDENTITY_LOCK_LABELS = Object.freeze({
  shape: "严格保持产品形状",
  structure: "严格保持产品结构",
  proportions: "严格保持产品比例",
  color: "严格保持产品颜色",
  material: "严格保持产品材质",
  logo: "严格保持产品标志",
  packaging_text: "严格保持包装文字",
  sku: "严格保持商品编号"
});

const OPERATOR_LABELS = Object.freeze({
  equals: "严格遵循已认证取值",
  includes: "满足已认证集合",
  range: "控制在已认证范围内",
  excludes: "排除已认证禁止项"
});

function localizationError(item) {
  throw createHttpError(400, "VISUAL_CONSTRAINT_REVIEW_LOCALIZATION_MISSING", "Signed visual constraint rule has no deterministic Chinese review rendering", {
    code: item?.code,
    sourceKey: item?.sourceKey,
    fieldId: item?.fieldId
  });
}

function originalValues(value) {
  return (Array.isArray(value) ? value : [value]).map((item) => String(item)).join("、");
}

function chineseRuleText(item) {
  const text = String(item.text || "").trim();
  if (!/[A-Za-z]{2,}/.test(text)) return text;
  localizationError(item);
}

function renderStructuredRule(item) {
  if (item.code.startsWith("identity_lock_")) {
    const label = IDENTITY_LOCK_LABELS[item.code.slice("identity_lock_".length)];
    if (!label) localizationError(item);
    return label;
  }
  if (item.code.startsWith("fact_")) return `严格按原文呈现：${originalValues(item.value)}`;
  if (item.code === "slot_layout") return `构图使用以下已登记布局之一：${item.value.map((value) => reviewLabel(value, "constraint.slot.layout")).join("、")}`;
  if (item.code === "slot_anchor") return `产品锚点使用以下已登记位置之一：${item.value.map((value) => reviewLabel(value, "constraint.slot.anchor")).join("、")}`;
  if (item.code === "slot_scale") return `产品占画面比例控制在 ${item.value[0]}% 至 ${item.value[1]}%`;
  if (item.code === "slot_count") return Array.isArray(item.value)
    ? `画面商品数量控制在 ${item.value[0]} 至 ${item.value[1]} 件`
    : `画面商品数量为 ${item.value} 件`;
  if (item.code === "evaluate_identity_preserved") return "复核产品身份是否保持一致";
  if (item.code === "evaluate_slot_composition") return "复核图位构图目标是否满足";
  if (item.sourceKey.startsWith("slot:") && item.strength === "negative") return item.text;
  if (item.code.startsWith("fabe_visual_")) {
    const content = String(item.text || "").replace(/^Show\s+/, "").trim();
    if (content === String(item.text || "").trim()) localizationError(item);
    return `展示${chineseRuleText({ ...item, text: content })}`;
  }
  if (item.code.startsWith("fabe_copy_")) return chineseRuleText(item);
  if (item.code.startsWith("annotation_review_")) return `人工复核「${getFieldDefinition(item.fieldId).nameZh}」的低置信度证据`;
  if (item.code.startsWith("annotation_")) return `按已认证${OPERATOR_LABELS[item.operator] || "约束"}执行「${getFieldDefinition(item.fieldId).nameZh}」`;
  if (item.code.startsWith("pattern_")) return `按已批准模式${OPERATOR_LABELS[item.operator] || "约束"}执行「${getFieldDefinition(item.fieldId).nameZh}」`;
  if (item.code === "evaluate_no_pattern_control") return "当前无已批准参考模式，复核已声明的偏差风险";
  if (item.code === "review_no_pattern_control_bias") return "人工复核当前无参考模式时的已声明偏差风险";
  return chineseRuleText(item);
}

function renderSection(title, lines) {
  return lines.length ? `【${title}】\n${lines.join("\n")}` : "";
}

function renderRules(pack, sections) {
  return sections.flatMap((section) => pack[section]).map((item) => `- ${renderStructuredRule(item)}`);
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
  const pack = validateVisualConstraintPack(context.artifact, context.dependencies, context.authority);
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
