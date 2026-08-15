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
const SAFE_FAILURE_CODES = new Set(["INCOMPLETE_RESPONSE", "PROVIDER_CALL_BUDGET_EXHAUSTED"]);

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

function safeFailureDiagnostics(value) {
  const safe = {};
  if (SAFE_FAILURE_CODES.has(value?.code)) safe.code = value.code;
  if (value?.finishReason === null) safe.finishReason = null;
  else if (typeof value?.finishReason === "string") safe.finishReason = value.finishReason.slice(0, 64);
  if (value?.providerRequestId === null) safe.providerRequestId = null;
  else if (typeof value?.providerRequestId === "string") safe.providerRequestId = value.providerRequestId.slice(0, 256);
  if (Number.isInteger(value?.providerCallCount) && value.providerCallCount >= 0 && value.providerCallCount <= 2) {
    safe.providerCallCount = value.providerCallCount;
  }
  if (Array.isArray(value?.responseKeys)) {
    safe.responseKeys = value.responseKeys
      .filter((key) => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(key))
      .slice(0, 32);
  }
  return safe;
}

function sanitizedFailure(error) {
  const category = failureCategory(error);
  return { category, retryable: RETRYABLE_FAILURE_CATEGORIES.has(category), ...safeFailureDiagnostics(error) };
}

function createDevelopmentVisualPrefillRunner({
  service = createDevelopmentVisualPrefillService(),
  readDatabase: read = readDatabase,
  analyzeVisualAnnotation: analyze = analyzeVisualAnnotation,
  clock = () => new Date(),
  setTimeout: scheduleTimeout = setTimeout,
  clearTimeout: cancelTimeout = clearTimeout,
  env = process.env,
  onError = (summary) => console.error("[development-visual-prefill-runner]", summary)
} = {}) {
  const running = new Map();
  const recoveryTimers = new Map();

  function isDevelopment() {
    return env?.NODE_ENV === "development";
  }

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
      if (!isDevelopment()) return;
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

  async function drainProject(projectId, entry) {
    try {
      for (;;) {
        entry.dirty = false;
        await runProject(projectId);
        if (entry.dirty) continue;
        running.delete(projectId);
        return;
      }
    } catch (error) {
      const rerun = entry.dirty;
      running.delete(projectId);
      if (rerun) wake(projectId);
      throw error;
    }
  }

  function observeBackground(promise, projectId, phase) {
    void promise.catch((error) => {
      try {
        onError({ projectId, phase, failure: sanitizedFailure(error) });
      } catch {
        // Background error ownership must not depend on the reporter succeeding.
      }
    });
    return promise;
  }

  function wake(projectId) {
    const normalized = text(projectId);
    if (!normalized) return Promise.resolve();
    if (!isDevelopment()) {
      cancelRecovery(normalized);
      return Promise.resolve();
    }
    const active = running.get(normalized);
    if (active) {
      active.dirty = true;
      return active.promise;
    }
    const entry = { dirty: false, promise: null };
    entry.promise = Promise.resolve().then(() => drainProject(normalized, entry));
    running.set(normalized, entry);
    return observeBackground(entry.promise, normalized, "run");
  }

  function cancelRecovery(projectId) {
    const scheduled = recoveryTimers.get(projectId);
    if (!scheduled) return;
    cancelTimeout(scheduled.timer);
    recoveryTimers.delete(projectId);
  }

  function cancelAllRecovery() {
    [...recoveryTimers.keys()].forEach(cancelRecovery);
  }

  function scheduleRecovery(projectId, leaseExpiresAt, now) {
    const expiresAt = Date.parse(leaseExpiresAt);
    if (!Number.isFinite(expiresAt)) return;
    const existing = recoveryTimers.get(projectId);
    if (existing && existing.expiresAt <= expiresAt) return;
    if (existing) cancelTimeout(existing.timer);
    const scheduled = { expiresAt, timer: null };
    scheduled.timer = scheduleTimeout(() => {
      if (recoveryTimers.get(projectId) === scheduled) recoveryTimers.delete(projectId);
      return observeBackground(recoverInterruptedBatches(), projectId, "recovery");
    }, Math.max(0, expiresAt - now));
    scheduled.timer?.unref?.();
    recoveryTimers.set(projectId, scheduled);
  }

  async function recoverInterruptedBatches() {
    if (!isDevelopment()) {
      cancelAllRecovery();
      return [];
    }
    const db = await read();
    const now = new Date(clock()).getTime();
    const projectIds = [];
    for (const batch of db.developmentVisualPrefillBatches || []) {
      const projectId = text(batch?.projectId);
      if (!projectId || !batch.smokeApprovedAt || batch.reportId) {
        if (projectId) cancelRecovery(projectId);
        continue;
      }
      const samples = batch.remainingApprovedAt
        ? (batch.samples || [])
        : (batch.samples || []).filter((sample) => sample.sampleId === batch.smokeSampleId);
      const runnable = samples.some((sample) => sample.state === "pending"
        || (sample.state === "running" && Number.isFinite(Date.parse(sample.leaseExpiresAt)) && Date.parse(sample.leaseExpiresAt) <= now));
      if (runnable) {
        cancelRecovery(projectId);
        if (!projectIds.includes(projectId)) projectIds.push(projectId);
        continue;
      }
      const activeLeaseExpiries = samples
        .filter((sample) => sample.state === "running" && Number.isFinite(Date.parse(sample.leaseExpiresAt)) && Date.parse(sample.leaseExpiresAt) > now)
        .map((sample) => sample.leaseExpiresAt)
        .sort();
      if (activeLeaseExpiries.length) scheduleRecovery(projectId, activeLeaseExpiries[0], now);
      else cancelRecovery(projectId);
    }
    projectIds.forEach((projectId) => wake(projectId));
    return projectIds;
  }

  return { recoverInterruptedBatches, wake };
}

const developmentVisualPrefillRunner = createDevelopmentVisualPrefillRunner();

module.exports = { createDevelopmentVisualPrefillRunner, developmentVisualPrefillRunner };
