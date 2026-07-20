const { sanitizePromptInput } = require("./promptInputSafety");

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function list(value) {
  return [...new Set((Array.isArray(value) ? value : []).map(text).filter(Boolean))];
}

function normalizePromptBrief(input = {}) {
  const safe = sanitizePromptInput(input, { maxStringLength: 2000, maxTotalLength: 20000 });
  return {
    platform: text(safe.platform) || "TEMU",
    category: text(safe.category) || "general",
    appearanceText: text(safe.appearanceText),
    claimCandidates: list(safe.claims),
    styleText: text(safe.visualStyle),
    preserve: list(safe.preserve),
    forbid: list(safe.forbid)
  };
}

module.exports = { normalizePromptBrief };
