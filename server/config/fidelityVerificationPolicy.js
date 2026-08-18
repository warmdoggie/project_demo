function isFidelityVerificationEnabled(contextOrEnv, env) {
  if (arguments.length === 0) {
    return String(process.env.FIDELITY_VERIFICATION_ENABLED || "").trim().toLowerCase() === "true";
  }
  if (arguments.length === 1) {
    const single = contextOrEnv || {};
    if (Object.prototype.hasOwnProperty.call(single, "pipelineVersion")) {
      if (single.pipelineVersion === "identity_creative_v1") return true;
      return String(process.env.FIDELITY_VERIFICATION_ENABLED || "").trim().toLowerCase() === "true";
    }
    return String(single.FIDELITY_VERIFICATION_ENABLED || "").trim().toLowerCase() === "true";
  }
  if (contextOrEnv?.pipelineVersion === "identity_creative_v1") return true;
  return String(env?.FIDELITY_VERIFICATION_ENABLED || "").trim().toLowerCase() === "true";
}

module.exports = { isFidelityVerificationEnabled };
