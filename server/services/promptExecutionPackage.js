const crypto = require("crypto");
const { PRODUCT_RETOUCH_POLICY_VERSION } = require("./productRetouchPolicy");

const PROMPT_COMPILER_VERSION = "prompt-compiler-v3";
const PROMPT_VERSION_BUNDLE = Object.freeze({
  plannerTemplateVersion: "temu-planner-v2",
  constraintSchemaVersion: "constraint-pack-v2",
  creativeSchemaVersion: "creative-ir-v2",
  skillCatalogVersion: "temu-skill-catalog-v1",
  compilerVersion: PROMPT_COMPILER_VERSION,
  productRetouchPolicyVersion: PRODUCT_RETOUCH_POLICY_VERSION,
  policyPackVersion: "temu-us-policy-2026-07",
  providerAdapterVersion: "apimart-gemini-v1"
});

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function fingerprintPromptInput(value) {
  return crypto.createHash("sha256").update(JSON.stringify(stableValue(value))).digest("hex");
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
  const normalizedPrompt = normalizeCopyOccurrences(prompt, copy);
  return [normalizedPrompt, englishCopyInstruction(copy, normalizedPrompt.includes(copy))].filter(Boolean).join("\n\n");
}

function normalizeCopyOccurrences(prompt, copy) {
  const parts = prompt.split(copy);
  if (parts.length < 3) return prompt;
  return `${parts.shift()}${copy}${parts.join("")}`;
}

function englishCopyInstruction(englishAdCopy, copyIsInPrompt = false) {
  return [
    "【画面文字硬约束】",
    copyIsInPrompt
      ? "正文中唯一出现的英文原文即为新增广告文案，必须逐字使用，不得翻译、改写、增删或替换。"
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
    negativeInstructions: input.negativeInstructions,
    assetManifest: input.assetManifest,
    creativePlan: input.creativeIr || null,
    versions,
    inputFingerprint: fingerprintPromptInput(fingerprintSource)
  };
}

module.exports = {
  PROMPT_COMPILER_VERSION,
  PROMPT_VERSION_BUNDLE,
  appendEnglishAdCopyInstruction,
  buildAssetManifest,
  createExecutionPackage,
  fingerprintPromptInput,
  stableValue
};
