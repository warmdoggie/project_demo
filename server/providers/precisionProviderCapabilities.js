const { createHttpError } = require("../utils/errors");
const { getApimartPrecisionContract } = require("./apimartPrecisionContract");

function getPrecisionCapabilities(providerName, input = {}) {
  const name = String(providerName || "mock").trim().toLowerCase();
  if (name === "mock") {
    return Object.freeze({ exactEdit: true, multipleReferences: true, roleAwareInputs: true, editRegion: true });
  }
  if (name === "apimart") {
    const contract = getApimartPrecisionContract(input);
    return Object.freeze({
      exactEdit: contract.enabled,
      multipleReferences: contract.multipleReferences,
      roleAwareInputs: contract.roleAwareInputs,
      editRegion: contract.editRegion
    });
  }
  return Object.freeze({ exactEdit: false, multipleReferences: false, roleAwareInputs: false, editRegion: false });
}

function assertPrecisionCapabilities(providerName, requirements = {}, input = {}) {
  const capabilities = getPrecisionCapabilities(providerName, input);
  const missingCapabilities = Object.entries(requirements)
    .filter(([, required]) => Boolean(required))
    .map(([name]) => name)
    .filter((name) => !capabilities[name]);
  if (missingCapabilities.length) {
    throw createHttpError(409, "PROVIDER_CAPABILITY_UNSUPPORTED", "Provider does not support this precision edit", {
      provider: providerName,
      missingCapabilities
    });
  }
  return capabilities;
}

module.exports = { assertPrecisionCapabilities, getPrecisionCapabilities };
