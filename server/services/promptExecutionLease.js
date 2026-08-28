const DEFAULT_EXECUTION_LEASE_MS = 10 * 60 * 1000;
const DEFAULT_AGENT_TIMEOUT_MS = 2 * 60 * 1000;
const MAX_EXECUTION_LEASE_MS = 60 * 60 * 1000;
const IDENTITY_PLANNING_LEASE_MS = 15 * 60 * 1000;

function getPromptExecutionLeaseMs(env = process.env) {
  const configured = Number(env.PROMPT_EXECUTION_LEASE_MS ?? DEFAULT_EXECUTION_LEASE_MS);
  const operationTimeout = Number(env.PROMPT_AGENT_TIMEOUT_MS ?? DEFAULT_AGENT_TIMEOUT_MS);
  const safeMinimum = Math.min(
    MAX_EXECUTION_LEASE_MS,
    (Number.isFinite(operationTimeout) && operationTimeout > 0 ? operationTimeout : DEFAULT_AGENT_TIMEOUT_MS) + 60 * 1000
  );
  return Number.isFinite(configured) && configured > 0
    ? Math.min(MAX_EXECUTION_LEASE_MS, Math.max(configured, safeMinimum))
    : Math.max(DEFAULT_EXECUTION_LEASE_MS, safeMinimum);
}

function getIdentityPlanningLeaseMs(env = process.env) {
  const configuredTimeoutMs = Number(env.PROMPT_AGENT_TIMEOUT_MS ?? DEFAULT_AGENT_TIMEOUT_MS);
  const plannerTimeoutMs = Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs > 0
    ? Math.ceil(configuredTimeoutMs)
    : DEFAULT_AGENT_TIMEOUT_MS;
  return Math.max(IDENTITY_PLANNING_LEASE_MS, plannerTimeoutMs);
}

module.exports = { IDENTITY_PLANNING_LEASE_MS, getIdentityPlanningLeaseMs, getPromptExecutionLeaseMs };
