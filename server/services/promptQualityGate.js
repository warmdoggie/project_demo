const { createHttpError } = require("../utils/errors");
const { validateFinalGenerationRequest } = require("./finalGenerationRequestQualityGate");

function signature(item) {
  const plan = item.creativePlan;
  if (!plan) return null;
  return [plan.composition?.layoutType, plan.camera?.viewAngle, plan.background?.type].join("|");
}

function validateCompiledSuite(items) {
  if (!Array.isArray(items) || !items.length) throw createHttpError(400, "VALIDATION_ERROR", "Compiled suite cannot be empty");
  const creative = items.map(signature).filter(Boolean);
  if (creative.length > 1 && new Set(creative).size === 1) {
    throw createHttpError(400, "VALIDATION_ERROR", "Creative suite lacks meaningful variation", { axes: ["layoutType", "viewAngle", "backgroundType"] });
  }
  const fingerprints = items.map((item) => item.inputFingerprint);
  if (fingerprints.some((value) => !/^[a-f0-9]{64}$/.test(value || ""))) {
    throw createHttpError(400, "VALIDATION_ERROR", "Compiled suite contains an invalid input fingerprint");
  }
  return true;
}

module.exports = { validateCompiledSuite, validateFinalGenerationRequest };
