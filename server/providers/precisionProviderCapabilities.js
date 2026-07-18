const { createHttpError } = require("../utils/errors");

function enabled(value) {
  return String(value || "").trim().toLowerCase() === "true";
}

function getPrecisionCapabilities(providerName) {
  const name = String(providerName || "mock").trim().toLowerCase();
  if (name === "mock") {
    return Object.freeze({ exactEdit: true, multipleReferences: true, roleAwareInputs: true, editRegion: true });
  }
  if (name === "apimart") {
    const exactEdit = enabled(process.env.APIMART_EXACT_EDIT_ENABLED);
    return Object.freeze({
      exactEdit,
      multipleReferences: exactEdit,
      roleAwareInputs: exactEdit,
      editRegion: exactEdit
    });
  }
  return Object.freeze({ exactEdit: false, multipleReferences: false, roleAwareInputs: false, editRegion: false });
}

function assertPrecisionCapabilities(providerName, requirements = {}) {
  const capabilities = getPrecisionCapabilities(providerName);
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
