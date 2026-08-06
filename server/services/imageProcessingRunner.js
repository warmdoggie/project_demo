const path = require("path");
const imageProcessingService = require("./imageProcessingService");
const backgroundRemovalProvider = require("../providers/backgroundRemovalProvider");
const { storageDir, uploadsDir } = require("../config/storagePaths");

const SAFE_FAILURE_MESSAGES = {
  BACKGROUND_REMOVAL_TIMEOUT: "Background removal timed out",
  BACKGROUND_REMOVAL_UNAVAILABLE: "Background removal service is unavailable",
  BACKGROUND_REMOVAL_REJECTED: "Background removal request was rejected",
  BACKGROUND_REMOVAL_INVALID_RESPONSE: "Background removal returned an invalid result",
  SOURCE_STORAGE_UNSUPPORTED: "Source image storage is not supported for local processing"
};

function isEnabled(env = process.env) {
  return String(env.BACKGROUND_REMOVAL_ENABLED || "").toLowerCase() === "true";
}

function sourcePathFor(asset) {
  const url = String(asset?.url || "");
  if (asset?.storageType === "local" && url.startsWith("/uploads/")) {
    return path.join(uploadsDir, path.basename(url));
  }
  const objectKey = String(asset?.objectKey || "");
  if (
    asset?.storageType === "local"
    && objectKey.startsWith("frame/")
    && !objectKey.includes("\\")
    && !objectKey.split("/").some((segment) => segment === "." || segment === "..")
    && !path.posix.isAbsolute(objectKey)
    && !path.win32.isAbsolute(objectKey)
  ) {
    const root = path.resolve(storageDir, "objects");
    const resolved = path.resolve(root, ...objectKey.split("/"));
    if (resolved.startsWith(`${root}${path.sep}`)) return resolved;
  }
  const error = new Error(SAFE_FAILURE_MESSAGES.SOURCE_STORAGE_UNSUPPORTED);
  error.code = "SOURCE_STORAGE_UNSUPPORTED";
  throw error;
}

function safeFailure(error) {
  const errorCode = SAFE_FAILURE_MESSAGES[error?.code] ? error.code : "IMAGE_PROCESSING_FAILED";
  return {
    errorCode,
    errorMessage: SAFE_FAILURE_MESSAGES[errorCode] || "Image processing failed"
  };
}

function createImageProcessingRunner(options = {}) {
  const service = options.service || imageProcessingService;
  const provider = options.provider || backgroundRemovalProvider;
  const concurrency = Math.max(1, Number(options.concurrency) || 1);
  const workerId = String(options.workerId || `image-worker-${process.pid}`);
  const leaseMs = Math.max(1, Number(options.leaseMs) || (
    (Number(process.env.BACKGROUND_REMOVAL_TIMEOUT_MS) || 120_000) + 30_000
  ));
  const queue = [];
  const tracked = new Set();
  let active = 0;
  let scheduled = false;

  function schedulePump() {
    if (scheduled) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      pump();
    });
  }

  async function execute(jobId) {
    let claimed = null;
    try {
      claimed = await service.claimJob(jobId, workerId, leaseMs);
      if (!claimed) return;
      const detail = await service.getJobForWorker(jobId);
      const result = await provider.removeBackground({
        sourcePath: sourcePathFor(detail.sourceAsset),
        fileName: detail.sourceAsset.fileName,
        mimeType: detail.sourceAsset.mimeType
      });
      await service.persistResult(jobId, result);
    } catch (error) {
      if (claimed) {
        await service.markFailed(jobId, safeFailure(error)).catch(() => undefined);
      }
    } finally {
      active -= 1;
      tracked.delete(jobId);
      schedulePump();
    }
  }

  function pump() {
    while (active < concurrency && queue.length) {
      const jobId = queue.shift();
      active += 1;
      execute(jobId);
    }
  }

  function enqueue(jobId) {
    const normalized = String(jobId || "").trim();
    if (!normalized || tracked.has(normalized)) return false;
    tracked.add(normalized);
    queue.push(normalized);
    schedulePump();
    return true;
  }

  async function recoverInterruptedJobs() {
    await service.recoverStaleJobs();
    const queued = await service.listQueuedJobs();
    queued.forEach((job) => enqueue(job.id));
    return queued.map((job) => job.id);
  }

  async function availability() {
    if (!isEnabled()) return { enabled: false, ready: false, status: "disabled", model: null };
    const result = await provider.checkAvailability();
    return { enabled: true, ...result };
  }

  return {
    availability,
    enqueue,
    recoverInterruptedJobs
  };
}

const configuredRunner = createImageProcessingRunner({
  concurrency: Number(process.env.BACKGROUND_REMOVAL_CONCURRENCY) || 1
});

module.exports = {
  availability: configuredRunner.availability,
  createImageProcessingRunner,
  enqueue: configuredRunner.enqueue,
  isEnabled,
  recoverInterruptedJobs: configuredRunner.recoverInterruptedJobs
};
