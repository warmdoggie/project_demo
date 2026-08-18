const crypto = require("crypto");
const defaultRepository = require("../repositories/storageRepository");

function positiveInteger(value, fallback) {
  const normalized = Number(value);
  return Number.isInteger(normalized) && normalized > 0 ? normalized : fallback;
}

function createGenerationSlotLease(options = {}) {
  const repository = options.repository || defaultRepository;
  const workerId = String(options.workerId || `generation-worker-${process.pid}-${crypto.randomUUID()}`);
  const leaseMs = positiveInteger(options.leaseMs || process.env.GENERATION_SLOT_LEASE_MS, 120000);
  const renewMs = positiveInteger(options.renewMs || process.env.GENERATION_SLOT_LEASE_RENEW_MS, 30000);
  const schedule = options.schedule || (() => undefined);
  const logger = options.logger || console;
  const resolvePipelineContext = options.resolvePipelineContext;
  const assertExecutionEnabled = options.assertExecutionEnabled;

  async function run({ jobId, slotId, pipelineContext: suppliedPipelineContext }, operation) {
    const pipelineContext = typeof resolvePipelineContext === "function"
      ? await resolvePipelineContext({ jobId, slotId })
      : suppliedPipelineContext;
    if (typeof assertExecutionEnabled === "function") assertExecutionEnabled(pipelineContext);
    const claimId = crypto.randomUUID();
    const now = new Date();
    const claimed = await repository.claimGenerationSlot(jobId, slotId, {
      claimId,
      workerId,
      now: now.toISOString(),
      leaseExpiresAt: new Date(now.getTime() + leaseMs).toISOString()
    }, {
      beforePersistClaim: assertExecutionEnabled,
      pipelineContext
    });
    if (!claimed.claimed) {
      if (claimed.leaseExpiresAt) schedule(jobId, slotId, claimed.leaseExpiresAt);
      return { executed: false };
    }

    const renew = () => repository.renewGenerationSlotClaim(jobId, slotId, {
      claimId,
      leaseExpiresAt: new Date(Date.now() + leaseMs).toISOString()
    }).then((renewed) => {
      if (!renewed) logger.error("Generation slot lease renewal lost ownership", { jobId, slotId });
    }).catch((error) => logger.error("Generation slot lease renewal failed", { jobId, slotId, error }));
    const renewalTimer = setInterval(renew, Math.min(renewMs, Math.max(1, leaseMs - 1)));
    renewalTimer.unref?.();

    try {
      return { executed: true, value: await operation() };
    } finally {
      clearInterval(renewalTimer);
      await repository.releaseGenerationSlotClaim(jobId, slotId, { claimId }).catch((error) => {
        logger.error("Generation slot lease release failed", { jobId, slotId, error });
      });
    }
  }

  return { run };
}

module.exports = { createGenerationSlotLease };
