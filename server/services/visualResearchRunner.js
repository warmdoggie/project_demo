const crypto = require("node:crypto");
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

function observationDigest(run) {
  const evidence = run.samples.map((sample) => ({
    sampleId: sample.sampleId,
    status: sample.status,
    observation: sample.observation || null,
    failure: sample.failure || null,
    exclusion: sample.exclusion || null
  }));
  return crypto.createHash("sha256").update(JSON.stringify(evidence)).digest("hex");
}

function terminalForSynthesis(run) {
  return Boolean(
    run?.approvals?.remaining
    && !run.synthesis
    && run.samples.some((sample) => sample.status === "ready" && sample.observation)
    && run.samples.every((sample) => ["ready", "failed", "excluded"].includes(sample.status))
  );
}

function approvedWork(run, sample, index, nowIso) {
  const approved = index === 0 ? run.approvals?.smoke : run.approvals?.remaining;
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
  clock = () => new Date()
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
    || typeof providerConfigForRun !== "function" || typeof clock !== "function") {
    throw new TypeError("runner dependencies must be functions");
  }

  const inFlight = new Map();

  async function inputForClaim(run, claim) {
    const db = await read();
    const storedAsset = (db.referenceAssets || []).find((asset) => asset.id === claim.referenceAssetId);
    if (!storedAsset) {
      const error = new Error("Reference asset is unavailable");
      error.category = "not_found";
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

  async function analyzeClaim(run, claim) {
    try {
      const observation = await analyzer.analyzeVisualResearchImage(await inputForClaim(run, claim));
      await service.completeObservation({
        runId: run.id,
        sampleId: claim.sampleId,
        claimId: claim.claimId,
        observation
      });
    } catch (error) {
      try {
        await service.failObservation({
          runId: run.id,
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
    const digest = observationDigest(run);
    const synthesis = await synthesizer.synthesizeVisualResearch(await synthesisInput(run));
    const current = await service.getRunInternal(run.id);
    if (current.synthesis) return true;
    if (observationDigest(current) !== digest) return false;
    if (!terminalForSynthesis(current)) return true;
    await service.saveSynthesis({ runId: run.id, synthesis });
    return true;
  }

  async function runLoop(runId) {
    while (true) {
      const run = await service.getRunInternal(runId);
      const claim = await service.claimNextObservation(runId);
      if (claim) {
        await analyzeClaim(run, claim);
        continue;
      }
      if (!synthesizer) return service.getRunInternal(runId);
      if (await synthesizeStableRun(await service.getRunInternal(runId))) {
        return service.getRunInternal(runId);
      }
      const current = await service.getRunInternal(runId);
      if (current.samples.some((sample) => ["pending", "running"].includes(sample.status))) continue;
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
    await Promise.all(runIds.map(wake));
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
