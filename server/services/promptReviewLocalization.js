const { createHttpError } = require("../utils/errors");

const HAN = /[\u3400-\u9fff]/u;
const LATIN_WORD = /[A-Za-z]{2,}/u;

function isGeneratedChinese(value) {
  const normalized = String(value || "");
  return HAN.test(normalized) && !LATIN_WORD.test(normalized);
}

function assertGeneratedChinese(value, field) {
  const normalized = String(value || "").trim();
  if (isGeneratedChinese(normalized)) return normalized;
  throw createHttpError(400, "VALIDATION_ERROR", `${field} must use Simplified Chinese`, {
    field,
    repairable: true,
    issues: [{ field, issueType: "language", expected: "Simplified Chinese", actual: normalized.slice(0, 120) }]
  });
}

module.exports = { assertGeneratedChinese, isGeneratedChinese };
