const { createHttpError } = require("../utils/errors");
const { buildAssetManifest, createExecutionPackage } = require("./promptExecutionPackage");
const { adaptPromptSections } = require("./promptProviderAdapter");

const NEGATIVE_TEXT = Object.freeze({
  additional_product: "不得添加额外商品主体",
  unregistered_accessory: "不得添加未登记的配件或赠品",
  altered_packaging: "不得改变包装结构、材质或标签位置",
  unregistered_claim: "不得新增、暗示或夸大未经批准的功效与承诺",
  incorrect_logo: "不得改写、变形或替换品牌 Logo",
  incorrect_packaging_text: "不得改写、翻译、增删或拼错包装文字"
});

const NO_SUITE_CONTACT_SHEET = Object.freeze({
  code: "NO_SUITE_CONTACT_SHEET",
  text: "只完成当前图位；不要把整套套图、其他图位任务或 5–6 张缩略图联系表/故事板塞进当前画布。当前图位明确要求的多色上脸、对比、多角度、步骤或其他多区域构图仍须正常执行。"
});

const GENERIC_COPY = Object.freeze({
  hero: "Discover the Details",
  usage_scene: "Designed for Everyday Use",
  multi_angle: "See Every Angle",
  ambient_scene: "Made to Stand Out",
  model: "See the Complete Look",
  core_selling_point: "Explore the Product",
  product_detail: "A Closer Look",
  comparison: "Compare the Details",
  dimensions: "Product Dimensions",
  specification_table: "Product Specifications",
  accessories: "What's Included",
  craft: "Made with Attention to Detail",
  sku_series: "Explore the Collection",
  ingredients: "Product Ingredients",
  usage_advice: "How to Use",
  after_sales: "Customer Support",
  purchase_guide: "Choose Your Option"
});

function linesSection(title, lines) {
  const unique = [...new Set(lines.map((line) => String(line || "").trim()).filter(Boolean))];
  return unique.length ? `【${title}】\n${unique.join("\n")}` : "";
}

function renderFactLines(registry) {
  const values = new Set();
  const lines = [];
  for (const item of registry?.facts || []) {
    if (item.lockLevel === "reference_only" || !item.value || values.has(item.value)) continue;
    values.add(item.value);
    lines.push(`${item.type}：${item.value}`);
  }
  return lines;
}

function compositionLines(skill, creativeIr) {
  if (!creativeIr) {
    const scale = Math.round((skill.compositionRules.productScaleRange.min + skill.compositionRules.productScaleRange.max) / 2);
    return [
      `使用 ${skill.compositionRules.allowedLayoutTypes[0]} 布局`,
      `商品位于 ${skill.compositionRules.allowedProductAnchors[0]}，商品主体占画面约 ${scale}%`,
      "清晰呈现商品主体，保持适合电商浏览的视觉层级"
    ];
  }
  const composition = creativeIr.composition;
  return [
    `使用 ${composition.layoutType} 布局`,
    `商品位于 ${composition.productAnchor}，商品主体占画面约 ${composition.productScalePercent}%`,
    `商品旋转 ${composition.productRotationDegrees} 度，画面内商品数量 ${composition.productCount}`,
    `文案留白区域 ${composition.negativeSpaceZone}，景深层次 ${composition.depthLayers.join("、")}`,
    `镜头：${creativeIr.camera.shotType}，${creativeIr.camera.viewAngle}，${creativeIr.camera.elevation}，${creativeIr.camera.lensStyle}，景深 ${creativeIr.camera.depthOfField}`,
    `商品呈现：组合 ${creativeIr.productPresentation.grouping}，遮挡 ${creativeIr.productPresentation.occlusion}，接触面 ${creativeIr.productPresentation.contactSurface}`
  ];
}

function atmosphereLines(creativeIr, constraints) {
  if (!creativeIr) return [`视觉风格：${constraints?.visualStyle || "干净、清晰、专业的电商商品视觉"}`];
  return [
    `视觉风格：${constraints?.visualStyle || "干净、清晰、专业的电商商品视觉"}`,
    `灯光：主光 ${creativeIr.lighting.keyLight}，补光 ${creativeIr.lighting.fillLight}，对比度 ${creativeIr.lighting.contrast}，阴影 ${creativeIr.lighting.shadowStyle}`,
    `背景：${creativeIr.background.type}，配色 ${creativeIr.background.palette.join("、")}，质感 ${creativeIr.background.texture}${creativeIr.background.environment ? `，环境 ${creativeIr.background.environment}` : ""}`,
    `艺术指导：视觉密度 ${creativeIr.artDirection.visualDensity}，风格强度 ${creativeIr.artDirection.styleStrength}，图形母题 ${(creativeIr.artDirection.graphicMotifs || []).join("、") || "无"}`,
    ...(creativeIr.props || []).map((prop) => `辅助道具：${prop.type} / ${prop.name} / ${prop.position}`)
  ];
}

function productIdentityLines(productVisualIr) {
  if (!productVisualIr) return ["product identity reference: strictly follow supplied product identity assets"];
  return [
    "product identity reference: strictly follow supplied product identity assets",
    `观察到的商品几何：${productVisualIr.geometry.containerShape}，${productVisualIr.geometry.capShape}，${productVisualIr.geometry.proportions}`,
    productVisualIr.materials.length ? `观察到的材质：${productVisualIr.materials.join("、")}` : "",
    productVisualIr.colors.length ? `观察到的颜色：${productVisualIr.colors.map((item) => `${item.role} ${item.value}`).join("、")}` : "",
    productVisualIr.uncertainties.length ? `视觉不确定项：${productVisualIr.uncertainties.join("、")}，不得自行补全` : ""
  ].filter(Boolean);
}

function styleReferenceLines(styleIr) {
  if (!styleIr) return [];
  return [
    `style reference: ${styleIr.composition.layoutFamily}，视觉密度 ${styleIr.composition.visualDensity}，留白 ${styleIr.composition.negativeSpace}`,
    `风格镜头：${styleIr.camera.viewAngle}，${styleIr.camera.lensCharacter}`,
    `风格灯光：${styleIr.lighting.key}，对比度 ${styleIr.lighting.contrast}，阴影 ${styleIr.lighting.shadow}`,
    `风格配色：${[...styleIr.palette.dominant, ...styleIr.palette.accent].join("、")}，${styleIr.palette.relationship}`,
    styleIr.materials.length ? `风格材质：${styleIr.materials.join("、")}` : "",
    styleIr.graphicMotifs.length ? `风格图形母题：${styleIr.graphicMotifs.join("、")}` : "",
    `禁止继承风格参考图身份：${styleIr.excludedIdentity.join("、")}`
  ].filter(Boolean);
}

function approvedClaimLines(creativeIr, constraints) {
  const claims = Object.fromEntries((constraints?.claimRegistry || []).map((claim) => [claim.claimId, claim]));
  return (creativeIr?.copy?.claimRefs || []).map((claimId) => claims[claimId])
    .filter((claim) => claim && ["verified", "approved"].includes(claim.status))
    .map((claim) => `已核验卖点：${claim.value}`);
}

function selectedCopy(skill, creativeIr, constraints) {
  const copyId = creativeIr?.copy?.approvedCopyId;
  if (copyId) {
    const approved = constraints?.approvedCopy?.[copyId];
    if (!approved) throw createHttpError(400, "VALIDATION_ERROR", "Creative plan selected copy that is not approved", { copyId });
    return approved;
  }
  return GENERIC_COPY[skill.slotId];
}

function copyLines(skill, creativeIr, constraints) {
  const copy = selectedCopy(skill, creativeIr, constraints);
  const zone = creativeIr?.copy?.zone || skill.copyRules.safeZones[0];
  const alignment = creativeIr?.copy?.alignment || "center";
  return [
    `画面广告文案仅使用英文：${copy}`,
    `文案位置 ${zone}，对齐方式 ${alignment}`,
    "包装上的既有文字属于产品事实，不得翻译、改写、增删或替换"
  ];
}

function compilePromptItem(input = {}) {
  const { facts = {}, registry, skill, constraints = {}, creativeIr = null, assets = [], versions = {} } = input;
  if (!skill?.slotId || !registry?.facts) throw createHttpError(400, "VALIDATION_ERROR", "Compiler requires a slot skill and fact registry");
  if (skill.executorType === "deterministic" && creativeIr) {
    throw createHttpError(400, "VALIDATION_ERROR", "Deterministic slots cannot accept Creative IR", { slotId: skill.slotId });
  }
  if (skill.executorType !== "deterministic" && !creativeIr) {
    throw createHttpError(400, "VALIDATION_ERROR", "Planner and hybrid slots require Creative IR", { slotId: skill.slotId });
  }

  const sections = {
    task: linesSection("任务与平台", [`为 ${constraints.platform || "TEMU"} 生成 ${skill.slotId} 电商图片`, "输出一张可直接用于商品详情页的完整画面"]),
    scope: linesSection("当前图位边界", [
      `只完成当前图位（${skill.slotId}），输出一张最终成品图`,
      "不要展示整套套图或其他图位；保留当前任务明确要求的拼接、对比、多色上脸和多角度构图"
    ]),
    productFacts: linesSection("产品事实", renderFactLines(registry)),
    productIdentity: linesSection("商品视觉身份", productIdentityLines(constraints.productVisualIr)),
    composition: linesSection("构图与镜头", compositionLines(skill, creativeIr)),
    styleReference: linesSection("风格参考", styleReferenceLines(constraints.styleIr)),
    atmosphere: linesSection("光线、背景与道具", atmosphereLines(creativeIr, constraints)),
    copy: linesSection("画面文字与已核验卖点", [...copyLines(skill, creativeIr, constraints), ...approvedClaimLines(creativeIr, constraints)]),
    consistency: linesSection("产品一致性", ["严格依据产品标准参考图保持产品外观、包装结构、Logo、标签位置、颜色和材质一致", "风格参考图只用于构图、光线和氛围，不得复制其中的商品主体"])
  };
  const negativeInstructions = [
    ...skill.negativeElements.map((code) => ({ code, text: NEGATIVE_TEXT[code] || `避免 ${code}` })),
    NO_SUITE_CONTACT_SHEET
  ];
  const assetManifest = buildAssetManifest(assets);
  const englishAdCopy = selectedCopy(skill, creativeIr, constraints);
  return createExecutionPackage({
    slotInstanceId: input.slotInstanceId,
    slotIndex: input.slotIndex,
    facts,
    registry,
    skill,
    constraints,
    creativeIr,
    assetManifest,
    versions,
    renderedPromptText: adaptPromptSections(constraints.generationProvider, sections),
    englishAdCopy,
    negativeInstructions
  });
}

module.exports = { compilePromptItem };
