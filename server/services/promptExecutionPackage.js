const crypto = require("crypto");
const { PRODUCT_RETOUCH_POLICY_VERSION } = require("./productRetouchPolicy");
const { createHttpError } = require("../utils/errors");

const PROMPT_COMPILER_VERSION = "prompt-compiler-v5";
const PROMPT_VERSION_BUNDLE = Object.freeze({
  plannerTemplateVersion: "temu-planner-v2",
  constraintSchemaVersion: "constraint-pack-v2",
  creativeSchemaVersion: "creative-ir-v3",
  skillCatalogVersion: "temu-skill-catalog-v1",
  compilerVersion: PROMPT_COMPILER_VERSION,
  productRetouchPolicyVersion: PRODUCT_RETOUCH_POLICY_VERSION,
  policyPackVersion: "temu-us-policy-2026-07",
  providerAdapterVersion: "apimart-gemini-v1"
});
const IDENTITY_CREATIVE_VERSION_BUNDLE = Object.freeze({
  compilerVersion: "identity-creative-prompt-compiler-v1",
  identitySchemaVersion: "product-identity-ir-v2",
  creativeSchemaVersion: "identity-creative-item-v1",
  layoutSchemaVersion: "layout-ir-v1"
});

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function fingerprintPromptInput(value) {
  return crypto.createHash("sha256").update(JSON.stringify(stableValue(value))).digest("hex");
}

function generationVersionBundle(input = {}) {
  const versions = input.versions || {};
  return {
    pipelineVersion: String(input.pipelineVersion || "").trim(),
    compilerVersion: String(input.compilerVersion || versions.compilerVersion || "").trim(),
    identitySchemaVersion: String(input.identitySchemaVersion || versions.identitySchemaVersion || "").trim(),
    providerContractVersion: String(input.providerContractVersion || versions.providerContractVersion || versions.providerAdapterVersion || "").trim()
  };
}

function buildAssetManifest(assets = []) {
  return assets.map((asset, index) => ({
    assetId: String(asset.assetId || asset.id || "").trim(),
    role: String(asset.role || "style_reference").trim(),
    order: Number.isInteger(asset.order) ? asset.order : index
  })).filter((asset) => asset.assetId).sort((left, right) => (
    left.order - right.order || left.role.localeCompare(right.role) || left.assetId.localeCompare(right.assetId)
  )).map((asset, index) => ({ ...asset, order: index }));
}

function appendEnglishAdCopyInstruction(renderedPromptText, englishAdCopy) {
  const copy = String(englishAdCopy || "").trim();
  const prompt = String(renderedPromptText || "");
  if (!copy) return prompt;
  const dedicatedOccurrences = prompt.split(/\r?\n/).filter((line) => {
    const trimmed = line.trim();
    if (trimmed === copy) return true;
    const separatorIndex = trimmed.search(/[:：=]/u);
    if (separatorIndex < 0) return false;
    const label = trimmed.slice(0, separatorIndex);
    const value = trimmed.slice(separatorIndex + 1).trim();
    return /(?:headline|callout|tagline|slogan|caption|advertising\s*copy|ad\s*copy|广告标题|广告文案|宣传语|口号)/iu.test(label)
      && value === copy;
  }).length;
  if (dedicatedOccurrences > 1) {
    throw createHttpError(400, "VALIDATION_ERROR", "Review Prompt contains ambiguous repeated English ad copy", {
      field: "englishAdCopy",
      occurrences: dedicatedOccurrences
    });
  }
  return [prompt, englishCopyInstruction(copy, prompt.includes(copy))].filter(Boolean).join("\n\n");
}

function englishCopyInstruction(englishAdCopy, copyIsInPrompt = false) {
  return [
    "【画面文字硬约束】",
    "美术说明中的文字只用于描述视觉意图，不得作为画面新增文字来源；画面新增广告文字只认本节的结构化文案。",
    copyIsInPrompt
      ? "正文中已存在与英文广告文案相同的原文；无需再次添加，只须确保画面广告文案逐字使用该原文，不得翻译、改写、增删或替换。"
      : `新增广告文字必须逐字使用以下英文原文，不得翻译、改写、增删或替换：${englishAdCopy}`,
    "除产品包装原本文字和上述英文广告文案外，不得出现中文广告文字或其他未授权新增文字。"
  ].join("\n");
}

function createExecutionPackage(input) {
  const versions = { ...PROMPT_VERSION_BUNDLE };
  const fingerprintSource = {
    slotInstanceId: input.slotInstanceId || input.skill.slotId,
    slotIndex: Number(input.slotIndex || 1),
    slotType: input.skill.slotId,
    facts: input.facts,
    registry: input.registry?.facts || [],
    skill: input.skill,
    constraints: input.constraints,
    creativeIr: input.creativeIr,
    assetManifest: input.assetManifest,
    versions
  };
  return {
    slotId: input.skill.slotId,
    slotInstanceId: input.slotInstanceId || input.skill.slotId,
    slotIndex: Number(input.slotIndex || 1),
    slotType: input.skill.slotId,
    objective: input.creativeIr?.objective || input.skill.slotId,
    userDirection: String(input.constraints?.userDirection || ""),
    renderedPromptText: input.renderedPromptText,
    englishAdCopy: input.englishAdCopy,
    englishAdCopyChineseMeaning: input.englishAdCopyChineseMeaning,
    ...(input.visualConstraintRuleSources?.length ? { visualConstraintRuleSources: input.visualConstraintRuleSources } : {}),
    negativeInstructions: input.negativeInstructions,
    assetManifest: input.assetManifest,
    creativePlan: input.creativeIr || null,
    versions,
    inputFingerprint: fingerprintPromptInput(fingerprintSource)
  };
}

module.exports = {
  IDENTITY_CREATIVE_VERSION_BUNDLE,
  PROMPT_COMPILER_VERSION,
  PROMPT_VERSION_BUNDLE,
  appendEnglishAdCopyInstruction,
  buildAssetManifest,
  createExecutionPackage,
  fingerprintPromptInput,
  generationVersionBundle,
  stableValue
};
