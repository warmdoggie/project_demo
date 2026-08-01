function isFidelityVerificationEnabled(env = process.env) {
  return String(env.FIDELITY_VERIFICATION_ENABLED || "").trim().toLowerCase() === "true";
}

module.exports = { isFidelityVerificationEnabled };
