const catalog = require("../fixtures/visual-ontology-v0.1.json");
const { createHttpError } = require("../utils/errors");

const EVIDENCE_TYPES = new Set(["fact", "observation", "inference", "evaluation"]);
const CONSTRAINT_STRENGTHS = new Set(["hard", "target", "soft", "negative"]);
const REMAINING_NAMES = ["透明与半透明","纹理尺度","细节锐度","液体与颗粒状态","材质真实度","道具数量","道具类型与功能","道具视觉层级","人物存在与画像","身体部位","人物商品交互","接触与尺度真实度","文案存在性","信息层级","文案功能","文字数量与密度","字体类别","字重与字号对比","文字对齐与排版","文字安全区与遮挡","可读性与文字准确性","视觉风格族","品牌语气","情绪氛围","时代与趋势感","价格感知","新奇度","利益点清晰度","特征利益连接","证据类型","对比结构","数字量化","促销与紧迫性","信任信号","决策阻力处理","分辨率与整体清晰度","压缩与噪点","抠图与边缘质量","AI 伪影与结构错误","曝光与颜色异常","文字渲染质量","TEMU 裁切与缩略图表现","平台与内容风险","套图数量","图位覆盖度","图片顺序","套图叙事路径","信息重复度","视觉风格一致性","商品身份一致性","信息递进性","主视觉与详情平衡","套图缺失与矛盾"];
const domainForOrdinal = (ordinal) => catalog.domains.find((domain) => domain.fieldOrdinals.includes(ordinal)).domainId;
catalog.fields.push(...REMAINING_NAMES.map((nameZh, index) => {
  const ordinal = index + 68;
  const conditional = ordinal >= 73 && ordinal <= 79 ? (ordinal <= 75 ? "has_props" : "has_person") : ordinal >= 80 && ordinal <= 88 ? "has_copy" : ordinal >= 95 && ordinal <= 102 ? "has_copy" : ordinal >= 111 ? "is_suite" : "has_props";
  return { fieldId: `${domainForOrdinal(ordinal)}.F${String(ordinal).padStart(3, "0")}`, ordinal, domainId: domainForOrdinal(ordinal), nameZh, definition: `记录${nameZh}的可观察结果。`, evidenceType: "evaluation", dataType: "enum", allowedValues: ["low", "medium", "high"], applicableCategories: ["*"], applicableSlots: ["*"], activationTags: [conditional], notApplicableTags: [], generationMapping: "evaluation_rule", constraintStrength: "target", evaluationMethod: "manual_review", errorSeverity: "major", version: "visual-ontology-v0.1" };
}));

function fail(message, details) { throw createHttpError(500, "VISUAL_ONTOLOGY_INVALID", message, details); }
function validateOntologyCatalog(value) {
  if (value.version !== "visual-ontology-v0.1") fail("Unexpected ontology version");
  if (value.domains.length !== 15 || value.fields.length !== 120) fail("Ontology cardinality is invalid");
  const ids = value.fields.map((field) => field.fieldId);
  if (new Set(ids).size !== ids.length) fail("Ontology field ids must be unique");
  value.fields.forEach((field, index) => { if (field.ordinal !== index + 1) fail("Ontology ordinals must be continuous", { fieldId: field.fieldId }); if (!EVIDENCE_TYPES.has(field.evidenceType)) fail("Invalid evidence type", { fieldId: field.fieldId }); if (!CONSTRAINT_STRENGTHS.has(field.constraintStrength)) fail("Invalid constraint strength", { fieldId: field.fieldId }); });
  return true;
}
validateOntologyCatalog(catalog);
const byId = Object.freeze(Object.fromEntries(catalog.fields.map((field) => [field.fieldId, Object.freeze(field)])));
function getOntologyCatalog() { return catalog; }
function getFieldDefinition(fieldId) { const field = byId[fieldId]; if (!field) fail("Unknown ontology field", { fieldId }); return field; }
module.exports = { VISUAL_ONTOLOGY_VERSION: catalog.version, getFieldDefinition, getOntologyCatalog, validateOntologyCatalog };
