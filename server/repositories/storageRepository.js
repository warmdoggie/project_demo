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
  ensureDatabase,
  claimGenerationSlot,
  claimImageProcessingJob,
  claimVisualAnnotationProject,
  finalizeVisualAnnotationProject,
  getStorageDriverName,
  readDatabase,
  releaseGenerationSlotClaim,
  releaseVisualAnnotationProject,
  renewGenerationSlotClaim,
  updateDatabase,
  writeDatabase
};
