const { analyzeVisualAnnotation } = require("../agents/visualAnnotationModelAdapter");
const { readDatabase } = require("../repositories/storageRepository");
const { selectApplicableFields } = require("../visualOntology/annotationSchema");
const { createDevelopmentVisualPrefillService } = require("./developmentVisualPrefillService");

const FAILURE_CATEGORIES = new Set([
  "authentication", "capability", "invalid_response", "network", "proxy_unavailable",
  "rate_limit", "timeout", "upstream", "validation", "unknown"
]);
const RETRYABLE_FAILURE_CATEGORIES = new Set([
  "invalid_response", "network", "proxy_unavailable", "rate_limit", "timeout", "upstream"
]);

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function annotationContext(sample) {
  const manifest = sample.manifestSample || {};
  const flags = sample.contextFlags || {};
  return {
    category: manifest.normalizedCategory,
    slotId: manifest.slot,
    hasCopy: Boolean(flags.hasCopy),
    hasPerson: Boolean(flags.hasPerson),
    hasProps: Boolean(flags.hasProps),
    isSuite: Boolean(manifest.suiteId),
    isComparison: Boolean(flags.isComparison),
    isSkuSeries: Boolean(flags.isSkuSeries)
  };
}

function inputFailure(message) {
  const error = new Error(message);
  error.failureCategory = "validation";
  return error;
}

function failureCategory(error) {
  const direct = text(error?.failureCategory || error?.category);
  if (FAILURE_CATEGORIES.has(direct)) return direct;
  if (["IMAGE_ASSET_UNAVAILABLE", "IMAGE_ASSET_TOO_LARGE", "VALIDATION_ERROR"].includes(error?.code)) return "validation";
  if (error?.code === "IMAGE_STORAGE_UNAVAILABLE") return "upstream";
  if (error?.code === "PROMPT_AGENT_CONFIGURATION_ERROR") return "capability";
  return "unknown";
}

function sanitizedFailure(error) {
  const category = failureCategory(error);
  return { category, retryable: RETRYABLE_FAILURE_CATEGORIES.has(category) };
}

function createDevelopmentVisualPrefillRunner({
  service = createDevelopmentVisualPrefillService(),
  readDatabase: read = readDatabase,
  analyzeVisualAnnotation: analyze = analyzeVisualAnnotation,
  clock = () => new Date()
} = {}) {
  const running = new Map();

  async function loadInput(claim) {
    const db = await read();
    const projectId = text(claim?.projectId);
    const sampleId = text(claim?.sampleId);
    const sample = (db.visualAnnotationSamples || []).find((item) => item.projectId === projectId && item.id === sampleId);
    if (!sample) throw inputFailure("Development visual prefill sample is unavailable");
    const asset = (db.referenceAssets || []).find((item) => item.id === sample.referenceAssetId);
    if (!asset) throw inputFailure("Development visual prefill asset is unavailable");
    const context = annotationContext(sample);
    return { asset, sampleId, context, applicableFields: selectApplicableFields(context) };
  }

  async function runProject(projectId) {
    for (;;) {
      const claim = await service.claimNext({ projectId });
      if (!claim) return;
      try {
        const input = await loadInput(claim);
        const result = await analyze(input);
        await service.completeClaim({ ...claim, result });
      } catch (error) {
        await service.failClaim({ ...claim, failure: sanitizedFailure(error) });
      }
    }
  }

  function wake(projectId) {
    const normalized = text(projectId);
    if (!normalized) return Promise.resolve();
    if (running.has(normalized)) return running.get(normalized);
    const promise = runProject(normalized).finally(() => running.delete(normalized));
    running.set(normalized, promise);
    return promise;
  }

  async function recoverInterruptedBatches() {
    const db = await read();
    const now = new Date(clock()).getTime();
    const projectIds = [...new Set((db.developmentVisualPrefillBatches || []).filter((batch) => {
      if (!text(batch?.projectId) || !batch.smokeApprovedAt || batch.reportId) return false;
      const runnable = (batch.samples || []).filter((sample) => sample.state === "pending"
        || (sample.state === "running" && Number.isFinite(Date.parse(sample.leaseExpiresAt)) && Date.parse(sample.leaseExpiresAt) <= now));
      if (batch.remainingApprovedAt) return runnable.length > 0;
      return runnable.some((sample) => sample.sampleId === batch.smokeSampleId);
    }).map((batch) => batch.projectId))];
    await Promise.all(projectIds.map((projectId) => wake(projectId)));
    return projectIds;
  }

  return { recoverInterruptedBatches, wake };
}

const developmentVisualPrefillRunner = createDevelopmentVisualPrefillRunner();

module.exports = { createDevelopmentVisualPrefillRunner, developmentVisualPrefillRunner };
