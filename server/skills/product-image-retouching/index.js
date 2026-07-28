"use strict";

const {
  PRODUCT_RETOUCH_TASK_TYPES,
  normalizeProductRetouchRequest
} = require("../../services/productRetouchPolicy");
const { compileProductRetouchPrompt } = require("../../services/productRetouchPromptCompiler");
const { createHttpError } = require("../../utils/errors");

const PRODUCT_RETOUCH_SKILL_VERSION = "product-image-retouching-v1";
const PRODUCT_RETOUCH_SKILL_META = Object.freeze({
  id: "product-image-retouching",
  name: "产品图精修提示词助手",
  description: "基于共享产品精修规则编译可审核的商品修图提示词。",
  taskTypes: PRODUCT_RETOUCH_TASK_TYPES,
  outputModes: Object.freeze(["prompt_only", "prompt_and_generate"])
});

function validationError(message, details) {
  return createHttpError(400, "VALIDATION_ERROR", message, details);
}

function resolveOutputMode(input) {
  const requestedOutputMode = input?.outputMode ?? input?.retouch?.outputMode;
  const outputMode = requestedOutputMode === undefined || requestedOutputMode === null
    ? "prompt_only"
    : String(requestedOutputMode).trim();
  if (!PRODUCT_RETOUCH_SKILL_META.outputModes.includes(outputMode)) {
    throw validationError("Unknown product retouch skill output mode", { outputMode });
  }
  return outputMode;
}

function runProductRetouchSkill(input = {}) {
  const safeInput = input && typeof input === "object" ? input : {};
  const outputMode = resolveOutputMode(safeInput);
  const constraints = normalizeProductRetouchRequest(safeInput.retouch || safeInput);
  const compiled = compileProductRetouchPrompt({
    productFacts: safeInput.productFacts || {},
    constraints
  });

  return {
    ...compiled,
    assistSkill: PRODUCT_RETOUCH_SKILL_META.id,
    skillVersion: PRODUCT_RETOUCH_SKILL_VERSION,
    outputMode
  };
}

module.exports = {
  PRODUCT_RETOUCH_SKILL_VERSION,
  PRODUCT_RETOUCH_SKILL_META,
  runProductRetouchSkill
};
