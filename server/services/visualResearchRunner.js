const observationAdapter = require("../agents/visualResearchObservationAdapter");
const synthesisTransport = require("../agents/visualResearchSynthesisTransport");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { readDatabase } = require("../repositories/storageRepository");
const { assetToDataUrl } = require("./imageContentService");
const { createVisualResearchService } = require("./visualResearchService");
const { createVisualResearchSynthesizer } = require("../visualResearch/synthesizer");

const SAFE_FAILURE_CATEGORIES = new Set([
  "authentication", "configuration", "invalid_request", "invalid_response", "network",
  "not_found", "provider", "rate_limit", "timeout", "unavailable", "unknown"
]);
const RETRYABLE_CATEGORIES = new Set(["invalid_response", "network", "rate_limit", "timeout", "unavailable"]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function failureFor(error) {
  const byCode = {
    IMAGE_ASSET_UNAVAILABLE: "not_found",
    IMAGE_STORAGE_UNAVAILABLE: "unavailable",
    PROMPT_AGENT_CONFIGURATION_ERROR: "configuration",
    VISUAL_RESEARCH_OBSERVATION_INVALID: "invalid_response"
  };
  const proposed = text(error?.category || error?.failureCategory || byCode[error?.code]).toLowerCase();
  const category = SAFE_FAILURE_CATEGORIES.has(proposed) ? proposed : "unknown";
  return {
    category,
    retryable: error?.retryable === true || RETRYABLE_CATEGORIES.has(category)
  };
}

function configuredProviderForRun(run) {
  const config = assertPromptRoleReady("visual_analyzer");
  if (config.provider !== text(run?.model?.provider).toLowerCase()
    || config.model !== text(run?.model?.requestedModel)) {
    const error = new Error("Configured visual analyzer does not match the approved research run");
    error.category = "configuration";
    throw error;
  }
  return config;
}

function createConfiguredSynthesizer() {
  return {
    async synthesizeVisualResearch(input) {
      const providerConfig = configuredProviderForRun(input.run);
      const configured = createVisualResearchSynthesizer({
        requestStructuredText: (request) => synthesisTransport.requestStructuredText({ ...request, providerConfig })
      });
      return configured.synthesizeVisualResearch(input);
    }
  };
}

function quoteAllows(run, quote, operation) {
  return Boolean(quote?.confirmedAt
    && quote.providerContractDigest === run.model?.contractDigest
    && Number(quote.consumed?.[operation] || 0) < Number(quote.operations?.[operation] || 0));
}

function terminalForSynthesis(run) {
  return Boolean(!run.synthesis
    && run.samples.some((sample) => sample.status === "ready" && sample.observation)
    && run.samples.every((sample) => ["ready", "failed", "excluded"].includes(sample.status)));
}

function approvedWork(run, sample, index, nowIso) {
  if (!(sample.status === "pending" || (sample.status === "running" && text(sample.claim?.leaseExpiresAt) <= nowIso))) return false;
  const phase = sample.quotePhase || (index === 0 ? "smoke" : "completion");
  const sampleId = phase === "observation_retry" ? sample.sampleId : null;
  return (run.quotes || []).some((quote) => quote.phase === phase
    && (quote.sampleId || null) === sampleId && quoteAllows(run, quote, "observation"));
}

function claimableSynthesis(run, nowIso) {
  if (!terminalForSynthesis(run)) return false;
  const allowance = (run.quotes || []).some((quote) => quoteAllows(run, quote, "synthesis"));
  if (!allowance) return false;
  if (!run.synthesisWork) return true;
  if (["pending", "waiting_approval"].includes(run.synthesisWork.status)) return true;
  return run.synthesisWork.status === "running" && text(run.synthesisWork.claim?.leaseExpiresAt) <= nowIso;
}

function scheduleVisualResearchRecovery({ recover, onError }) {
  if (typeof recover !== "function" || typeof onError !== "function") {
    throw new TypeError("recover and onError must be functions");
  }
  Promise.resolve().then(recover).catch((error) => {
    try {
      onError({
        code: text(error?.code) || "VISUAL_RESEARCH_RECOVERY_FAILED",
        category: text(error?.category) || "unknown"
      });
    } catch {
      // Background diagnostics must not create a second unhandled failure.
    }
  });
}

function createVisualResearchRunner({
  service = createVisualResearchService(),
  observationAdapter: analyzer = observationAdapter,
  synthesizer = createConfiguredSynthesizer(),
  readDatabase: read = readDatabase,
  assetToDataUrl: resolveAssetContent = assetToDataUrl,
  providerConfigForRun = configuredProviderForRun,
  clock = () => new Date(),
  onRecoveryError = ({ runId, category, retryable }) => console.error("Visual research recovery failed", { runId, category, retryable })
} = {}) {
  if (typeof service?.claimNextObservation !== "function"
    || typeof service?.completeObservation !== "function"
    || typeof service?.failObservation !== "function"
    || typeof service?.getRunInternal !== "function"
    || typeof service?.claimSynthesis !== "function"
    || typeof service?.completeSynthesis !== "function"
    || typeof service?.failSynthesis !== "function") {
    throw new TypeError("service must implement the visual research claim lifecycle");
  }
  if (typeof analyzer?.analyzeVisualResearchImage !== "function") {
    throw new TypeError("observationAdapter must implement analyzeVisualResearchImage");
  }
  if (synthesizer !== null && typeof synthesizer?.synthesizeVisualResearch !== "function") {
    throw new TypeError("synthesizer must implement synthesizeVisualResearch");
  }
  if (typeof read !== "function" || typeof resolveAssetContent !== "function"
    || typeof providerConfigForRun !== "function" || typeof clock !== "function" || typeof onRecoveryError !== "function") {
    throw new TypeError("runner dependencies must be functions");
  }

  const inFlight = new Map();

  async function executionRunForClaim(claim) {
    const run = await service.getRunInternal(claim.runId);
    const sample = run.samples.find((item) => item.sampleId === claim.sampleId);
    const quote = (run.quotes || []).find((item) => item.digest === claim.approval?.quoteDigest);
    if (!sample || sample.status !== "running" || sample.claim?.claimId !== claim.claimId
      || !quote?.confirmedAt || quote.phase !== claim.phase
      || quote.providerContractDigest !== run.model?.contractDigest
      || text(claim.approval?.provider) !== text(run.model?.provider)
      || text(claim.approval?.requestedModel) !== text(run.model?.requestedModel)
      || claim.approval?.providerContractDigest !== run.model?.contractDigest) {
      const error = new Error("Visual research claim approval is no longer valid");
      error.category = "configuration";
      throw error;
    }
    return run;
  }

  async function inputForClaim(claim) {
    const run = await executionRunForClaim(claim);
    const db = await read();
    const storedAsset = (db.referenceAssets || []).find((asset) => asset.id === claim.referenceAssetId);
    if (!storedAsset) {
      const error = new Error("Reference asset is unavailable");
      error.category = "not_found";
      throw error;
    }
    if (text(storedAsset.ownerUserId) !== text(run.ownerUserId)) {
      const error = new Error("Reference asset owner does not match the visual research run");
      error.category = "invalid_request";
      throw error;
    }
    const url = await resolveAssetContent(storedAsset);
    return {
      sample: { id: claim.sampleId, sampleId: claim.sampleId },
      asset: { id: storedAsset.id, runId: run.id, mimeType: storedAsset.mimeType, url },
      context: claim.context,
      providerConfig: providerConfigForRun(run)
    };
  }

  async function analyzeClaim(claim) {
    try {
      const observation = await analyzer.analyzeVisualResearchImage(await inputForClaim(claim));
      await service.completeObservation({
        runId: claim.runId,
        sampleId: claim.sampleId,
        claimId: claim.claimId,
        observation
      });
    } catch (error) {
      try {
        await service.failObservation({
          runId: claim.runId,
          sampleId: claim.sampleId,
          claimId: claim.claimId,
          failure: failureFor(error)
        });
      } catch (claimError) {
        if (claimError?.code !== "VISUAL_RESEARCH_CLAIM_STALE") throw claimError;
      }
    }
  }

  async function synthesisInput(run) {
    const db = await read();
    const sourceById = new Map((db.visualAnnotationSamples || []).map((sample) => [sample.id, sample]));
    const ready = run.samples.filter((sample) => sample.status === "ready" && sample.observation);
    return {
      run,
      samples: ready.map((sample) => ({ ...sourceById.get(sample.sampleId), sampleId: sample.sampleId })),
      observations: ready.map((sample) => sample.observation)
    };
  }

  async function synthesizeClaimedRun(run) {
    if (!synthesizer || !terminalForSynthesis(run)) return false;
    const claim = await service.claimSynthesis(run.id);
    if (!claim) return false;
    try {
      const synthesis = await synthesizer.synthesizeVisualResearch(await synthesisInput(claim.run));
      await service.completeSynthesis({
        runId: run.id,
        claimId: claim.claimId,
        expectedObservationDigest: claim.observationDigest,
        synthesis
      });
    } catch (error) {
      try {
        await service.failSynthesis({
          runId: run.id,
          claimId: claim.claimId,
          expectedObservationDigest: claim.observationDigest,
          failure: failureFor(error)
        });
      } catch (claimError) {
        if (claimError?.code !== "VISUAL_RESEARCH_SYNTHESIS_CLAIM_STALE") throw claimError;
      }
    }
    return true;
  }

  async function runLoop(runId) {
    while (true) {
      const claim = await service.claimNextObservation(runId);
      if (claim) {
        await analyzeClaim(claim);
        continue;
      }
      if (!synthesizer) return service.getRunInternal(runId);
      if (await synthesizeClaimedRun(await service.getRunInternal(runId))) {
        return service.getRunInternal(runId);
      }
      const current = await service.getRunInternal(runId);
      const nowValue = clock();
      const nowDate = nowValue instanceof Date ? nowValue : new Date(nowValue);
      if (Number.isNaN(nowDate.getTime())) throw new Error("clock must return a valid date");
      if (current.samples.some((sample, index) => approvedWork(current, sample, index, nowDate.toISOString()))) continue;
      if (!claimableSynthesis(current, nowDate.toISOString())) return current;
    }
  }

  function wake(runId) {
    const normalized = text(runId);
    if (!normalized) return Promise.reject(new TypeError("runId is required"));
    if (inFlight.has(normalized)) return inFlight.get(normalized);
    const work = runLoop(normalized).finally(() => {
      if (inFlight.get(normalized) === work) inFlight.delete(normalized);
    });
    inFlight.set(normalized, work);
    return work;
  }

  async function recoverInterruptedRuns() {
    const db = await read();
    const nowValue = clock();
    const nowDate = nowValue instanceof Date ? nowValue : new Date(nowValue);
    if (Number.isNaN(nowDate.getTime())) throw new Error("clock must return a valid date");
    const nowIso = nowDate.toISOString();
    const runIds = (db.visualResearchRuns || []).filter((run) => (
      run.status !== "published"
      && (
        run.samples.some((sample, index) => approvedWork(run, sample, index, nowIso))
        || (synthesizer && claimableSynthesis(run, nowIso))
      )
    )).map((run) => run.id);
    const settled = await Promise.allSettled(runIds.map(wake));
    settled.forEach((result, index) => {
      if (result.status !== "rejected") return;
      const failure = failureFor(result.reason);
      try {
        onRecoveryError({ runId: runIds[index], ...failure });
      } catch {
        // Recovery diagnostics must not prevent application readiness.
      }
    });
    return runIds;
  }

  return { wake, recoverInterruptedRuns };
}

const configuredRunner = createVisualResearchRunner();

module.exports = {
  createVisualResearchRunner,
  recoverInterruptedRuns: configuredRunner.recoverInterruptedRuns,
  scheduleVisualResearchRecovery,
  wake: configuredRunner.wake
};
