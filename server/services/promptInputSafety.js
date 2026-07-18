const { createHttpError } = require("../utils/errors");

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

function inputTooLarge(message, details) {
  return createHttpError(400, "INPUT_TOO_LARGE", message, details);
}

function sanitizePromptInput(value, options = {}) {
  const maxStringLength = Number(options.maxStringLength || 2000);
  const maxTotalLength = Number(options.maxTotalLength || 20000);
  const maxDepth = Number(options.maxDepth || 8);
  let totalLength = 0;

  function visit(current, path, depth) {
    if (depth > maxDepth) throw inputTooLarge("Prompt input nesting is too deep", { path, maxDepth });
    if (typeof current === "string") {
      const sanitized = current.replace(CONTROL_CHARACTERS, "").trim();
      if (sanitized.length > maxStringLength) {
        throw inputTooLarge("Prompt input field is too long", { path, maxStringLength });
      }
      totalLength += sanitized.length;
      if (totalLength > maxTotalLength) {
        throw inputTooLarge("Prompt input is too large", { maxTotalLength });
      }
      return sanitized;
    }
    if (Array.isArray(current)) return current.map((item, index) => visit(item, `${path}[${index}]`, depth + 1));
    if (current && typeof current === "object") {
      return Object.fromEntries(Object.entries(current).map(([key, child]) => (
        [key, visit(child, path ? `${path}.${key}` : key, depth + 1)]
      )));
    }
    return current;
  }

  return visit(value, "", 0);
}

module.exports = {
  sanitizePromptInput
};
