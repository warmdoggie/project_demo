const observationAdapter = require("../agents/visualResearchObservationAdapter");
const synthesisTransport = require("../agents/visualResearchSynthesisTransport");
const { assertPromptRoleReady } = require("../config/promptModelRoles");
const { readDatabase } = require("../repositories/storageRepository");
const { assetToDataUrl } = require("./imageContentService");
const { createVisualResearchService, visualResearchObservationDigest } = require("./visualResearchService");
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

function contractValidApproval(run, phase) {
  if (!["smoke", "remaining"].includes(phase)) return null;
  const approval = run?.approvals?.[phase];
  if (!approval
    || text(approval.provider) !== text(run.model?.provider)
    || text(approval.requestedModel) !== text(run.model?.requestedModel)) {
    return null;
  }
  return approval;
}

function terminalForSynthesis(run) {
  return Boolean(
    contractValidApproval(run, "remaining")
    && !run.synthesis
    && run.samples.some((sample) => sample.status === "ready" && sample.observation)
    && run.samples.every((sample) => ["ready", "failed", "excluded"].includes(sample.status))
  );
}

function approvedWork(run, sample, index, nowIso) {
  const approved = contractValidApproval(run, index === 0 ? "smoke" : "remaining");
  return Boolean(approved && (
    sample.status === "pending"
    || (sample.status === "running" && text(sample.claim?.leaseExpiresAt) <= nowIso)
  ));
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
    || typeof service?.saveSynthesis !== "function") {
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
    const index = run.samples.findIndex((sample) => sample.sampleId === claim.sampleId);
    const sample = run.samples[index];
    const phase = index === 0 ? "smoke" : "remaining";
    const approval = contractValidApproval(run, phase);
    if (!sample || sample.status !== "running" || sample.claim?.claimId !== claim.claimId
      || claim.phase !== phase || !approval
      || text(claim.approval?.provider) !== text(approval.provider)
      || text(claim.approval?.requestedModel) !== text(approval.requestedModel)
      || text(claim.approval?.approvedAt) !== text(approval.approvedAt)) {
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

  async function synthesizeStableRun(run) {
    if (!synthesizer || !terminalForSynthesis(run)) return false;
    const digest = visualResearchObservationDigest(run);
    const synthesis = await synthesizer.synthesizeVisualResearch(await synthesisInput(run));
    const current = await service.getRunInternal(run.id);
    if (current.synthesis) return true;
    if (visualResearchObservationDigest(current) !== digest) return false;
    if (!terminalForSynthesis(current)) return true;
    try {
      await service.saveSynthesis({ runId: run.id, synthesis, expectedObservationDigest: digest });
    } catch (error) {
      if (error?.code === "VISUAL_RESEARCH_SYNTHESIS_STALE") return false;
      throw error;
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
      if (await synthesizeStableRun(await service.getRunInternal(runId))) {
        return service.getRunInternal(runId);
      }
      const current = await service.getRunInternal(runId);
      const nowValue = clock();
      const nowDate = nowValue instanceof Date ? nowValue : new Date(nowValue);
      if (Number.isNaN(nowDate.getTime())) throw new Error("clock must return a valid date");
      if (current.samples.some((sample, index) => approvedWork(current, sample, index, nowDate.toISOString()))) continue;
      if (!terminalForSynthesis(current)) return current;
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
        || (synthesizer && terminalForSynthesis(run))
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
  wake: configuredRunner.wake
};
