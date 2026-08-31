const jsonRepository = require("./jsonRepository");
const postgresRepository = require("./postgresRepository");

const DRIVER_MODULES = {
  // These file-backed aliases remain only for legacy offline verification scripts.
  // Runtime configuration accepts PostgreSQL only, so the server cannot start with them.
  json: jsonRepository,
  sqlite: jsonRepository,
  postgres: postgresRepository
};

let mutationTail = Promise.resolve();
let errorEventTail = Promise.resolve();

function normalizeDriver(value) {
  return String(value || "postgres").trim().toLowerCase();
}

function getStorageDriverName() {
  return normalizeDriver(process.env.STORAGE_DRIVER);
}

function getRepository() {
  const driverName = getStorageDriverName();
  const repository = DRIVER_MODULES[driverName];

  if (!repository) {
    const error = new Error(`Unsupported storage driver: ${driverName}`);
    error.status = 500;
    error.code = "STORAGE_DRIVER_ERROR";
    throw error;
  }

  return repository;
}

async function ensureDatabase() {
  return getRepository().ensureDatabase();
}

async function readDatabase() {
  return getRepository().readDatabase();
}

async function readUserById(userId) {
  return getRepository().readUserById(userId);
}

async function readTaskListDatabase(actor) {
  return getRepository().readTaskListDatabase(actor);
}

async function readGenerationAdoptionMetricsDatabase(actor) {
  return getRepository().readGenerationAdoptionMetricsDatabase(actor);
}

async function readTaskWorkspaceSummaryDatabase(actor) {
  return getRepository().readTaskWorkspaceSummaryDatabase(actor);
}

async function getTaskWorkspaceSummaryVersion(actor) {
  return getRepository().getTaskWorkspaceSummaryVersion(actor);
}

async function writeDatabase(data) {
  const mutation = mutationTail.then(() => getRepository().writeDatabase(data));
  mutationTail = mutation.catch(() => undefined);
  return mutation;
}

async function updateDatabase(updater) {
  const mutation = mutationTail.then(() => getRepository().updateDatabase(updater));
  mutationTail = mutation.catch(() => undefined);
  return mutation;
}

async function appendErrorEventRecord(event, options) {
  if (getStorageDriverName() === "postgres") {
    const operation = errorEventTail.then(() => getRepository().appendErrorEventRecord(event, options));
    errorEventTail = operation.catch(() => undefined);
    return operation;
  }
  const mutation = mutationTail.then(() => getRepository().appendErrorEventRecord(event, options));
  mutationTail = mutation.catch(() => undefined);
  return mutation;
}

async function listErrorEventRecords(filters) {
  if (getStorageDriverName() === "postgres") {
    const operation = errorEventTail.then(() => getRepository().listErrorEventRecords(filters));
    errorEventTail = operation.catch(() => undefined);
    return operation;
  }
  const operation = mutationTail.then(() => getRepository().listErrorEventRecords(filters));
  mutationTail = operation.catch(() => undefined);
  return operation;
}

async function claimImageProcessingJob(jobId, claim) {
  const mutation = mutationTail.then(() => getRepository().claimImageProcessingJob(jobId, claim));
  mutationTail = mutation.catch(() => undefined);
  return mutation;
}

function claimGenerationSlot(jobId, slotId, claim, options) {
  return getRepository().claimGenerationSlot(jobId, slotId, claim, options);
}

function renewGenerationSlotClaim(jobId, slotId, claim) {
  return getRepository().renewGenerationSlotClaim(jobId, slotId, claim);
}

function releaseGenerationSlotClaim(jobId, slotId, claim) {
  return getRepository().releaseGenerationSlotClaim(jobId, slotId, claim);
}
async function claimVisualAnnotationProject(projectId, claim) {
  const mutation = mutationTail.then(() => getRepository().claimVisualAnnotationProject(projectId, claim));
  mutationTail = mutation.catch(() => undefined);
  return mutation;
}
async function finalizeVisualAnnotationProject(projectId, claim, prepare) {
  const mutation = mutationTail.then(() => getRepository().finalizeVisualAnnotationProject(projectId, claim, prepare));
  mutationTail = mutation.catch(() => undefined);
  return mutation;
}
async function releaseVisualAnnotationProject(projectId, claim) {
  const mutation = mutationTail.then(() => getRepository().releaseVisualAnnotationProject(projectId, claim));
  mutationTail = mutation.catch(() => undefined);
  return mutation;
}

module.exports = {
  appendErrorEventRecord,
  ensureDatabase,
  claimGenerationSlot,
  claimImageProcessingJob,
  claimVisualAnnotationProject,
  finalizeVisualAnnotationProject,
  getStorageDriverName,
  getTaskWorkspaceSummaryVersion,
  listErrorEventRecords,
  readDatabase,
  readGenerationAdoptionMetricsDatabase,
  readTaskListDatabase,
  readTaskWorkspaceSummaryDatabase,
  readUserById,
  releaseGenerationSlotClaim,
  releaseVisualAnnotationProject,
  renewGenerationSlotClaim,
  updateDatabase,
  writeDatabase
};
