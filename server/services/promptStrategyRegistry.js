const { createHttpError } = require("../utils/errors");

const STRATEGIES = Object.freeze({
  "temu.hero.cosmetics.safe_commercial.apimart-gemini.v1": Object.freeze({
    platform: "TEMU",
    slotId: "hero",
    category: "cosmetics",
    intent: "safe_commercial",
    generationProvider: "apimart-gemini",
    visualDensity: "low",
    allowedPatchPaths: ["/composition", "/camera", "/lighting", "/background", "/artDirection", "/productPresentation"]
  })
});

function getPromptStrategy(strategyId) {
  const strategy = STRATEGIES[strategyId];
  if (!strategy) throw createHttpError(400, "VALIDATION_ERROR", "Unknown prompt strategy", { strategyId });
  return { strategyId, ...strategy };
}

function defaultPromptStrategy({ platform, slotId, generationProvider }) {
  return Object.freeze({
    strategyId: `${String(platform).toLowerCase()}.${slotId}.general.default.${generationProvider}.v1`,
    platform,
    slotId,
    category: "general",
    intent: "default",
    generationProvider,
    visualDensity: "slot_defined",
    allowedPatchPaths: ["/composition", "/camera", "/lighting", "/background", "/artDirection", "/productPresentation"]
  });
}

function resolvePromptStrategy(input) {
  const match = Object.entries(STRATEGIES).find(([, strategy]) => (
    strategy.platform === input.platform
      && strategy.slotId === input.slotId
      && strategy.category === input.category
      && strategy.generationProvider === input.generationProvider
  ));
  return match ? { strategyId: match[0], ...match[1] } : defaultPromptStrategy(input);
}

module.exports = { STRATEGIES, defaultPromptStrategy, getPromptStrategy, resolvePromptStrategy };
