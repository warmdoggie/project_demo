const { createHttpError } = require("../utils/errors");
const { buildAssetManifest, createExecutionPackage } = require("./promptExecutionPackage");
const { adaptPromptSections } = require("./promptProviderAdapter");
const { COMMON_PRODUCT_IDENTITY_LOCKS, NEGATIVE_TEXT_BY_CODE } = require("./productRetouchPolicy");
const { renderVisualConstraintSections } = require("../visualOntology/promptConstraintAdapter");

const PRODUCT_IDENTITY_LOCK_TEXT_BY_CODE = Object.freeze({
  shape: "产品形状",
  structure: "结构",
  proportions: "比例",
  color: "颜色",
  material: "材质",
  logo: "Logo",
  packaging_text: "包装文字",
  sku: "SKU"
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

const CN = Object.freeze({
  hero: "高端产品主视觉", usage_scene: "真实使用场景", multi_angle: "多角度展示", ambient_scene: "氛围场景",
  model: "模特效果", core_selling_point: "核心卖点", product_detail: "产品细节", comparison: "效果对比",
  dimensions: "尺寸规格", specification_table: "规格参数", accessories: "配件展示", craft: "工艺说明",
  sku_series: "SKU 系列", ingredients: "成分说明", usage_advice: "使用方法", after_sales: "售后保障", purchase_guide: "购买引导",
  single_focus: "单一视觉中心", human_interaction: "人物与产品互动", contextual_use: "真实环境使用", angle_grid: "多角度网格",
  radial_angles: "放射式多角度", atmospheric_focus: "氛围主视觉", layered_still_life: "分层静物", model_interaction: "模特互动",
  beauty_closeup: "美妆局部特写", benefit_callout: "卖点标注", macro_detail: "微距细节", detail_inset: "局部放大框",
  split_comparison: "左右分栏对比", paired_comparison: "成对对比", dimension_diagram: "尺寸标注图", specification_panel: "规格信息面板",
  center: "画面中心", center_left: "画面左中部", center_right: "画面右中部", distributed: "均衡分布", lower_center: "画面下方中心",
  top_left: "左上方", top_right: "右上方", top_center: "上方中心", bottom_center: "下方中心", side_panel: "侧边信息区",
  medium_closeup: "中近景", closeup: "近景", wide: "广角全景", full: "完整全景", macro: "微距", detail: "细节特写", grid: "网格式镜头",
  front: "正面", front_three_quarter: "正面四分之三角度", side: "侧面", top_down: "俯拍", low_angle: "低角度仰拍", eye_level: "平视", multiple: "多个有效角度",
  shallow: "浅景深", medium: "中等景深", deep: "深景深", studio_gradient: "摄影棚渐变背景", studio_solid: "纯色摄影棚背景",
  lifestyle: "生活方式场景", contextual: "真实语境场景", white: "纯白背景", texture: "材质纹理背景", clean: "干净细腻",
  low: "低", high: "高", brand_primary: "品牌主色", brand_secondary: "品牌辅助色", soft_white: "柔和白", pure_white: "纯白",
  warm_neutral: "暖中性色", cool_neutral: "冷中性色", neutral_gray: "中性灰"
});

function cn(value) {
  return CN[value] || String(value || "").replaceAll("_", " ");
}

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
      `采用${cn(skill.compositionRules.allowedLayoutTypes[0])}，形成清晰的视觉中心`,
      `商品位于${cn(skill.compositionRules.allowedProductAnchors[0])}，商品主体占画面约 ${scale}%`,
      "清晰呈现商品主体，保持适合电商浏览的视觉层级"
    ];
  }
  const composition = creativeIr.composition;
  return [
    `采用${cn(composition.layoutType)}，并建立明确的浏览动线`,
    `商品位于${cn(composition.productAnchor)}，商品主体占画面约 ${composition.productScalePercent}%`,
    `商品旋转 ${composition.productRotationDegrees} 度，画面内商品数量 ${composition.productCount}`,
    `文案留白安排在${cn(composition.negativeSpaceZone)}，前景、中景和背景保持清楚的层次关系`,
    `采用${cn(creativeIr.camera.shotType)}、${cn(creativeIr.camera.viewAngle)}和${cn(creativeIr.camera.elevation)}，使用${cn(creativeIr.camera.depthOfField)}`,
    `商品呈现：组合 ${creativeIr.productPresentation.grouping}，遮挡 ${creativeIr.productPresentation.occlusion}，接触面 ${creativeIr.productPresentation.contactSurface}`
  ];
}

function atmosphereLines(creativeIr, constraints) {
  if (!creativeIr) return [`视觉风格：${constraints?.visualStyle || "干净、清晰、专业的电商商品视觉"}`];
  return [
    `视觉风格：${constraints?.visualStyle || "干净、清晰、专业的电商商品视觉"}`,
    `灯光使用柔和商业摄影逻辑：主光 ${cn(creativeIr.lighting.keyLight)}，补光 ${cn(creativeIr.lighting.fillLight)}，${cn(creativeIr.lighting.contrast)}对比度，阴影自然落地`,
    `背景采用${cn(creativeIr.background.type)}，配色使用${creativeIr.background.palette.map(cn).join("、")}，整体保持${cn(creativeIr.background.texture)}质感${creativeIr.background.environment ? `，场景为${cn(creativeIr.background.environment)}` : ""}`,
    `艺术指导保持${cn(creativeIr.artDirection.visualDensity)}视觉密度和${cn(creativeIr.artDirection.styleStrength)}风格强度，图形元素为 ${(creativeIr.artDirection.graphicMotifs || []).join("、") || "无"}`,
    ...(creativeIr.props || []).map((prop) => `辅助道具：${prop.type} / ${prop.name} / ${prop.position}`)
  ];
}

function productIdentityLines(productVisualIr) {
  if (!productVisualIr) return ["严格遵循已提供的产品身份参考图，不得自行改造商品"];
  return [
    "严格遵循已提供的产品身份参考图，不得自行改造商品",
    `观察到的商品几何：${productVisualIr.geometry.containerShape}，${productVisualIr.geometry.capShape}，${productVisualIr.geometry.proportions}`,
    productVisualIr.materials.length ? `观察到的材质：${productVisualIr.materials.join("、")}` : "",
    productVisualIr.colors.length ? `观察到的颜色：${productVisualIr.colors.map((item) => `${item.role} ${item.value}`).join("、")}` : "",
    productVisualIr.uncertainties.length ? `视觉不确定项：${productVisualIr.uncertainties.join("、")}，不得自行补全` : ""
  ].filter(Boolean);
}

function productIdentityPolicyLine() {
  const labels = COMMON_PRODUCT_IDENTITY_LOCKS.map((code) => PRODUCT_IDENTITY_LOCK_TEXT_BY_CODE[code] || code);
  return `${labels.slice(0, -1).join("、")}和 ${labels.at(-1)} 必须保持；产品自带 Logo 和包装文字必须保留。`;
}

function styleReferenceLines(styleIr) {
  if (!styleIr) return [];
  return [
    `风格参考：${cn(styleIr.composition.layoutFamily)}，视觉密度 ${cn(styleIr.composition.visualDensity)}，留白 ${cn(styleIr.composition.negativeSpace)}`,
    `风格镜头：${cn(styleIr.camera.viewAngle)}，${cn(styleIr.camera.lensCharacter)}`,
    `风格灯光：${styleIr.lighting.key}，对比度 ${styleIr.lighting.contrast}，阴影 ${styleIr.lighting.shadow}`,
    `风格配色：${[...styleIr.palette.dominant, ...styleIr.palette.accent].join("、")}，${styleIr.palette.relationship}`,
    styleIr.materials.length ? `风格材质：${styleIr.materials.join("、")}` : "",
    styleIr.graphicMotifs.length ? `风格图形母题：${styleIr.graphicMotifs.join("、")}` : "",
    `禁止继承风格参考图身份：${styleIr.excludedIdentity.join("、")}`
  ].filter(Boolean);
}

function approvedClaimLines(skill, creativeIr, constraints) {
  const claims = Object.fromEntries((constraints?.claimRegistry || []).map((claim) => [claim.claimId, claim]));
  const referenced = (creativeIr?.copy?.claimRefs || []).map((claimId) => claims[claimId]);
  const grouped = ["core_selling_point", "comparison"].includes(skill.slotId)
    ? (constraints?.claimRegistry || []).filter((claim) => String(claim.value || "").startsWith("SKU "))
    : [];
  return [...new Map([...referenced, ...grouped].filter(Boolean).map((claim) => [claim.claimId, claim])).values()]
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

  const negativeInstructions = [
    ...skill.negativeElements.map((code) => ({ code, text: NEGATIVE_TEXT_BY_CODE[code] || `避免 ${code}` })),
    NO_SUITE_CONTACT_SHEET
  ];
  const sections = {
    task: linesSection("定位与销售目的", [
      `本张定位：${cn(skill.slotId)}，用于 ${constraints.platform || "TEMU"} 电商展示`,
      creativeIr?.objective ? `销售目的：${creativeIr.objective}` : "清晰、准确地传达本图位的商品信息",
      creativeIr?.creativeDirection ? `创意方向：${creativeIr.creativeDirection}` : "采用适合当前图位的专业商业视觉",
      constraints.userDirection ? `用户对本张的补充要求：${constraints.userDirection}` : ""
    ]),
    scope: linesSection("当前图位边界", [
      `只完成当前图位（${skill.slotId}），输出一张最终成品图`,
      "不要展示整套套图或其他图位；保留当前任务明确要求的拼接、对比、多色上脸和多角度构图"
    ]),
    productFacts: linesSection("产品事实", renderFactLines(registry)),
    productIdentity: linesSection("产品保真要求", [productIdentityPolicyLine(), "将用户提供的产品标准图作为唯一产品身份参考。", ...productIdentityLines(constraints.productVisualIr)]),
    subject: linesSection("主体、人物、动作与场景", [
      creativeIr?.creativeDirection || `围绕${cn(skill.slotId)}建立明确的主体叙事`,
      creativeIr ? `画面包含 ${creativeIr.composition.productCount} 个商品主体；${cn(creativeIr.composition.layoutType)}必须服务于本张销售目的` : "按已登记商品事实展示主体",
      constraints.userDirection || ""
    ]),
    composition: linesSection("构图、位置关系与视觉动线", compositionLines(skill, creativeIr).slice(0, 4)),
    camera: linesSection("镜头、景别、角度与景深", compositionLines(skill, creativeIr).slice(4)),
    styleReference: linesSection("风格参考", styleReferenceLines(constraints.styleIr)),
    atmosphere: linesSection("光线、背景、配色与材质", atmosphereLines(creativeIr, constraints)),
    copy: linesSection("英文广告文案与排版", [...copyLines(skill, creativeIr, constraints), ...approvedClaimLines(skill, creativeIr, constraints)]),
    negatives: linesSection("本图专属禁止事项", negativeInstructions.map((item) => item.text)),
    productConsistency: linesSection("产品一致性", ["严格依据产品标准参考图保持产品外观、包装结构、Logo、标签位置、颜色和材质一致。", "风格参考图只用于构图、光线和氛围，不得复制其中的商品主体。"]),
    consistency: linesSection("全套统一视觉规则", ["全套统一品牌配色、字体体系、材质表现和整体调性，但每张图的构图、主体位置、镜头、人物动作和背景必须按定位形成明显差异。"])
  };
  const visualSections = renderVisualConstraintSections(constraints.visualConstraintPack);
  sections.productIdentity = [sections.productIdentity, visualSections?.visualRequirements].filter(Boolean).join("\n\n");
  sections.copy = [sections.copy, visualSections?.visualEvidence].filter(Boolean).join("\n\n");
  sections.productConsistency = [sections.productConsistency, visualSections?.visualReview].filter(Boolean).join("\n\n");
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
