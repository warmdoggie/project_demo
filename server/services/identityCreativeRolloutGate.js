const REAL_OUTCOME_EVIDENCE = "controlled_paid_human_review";

function finite(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function assessRolloutGate(metrics = {}) {
  if (metrics.evidenceKind !== REAL_OUTCOME_EVIDENCE) {
    return { passed: false, reason: "REAL_OUTCOME_EVIDENCE_REQUIRED" };
  }
  const checks = {
    anchorPass: finite(metrics.anchorPass) && metrics.anchorPass >= 0.95,
    repetition: finite(metrics.repetition) && metrics.repetition <= 0.15,
    fallbackCopy: finite(metrics.fallbackCopy) && metrics.fallbackCopy === 0,
    adoptionLift: finite(metrics.adoptionLift) && metrics.adoptionLift > 0,
    retryDelta: finite(metrics.retryDelta) && metrics.retryDelta < 0
  };
  return {
    passed: Object.values(checks).every(Boolean),
    reason: Object.values(checks).every(Boolean) ? null : "ROLLOUT_THRESHOLDS_NOT_MET",
    checks
  };
}

function meetsGate(metrics) {
  return assessRolloutGate(metrics).passed;
}

function canCreateNewPlan({ defaultVersion, enabled } = {}) {
  return defaultVersion !== "identity_creative_v1" || enabled === true;
}

function simulateRollback(env = {}) {
  return Object.freeze({
    proposedEnv: Object.freeze({
      ...env,
      PROMPT_PIPELINE_DEFAULT: "legacy_v5",
      PROMPT_PIPELINE_IDENTITY_CREATIVE_ENABLED: "false"
    }),
    sideEffects: Object.freeze({
      deployments: 0,
      deletedRecords: 0,
      cancelledJobs: 0,
      resubmittedJobs: 0
    })
  });
}

module.exports = {
  REAL_OUTCOME_EVIDENCE,
  assessRolloutGate,
  canCreateNewPlan,
  meetsGate,
  simulateRollback
};
