"use strict";

const { NEGATIVE_TEXT_BY_CODE, PRODUCT_RETOUCH_POLICY_VERSION } = require("./productRetouchPolicy");
const { fingerprintPromptInput } = require("./promptExecutionPackage");

const TASK_TITLES = Object.freeze({
  white_background_single: "单品白底精修",
  preserve_background_single: "保留背景精修",
  white_background_batch: "批量白底精修",
  commercial_retouch_general: "通用商品精修"
});

const LOCK_LABELS = Object.freeze({
  shape: "形状",
  structure: "结构",
  proportions: "比例",
  color: "颜色",
  material: "材质",
  logo: "Logo",
  packaging_text: "包装原文",
  sku: "SKU",
  position: "位置",
  angle: "角度",
  scale: "比例尺",
  negative_space: "负空间"
});

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function stringList(value) {
  return (Array.isArray(value) ? value : [value]).map(text).filter(Boolean);
}

function linesSection(title, lines) {
  const uniqueLines = [...new Set(stringList(lines))];
  return [`【${title}】`, ...(uniqueLines.length ? uniqueLines : ["遵循安全默认约束。"] )].join("\n");
}

function lockLabel(lock) {
  const normalized = text(lock);
  return LOCK_LABELS[normalized] || normalized;
}

function taskTitle(taskType) {
  const normalized = text(taskType);
  return TASK_TITLES[normalized] || "商品精修";
}

function factLines(productFacts) {
  const facts = productFacts && typeof productFacts === "object" ? productFacts : {};
  const lines = [];
  const productName = text(facts.productName);
  const brand = text(facts.brand);
  const dimensions = text(facts.dimensions);
  const packageText = stringList(facts.packageText);
  const packageOriginalText = stringList(facts.packageOriginalText);
  const confirmedSellingPoints = [
    ...stringList(facts.confirmedSellingPoints),
    ...stringList(facts.claims)
  ];

  if (productName) lines.push(`产品名称：${productName}`);
  if (brand) lines.push(`品牌：${brand}`);
  if (dimensions) lines.push(`尺寸/规格：${dimensions}`);
  if (packageText.length || packageOriginalText.length) {
    lines.push(`包装原文：${[...new Set([...packageText, ...packageOriginalText])].join("、")}`);
  }
  for (const sku of Array.isArray(facts.skus) ? facts.skus : []) {
    const values = typeof sku === "string"
      ? [text(sku)].filter(Boolean)
      : [text(sku?.id), text(sku?.label), text(sku?.color), text(sku?.specification)].filter(Boolean);
    if (values.length) lines.push(`SKU：${values.join(" / ")}`);
  }
  if (confirmedSellingPoints.length) lines.push(`已确认卖点：${[...new Set(confirmedSellingPoints)].join("、")}`);
  return lines;
}

function hasUncertainPackageText(productFacts) {
  const facts = productFacts && typeof productFacts === "object" ? productFacts : {};
  return stringList(facts.uncertainPackageText).length > 0;
}

function negativeInstructions(constraints, productFacts) {
  const instructions = [
    { code: "preserve_product_identity", text: "不得改变产品形状、结构、比例、颜色或材质" },
    { code: "preserve_identity_text", text: "不得删除、遮盖、篡改产品自身 Logo、包装原文或 SKU，也不得将其作为外部元素处理" },
    { code: "no_unprovided_facts", text: "不得虚构未明确提供的产品事实、卖点或文字" }
  ];
  const negativeElements = stringList(constraints?.negativeElements);
  for (const code of negativeElements) {
    instructions.push({
      code,
      text: NEGATIVE_TEXT_BY_CODE[code] || "不得出现未定义的禁止项"
    });
  }
  if (constraints?.background?.mode === "preserve") {
    instructions.push({ code: "preserve_source_background", text: "不得改变原始背景" });
  }
  const modifiers = stringList(productFacts?.retouchModifiers);
  const materialGuards = ["抑制镜面化", "抑制塑料化", "避免过度磨皮", "避免不真实高光"];
  const enabledGuards = materialGuards.filter((guard) => modifiers.includes(guard));
  if (enabledGuards.length) {
    instructions.push({ code: "preserve_natural_material", text: enabledGuards.join("、") });
  }
  return instructions;
}

function assetLines(inputAssets) {
  return (Array.isArray(inputAssets) ? inputAssets : []).map((asset, index) => {
    const assetId = text(asset?.assetId);
    const role = text(asset?.role);
    const order = Number.isInteger(asset?.order) ? asset.order : index;
    return assetId ? `资产 ${order + 1}：${assetId}${role ? `（${role}）` : ""}` : "";
  });
}

function compositionLines(constraints) {
  const composition = constraints?.composition || {};
  const lockedFields = stringList(composition.lockedFields).map(lockLabel);
  const lines = [];
  if (composition.lockToReference) lines.push("构图锁定为输入参考资产。");
  if (lockedFields.length) lines.push(`锁定字段：${lockedFields.join("、")}`);
  if (!composition.lockToReference && lockedFields.join("、") === "负空间") {
    lines.push("已允许重新构图；仅保留负空间约束。");
  }
  for (const binding of Array.isArray(composition.assetBindings) ? composition.assetBindings : []) {
    const assetId = text(binding?.assetId);
    const bindingLocks = stringList(binding?.lockedFields).map(lockLabel);
    if (assetId) lines.push(`资产绑定：${assetId}${bindingLocks.length ? `；锁定 ${bindingLocks.join("、")}` : ""}`);
  }
  return lines;
}

function compileProductRetouchPrompt({ productFacts, constraints } = {}) {
  const safeConstraints = constraints && typeof constraints === "object" ? constraints : {};
  const safeFacts = productFacts && typeof productFacts === "object" ? productFacts : {};
  const reviewReasons = [...new Set([
    ...stringList(safeConstraints.reviewReasons),
    ...(hasUncertainPackageText(safeFacts) ? ["uncertain_packaging_text"] : [])
  ])];
  const instructions = negativeInstructions(safeConstraints, safeFacts);
  const userDirection = text(safeConstraints.userDirection);
  const background = safeConstraints.background || {};
  const cameraLighting = safeConstraints.cameraLighting || {};
  const sections = [
    linesSection("任务与目标", [
      `任务类型：${taskTitle(safeConstraints.taskType)}`,
      userDirection ? `用户明确方向（优先于模板默认值）：${userDirection}` : "",
      "在不改变产品真实身份的前提下完成商品精修。"
    ]),
    linesSection("输入参考资产", assetLines(safeConstraints.inputAssets)),
    linesSection("产品事实", factLines(safeFacts)),
    linesSection("产品保真锁定", [
      stringList(safeConstraints.productLocks).length ? `锁定：${stringList(safeConstraints.productLocks).map(lockLabel).join("、")}` : "锁定产品真实身份。",
      "产品自身 Logo 与包装原文必须保真，不得作为需要删除的外部元素。"
    ]),
    linesSection("允许修改范围", stringList(safeConstraints.allowedAdjustments)),
    linesSection("精修要求", [...stringList(safeConstraints.retouchRequirements), ...stringList(safeFacts.retouchModifiers)]),
    linesSection("构图与位置", compositionLines(safeConstraints)),
    linesSection("镜头与灯光", [
      cameraLighting.preserveReference ? "保留参考图的镜头语言。" : "遵循输入参考资产。",
      ...stringList(cameraLighting.allow)
    ]),
    linesSection("背景与材质", [
      background.mode === "pure_white" ? `使用纯白背景 RGB ${text(background.rgb) || "255,255,255"}` : "",
      background.mode === "preserve" ? "保留原始背景。" : "",
      background.mode !== "pure_white" && background.mode !== "preserve"
        ? (userDirection ? "背景、灯光与精修目标优先遵循用户明确方向，其余沿用输入资产。" : "依据输入资产处理背景与材质。")
        : "",
      ...stringList(safeFacts.retouchModifiers)
    ]),
    linesSection("禁止事项", instructions.map((instruction) => instruction.text)),
    linesSection("输出规格", ["输出完成精修的商品图。", "保持自然材质、干净边缘与真实细节。"])
  ];
  const inputFingerprint = fingerprintPromptInput({
    productFacts: safeFacts,
    constraints: safeConstraints,
    policyVersion: PRODUCT_RETOUCH_POLICY_VERSION,
    negativeInstructions: instructions
  });

  return {
    promptText: sections.join("\n\n"),
    negativePrompt: instructions.map((instruction) => instruction.text).join("，"),
    negativeInstructions: instructions,
    policyVersion: PRODUCT_RETOUCH_POLICY_VERSION,
    inputFingerprint,
    requiresHumanReview: safeConstraints.requiresHumanReview === true || reviewReasons.length > 0,
    reviewReasons
  };
}

module.exports = {
  compileProductRetouchPrompt,
  linesSection
};
