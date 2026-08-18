function isFidelityVerificationEnabled(contextOrEnv = {}, env = process.env) {
  const legacyCall = contextOrEnv && Object.prototype.hasOwnProperty.call(contextOrEnv, "FIDELITY_VERIFICATION_ENABLED")
    && !Object.prototype.hasOwnProperty.call(contextOrEnv, "pipelineVersion");
  const context = legacyCall ? {} : contextOrEnv;
  const effectiveEnv = legacyCall ? contextOrEnv : env;
  if (context?.pipelineVersion === "identity_creative_v1") return true;
  return String(effectiveEnv.FIDELITY_VERIFICATION_ENABLED || "").trim().toLowerCase() === "true";
}

module.exports = { isFidelityVerificationEnabled };
