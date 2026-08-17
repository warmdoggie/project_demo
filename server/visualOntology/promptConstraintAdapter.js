const { createHttpError } = require("../utils/errors");
const { CONSTRAINT_PACK_ARTIFACT_TYPE, validateResearchConstraintPack } = require("../visualResearch/constraintAdapter");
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

const STRUCTURED_VALUE_LABELS = Object.freeze({
  identity: "身份一致",
  balanced: "均衡",
  diagonal: "对角线构图",
  fresh: "清新",
  partial: "部分遮挡",
  subordinate: "辅助"
});

const PATTERN_FORBIDDEN_LABELS = Object.freeze({
  competitor_identity: "不得出现竞争对手身份",
  unverified_claim: "不得出现未经核验的功效宣称",
  incorrect_sku: "不得出现不正确的商品编号"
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

function chineseRuleText(item, allowedOriginals = []) {
  const text = String(item.text || "").trim();
  let scrubbed = text;
  [...new Set(allowedOriginals.map((value) => String(value || "").trim()).filter(Boolean))]
    .sort((left, right) => right.length - left.length)
    .forEach((value) => { scrubbed = scrubbed.split(value).join(""); });
  scrubbed = scrubbed.replace(/SKU|Logo|TEMU/g, "").replace(/\b\d+(?:\.\d+)?\s*(?:ml|mm)\b/gi, "");
  if (!/[A-Za-z]{2,}/.test(scrubbed)) return text;
  localizationError(item);
}

function researchRuleText(item, allowedOriginals = []) {
  const localized = chineseRuleText(item, allowedOriginals);
  if (!/[\u3400-\u9fff]/u.test(localized)) localizationError(item);
  return localized;
}

function localizedStructuredValue(value, item, allowedOriginals = []) {
  if (Array.isArray(value)) return value.map((entry) => localizedStructuredValue(entry, item, allowedOriginals)).join("、");
  if (typeof value === "number") return String(value);
  const normalized = String(value || "");
  if (/[㐀-鿿]/u.test(normalized)) return normalized;
  if (allowedOriginals.includes(normalized)) return normalized;
  if (STRUCTURED_VALUE_LABELS[normalized]) return STRUCTURED_VALUE_LABELS[normalized];
  try {
    return reviewLabel(normalized, `constraint.${item.fieldId}`);
  } catch (_) {
    localizationError(item);
  }
}

function renderFieldRule(item, prefix, context) {
  const field = getFieldDefinition(item.fieldId);
  const value = item.operator === "range" && Array.isArray(item.value)
    ? `${localizedStructuredValue(item.value[0], item, context.allowedOriginals)} 至 ${localizedStructuredValue(item.value[1], item, context.allowedOriginals)}`
    : localizedStructuredValue(item.value, item, context.allowedOriginals);
  return `${prefix}「${field.nameZh}」：${OPERATOR_LABELS[item.operator] || "约束"} ${value}`;
}

function renderVerifiedConstraintRule(item, context = {}) {
  const allowedOriginals = context.allowedOriginals || [];
  if (context.researchPack) return researchRuleText(item, allowedOriginals);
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
  if (String(item.sourceKey || "").startsWith("slot:") && item.strength === "negative") return item.text;
  if (item.code.startsWith("fabe_visual_")) {
    const content = String(item.text || "").replace(/^Show\s+/, "").trim();
    if (content === String(item.text || "").trim()) localizationError(item);
    return `展示${chineseRuleText({ ...item, text: content }, allowedOriginals)}`;
  }
  if (item.code.startsWith("fabe_copy_")) return chineseRuleText(item, allowedOriginals);
  if (item.code.startsWith("annotation_review_")) return `人工复核「${getFieldDefinition(item.fieldId).nameZh}」的低置信度证据`;
  if (item.code.startsWith("annotation_")) return renderFieldRule(item, "按已认证规则执行", context);
  if (PATTERN_FORBIDDEN_LABELS[item.code]) return PATTERN_FORBIDDEN_LABELS[item.code];
  if (item.code.startsWith("pattern_style_")) return "采用已批准模式方向，并避开已声明偏差";
  if (item.code.startsWith("pattern_")) return renderFieldRule(item, "按已批准模式执行", context);
  if (item.code === "evaluate_no_pattern_control") return "当前无已批准参考模式，复核已声明的偏差风险";
  if (item.code === "review_no_pattern_control_bias") return "人工复核当前无参考模式时的已声明偏差风险";
  localizationError(item);
}

function renderSection(title, lines) {
  return lines.length ? `【${title}】\n${lines.join("\n")}` : "";
}

function renderRules(pack, sections, context) {
  return sections.flatMap((section) => pack[section].map((item) => {
    const renderedText = renderVerifiedConstraintRule(item, context);
    return {
      section,
      code: item.code,
      sourceKey: item.sourceKey,
      sourceRef: item.sourceRef,
      fieldId: item.fieldId,
      ...(item.operator ? { operator: item.operator, value: item.value } : {}),
      renderedText
    };
  }));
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
  const researchPack = context.artifact?.artifactType === CONSTRAINT_PACK_ARTIFACT_TYPE;
  const pack = researchPack
    ? validateResearchConstraintPack(context.artifact, context.dependencies, context.authority)
    : validateVisualConstraintPack(context.artifact, context.dependencies, context.authority);
  const renderContext = {
    researchPack,
    allowedOriginals: (context.dependencies.factRegistry?.facts || [])
      .filter((fact) => fact.lockLevel === "exact")
      .map((fact) => fact.value)
  };
  const visualRequirements = renderRules(pack, ["identityLocks", "requiredVisuals", "compositionTargets", "styleDirections"], renderContext);
  const visualEvidence = renderRules(pack, ["copyRules", "negativeConstraints"], renderContext);
  const visualReview = renderRules(pack, ["evaluationRules", "manualReviewTriggers"], renderContext);
  return {
    visualRequirements: renderSection("结构化视觉要求", [
      "商品身份与事实优先。",
      ...visualRequirements.map((rule) => `- ${rule.renderedText}`)
    ]),
    visualEvidence: renderSection("结构化视觉证据", visualEvidence.map((rule) => `- ${rule.renderedText}`)),
    visualReview: renderSection("结构化视觉复核", visualReview.map((rule) => `- ${rule.renderedText}`)),
    ruleSources: [...visualRequirements, ...visualEvidence, ...visualReview]
  };
}

module.exports = { renderVerifiedConstraintRule, renderVisualConstraintSections };
