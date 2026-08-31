const fs = require("fs/promises");
const path = require("path");
const { randomUUID } = require("node:crypto");
const { storageDir, uploadsDir } = require("../config/storagePaths");

const databasePath = path.join(storageDir, "db.json");
const databaseLockPath = `${databasePath}.lock`;
const LOCK_TIMEOUT_MS = 30000;
const generationSlotClaims = new Map();

const emptyDatabase = {
  users: [],
  productCards: [],
  productSkus: [],
  productImages: [],
  referenceAssets: [],
  tasks: [],
  assets: [],
  imageProcessingJobs: [],
  generationJobs: [],
  generatedVersions: [],
  generationOutcomes: [],
  promptOptimizationPlans: [],
  promptOptimizationItems: [],
  verificationReports: [],
  fidelityRepairContexts: [],
  revisionBatches: [],
  revisionRequests: [],
  reviewRecords: [],
  precisionItems: [],
  precisionOperations: [],
  performanceFeedback: [],
  visualAnnotationProjects: [],
  visualAnnotationSamples: [],
  visualAnnotationDrafts: [],
  visualAnnotationSubmissions: [],
  visualPrefillBatches: [],
  developmentVisualPrefillBatches: [],
  developmentVisualReports: [],
  visualAnnotationAdjudications: [],
  visualResearchRuns: [],
  visualResearchKnowledgeSnapshots: [],
  errorEvents: [],
  auditLogs: []
};

function normalizeDatabase(data) {
  return {
    users: Array.isArray(data?.users) ? data.users : [],
    productCards: Array.isArray(data?.productCards) ? data.productCards : [],
    productSkus: Array.isArray(data?.productSkus) ? data.productSkus : [],
    productImages: Array.isArray(data?.productImages) ? data.productImages : [],
    referenceAssets: Array.isArray(data?.referenceAssets) ? data.referenceAssets : [],
    tasks: Array.isArray(data?.tasks) ? data.tasks : [],
    assets: Array.isArray(data?.assets) ? data.assets : [],
    imageProcessingJobs: Array.isArray(data?.imageProcessingJobs) ? data.imageProcessingJobs : [],
    generationJobs: Array.isArray(data?.generationJobs) ? data.generationJobs : [],
    generatedVersions: Array.isArray(data?.generatedVersions) ? data.generatedVersions : [],
    generationOutcomes: Array.isArray(data?.generationOutcomes) ? data.generationOutcomes : [],
    promptOptimizationPlans: Array.isArray(data?.promptOptimizationPlans) ? data.promptOptimizationPlans : [],
    promptOptimizationItems: Array.isArray(data?.promptOptimizationItems) ? data.promptOptimizationItems : [],
    verificationReports: Array.isArray(data?.verificationReports) ? data.verificationReports : [],
    fidelityRepairContexts: Array.isArray(data?.fidelityRepairContexts) ? data.fidelityRepairContexts : [],
    revisionBatches: Array.isArray(data?.revisionBatches) ? data.revisionBatches : [],
    revisionRequests: Array.isArray(data?.revisionRequests) ? data.revisionRequests : [],
    reviewRecords: Array.isArray(data?.reviewRecords) ? data.reviewRecords : [],
    precisionItems: Array.isArray(data?.precisionItems) ? data.precisionItems : [],
    precisionOperations: Array.isArray(data?.precisionOperations) ? data.precisionOperations : [],
    performanceFeedback: Array.isArray(data?.performanceFeedback) ? data.performanceFeedback : [],
    visualAnnotationProjects: Array.isArray(data?.visualAnnotationProjects) ? data.visualAnnotationProjects : [],
    visualAnnotationSamples: Array.isArray(data?.visualAnnotationSamples) ? data.visualAnnotationSamples : [],
    visualAnnotationDrafts: Array.isArray(data?.visualAnnotationDrafts) ? data.visualAnnotationDrafts : [],
    visualAnnotationSubmissions: Array.isArray(data?.visualAnnotationSubmissions) ? data.visualAnnotationSubmissions : [],
    visualPrefillBatches: Array.isArray(data?.visualPrefillBatches) ? data.visualPrefillBatches : [],
    developmentVisualPrefillBatches: Array.isArray(data?.developmentVisualPrefillBatches) ? data.developmentVisualPrefillBatches : [],
    developmentVisualReports: Array.isArray(data?.developmentVisualReports) ? data.developmentVisualReports : [],
    visualAnnotationAdjudications: Array.isArray(data?.visualAnnotationAdjudications) ? data.visualAnnotationAdjudications : [],
    visualResearchRuns: Array.isArray(data?.visualResearchRuns) ? data.visualResearchRuns : [],
    visualResearchKnowledgeSnapshots: Array.isArray(data?.visualResearchKnowledgeSnapshots) ? data.visualResearchKnowledgeSnapshots : [],
    errorEvents: Array.isArray(data?.errorEvents) ? data.errorEvents : [],
    auditLogs: Array.isArray(data?.auditLogs) ? data.auditLogs : []
  };
}

async function databaseExists() {
  try {
    await fs.access(databasePath);
    return true;
  } catch {
    return false;
  }
}

async function readLockOwner() {
  try {
    return JSON.parse(await fs.readFile(path.join(databaseLockPath, "owner.json"), "utf8"));
  } catch {
    return null;
  }
}

async function acquireDatabaseLock() {
  await fs.mkdir(storageDir, { recursive: true });
  const token = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + LOCK_TIMEOUT_MS;

  while (true) {
    try {
      await fs.mkdir(databaseLockPath);
      try {
        await fs.writeFile(path.join(databaseLockPath, "owner.json"), JSON.stringify({ token }), "utf8");
      } catch (error) {
        await fs.rm(databaseLockPath, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (Date.now() >= deadline) {
        const lockError = new Error(`Timed out acquiring JSON database lock: ${databaseLockPath}`);
        lockError.status = 500;
        lockError.code = "STORAGE_LOCK_TIMEOUT";
        throw lockError;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  return async () => {
    const owner = await readLockOwner();
    if (owner?.token === token) await fs.rm(databaseLockPath, { recursive: true, force: true });
  };
}

async function withDatabaseLock(operation) {
  const release = await acquireDatabaseLock();
  try {
    return await operation();
  } finally {
    await release();
  }
}

async function readDatabaseFile() {
  const raw = await fs.readFile(databasePath, "utf8");

  try {
    return normalizeDatabase(JSON.parse(raw));
  } catch (error) {
    const backupPath = `${databasePath}.invalid-${Date.now()}`;
    await fs.writeFile(backupPath, raw, "utf8");
    const storageError = new Error(`Database file is invalid JSON. A backup was written to ${backupPath}`);
    storageError.status = 500;
    storageError.code = "STORAGE_ERROR";
    storageError.cause = error;
    throw storageError;
  }
}

async function writeDatabaseFile(data) {
  await fs.mkdir(storageDir, { recursive: true });
  const normalized = normalizeDatabase(data);
  const temporaryPath = `${databasePath}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(temporaryPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await fs.rename(temporaryPath, databasePath);
      break;
    } catch (error) {
      if (!["EPERM", "EBUSY"].includes(error.code) || attempt === 7) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
    }
  }
  return normalized;
}

async function ensureDatabase() {
  await fs.mkdir(uploadsDir, { recursive: true });
  if (await databaseExists()) return;
  await withDatabaseLock(async () => {
    if (!await databaseExists()) await writeDatabaseFile(emptyDatabase);
  });
}

async function readDatabase() {
  await ensureDatabase();
  return readDatabaseFile();
}

async function readUserById(userId) {
  const database = await readDatabase();
  return database.users.find((user) => user.id === String(userId || "")) || null;
}

async function readTaskListDatabase(actor = {}) {
  const database = await readDatabase();
  const isAdmin = String(actor.role || "").trim() === "admin";
  const actorId = String(actor.id || "").trim();
  const tasks = database.tasks.filter((task) => isAdmin || task.ownerUserId === actorId);
  const taskIds = new Set(tasks.map((task) => task.id));
  const ownerIds = new Set(tasks.map((task) => task.ownerUserId).filter(Boolean));
  return {
    users: isAdmin ? database.users.filter((user) => ownerIds.has(user.id)) : [],
    tasks,
    generationJobs: database.generationJobs.filter((job) => taskIds.has(job.taskId))
  };
}

async function readGenerationAdoptionMetricsDatabase(actor = {}) {
  const database = await readDatabase();
  const isAdmin = String(actor.role || "").trim() === "admin";
  const actorId = String(actor.id || "").trim();
  const tasks = database.tasks.filter((task) => isAdmin || task.ownerUserId === actorId);
  const taskIds = new Set(tasks.map((task) => task.id));
  const generatedVersions = database.generatedVersions.filter((version) => taskIds.has(version.taskId));
  const versionIds = new Set(generatedVersions.map((version) => version.id));
  const cardIds = new Set(tasks.map((task) => task.brief?.productCardSource?.productCardId).filter(Boolean));
  return {
    tasks,
    assets: database.assets.filter((asset) => taskIds.has(asset.taskId)),
    generatedVersions,
    generationJobs: database.generationJobs.filter((job) => taskIds.has(job.taskId)),
    generationOutcomes: database.generationOutcomes.filter((outcome) => versionIds.has(outcome.versionId)),
    promptOptimizationPlans: database.promptOptimizationPlans.filter((plan) => taskIds.has(plan.taskId)),
    promptOptimizationItems: database.promptOptimizationItems.filter((item) => taskIds.has(item.taskId)),
    verificationReports: database.verificationReports.filter((report) => versionIds.has(report.versionId)),
    productCards: database.productCards.filter((card) => cardIds.has(card.id))
  };
}

async function readTaskWorkspaceSummaryDatabase(actor = {}) {
  const database = await readDatabase();
  const isAdmin = String(actor.role || "").trim() === "admin";
  const actorId = String(actor.id || "").trim();
  const tasks = database.tasks.filter((task) => isAdmin || task.ownerUserId === actorId);
  const taskIds = new Set(tasks.map((task) => task.id));
  const ownerIds = new Set(tasks.map((task) => task.ownerUserId).filter(Boolean));
  return {
    users: isAdmin ? database.users.filter((user) => ownerIds.has(user.id)) : [],
    tasks,
    generationJobs: database.generationJobs.filter((job) => taskIds.has(job.taskId)),
    generatedVersions: database.generatedVersions.filter((version) => taskIds.has(version.taskId))
  };
}

async function getTaskWorkspaceSummaryVersion() {
  return null;
}

async function writeDatabase(data) {
  await fs.mkdir(uploadsDir, { recursive: true });
  return withDatabaseLock(() => writeDatabaseFile(data));
}

async function updateDatabase(updater) {
  await ensureDatabase();
  return withDatabaseLock(async () => {
    const current = await readDatabaseFile();
    return writeDatabaseFile(await updater(current));
  });
}

async function appendErrorEventRecord(event, options = {}) {
  const maxEvents = Math.max(1, Number(options.maxEvents) || 20000);
  await updateDatabase((db) => ({
    ...db,
    errorEvents: [event, ...(db.errorEvents || [])]
      .filter((candidate) => !candidate.expiresAt || Date.parse(candidate.expiresAt) > Date.now())
      .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")))
      .slice(0, maxEvents)
  }));
  return event;
}

async function listErrorEventRecords(filters = {}) {
  const fields = ["source", "severity", "errorCode", "failureCategory", "provider", "taskId", "jobId", "slotId", "upstreamTaskId", "fingerprint"];
  const limit = Math.min(1000, Math.max(1, Number(filters.limit) || 100));
  let result = [];
  await updateDatabase((db) => {
    const errorEvents = (db.errorEvents || []).filter((event) => !event.expiresAt || Date.parse(event.expiresAt) > Date.now());
    result = errorEvents
      .filter((event) => fields.every((field) => !filters[field] || event[field] === String(filters[field])))
      .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || "")))
      .slice(0, limit);
    return { ...db, errorEvents };
  });
  return result;
}

async function claimImageProcessingJob(jobId, claim) {
  let claimed = null;
  await updateDatabase((db) => {
    const job = db.imageProcessingJobs.find((item) => item.id === jobId);
    const expired = job?.status === "processing"
      && job.leaseExpiresAt
      && String(job.leaseExpiresAt) <= String(claim.now);
    if (!job || (job.status !== "queued" && !expired)) return db;

    claimed = {
      ...job,
      status: "processing",
      workerId: claim.workerId,
      startedAt: job.startedAt || claim.now,
      leaseExpiresAt: claim.leaseExpiresAt,
      updatedAt: claim.now
    };
    return {
      ...db,
      imageProcessingJobs: db.imageProcessingJobs.map((item) => item.id === jobId ? claimed : item)
    };
  });
  return claimed;
}

function generationSlotClaimKey(jobId, slotId) {
  return `${jobId}:${slotId}`;
}

async function claimGenerationSlot(jobId, slotId, claim, options = {}) {
  const key = generationSlotClaimKey(jobId, slotId);
  const active = generationSlotClaims.get(key);
  if (active && Date.parse(active.leaseExpiresAt) > Date.parse(claim.now)) {
    return { claimed: false, leaseExpiresAt: active.leaseExpiresAt };
  }
  if (typeof options.beforePersistClaim === "function") {
    options.beforePersistClaim(options.pipelineContext);
  }
  generationSlotClaims.set(key, { ...claim });
  return { claimed: true, leaseExpiresAt: claim.leaseExpiresAt };
}

async function renewGenerationSlotClaim(jobId, slotId, claim) {
  const key = generationSlotClaimKey(jobId, slotId);
  const active = generationSlotClaims.get(key);
  if (!active || active.claimId !== claim.claimId) return false;
  generationSlotClaims.set(key, { ...active, leaseExpiresAt: claim.leaseExpiresAt });
  return true;
}

async function releaseGenerationSlotClaim(jobId, slotId, claim) {
  const key = generationSlotClaimKey(jobId, slotId);
  const active = generationSlotClaims.get(key);
  if (!active || active.claimId !== claim.claimId) return false;
  generationSlotClaims.delete(key);
  return true;
}
async function claimVisualAnnotationProject(projectId, claim) {
  let claimed = null;
  await updateDatabase((db) => {
    const project = db.visualAnnotationProjects.find((item) => item.id === projectId);
    const expired = project?.status === "activating" && String(project.activationLeaseExpiresAt || "") <= String(claim.now);
    if (!project || (!expired && (project.status !== "draft" || project.preparedManifest))) return db;
    claimed = { ...project, status: "activating", activationClaimId: claim.claimId, activationClaimedAt: claim.now, activationLeaseExpiresAt: claim.leaseExpiresAt, updatedAt: claim.now };
    return { ...db, visualAnnotationProjects: db.visualAnnotationProjects.map((item) => item.id === projectId ? claimed : item) };
  });
  return claimed;
}
async function releaseVisualAnnotationProject(projectId, claim) {
  let released = null;
  await updateDatabase((db) => ({ ...db, visualAnnotationProjects: db.visualAnnotationProjects.map((project) => {
    if (project.id !== projectId || project.status !== "activating" || project.activationClaimId !== claim.claimId) return project;
    released = Object.fromEntries(Object.entries({ ...project, status: "draft", updatedAt: claim.now })
      .filter(([key]) => !["activationClaimId", "activationClaimedAt", "activationLeaseExpiresAt"].includes(key)));
    return released;
  }) }));
  return released;
}

async function finalizeVisualAnnotationProject(projectId, claim, prepare) {
  let finalized = null;
  await updateDatabase(async (db) => {
    const activeProject = db.visualAnnotationProjects.find((project) => (
      project.id === projectId
      && project.status === "activating"
      && project.activationClaimId === claim.claimId
    ));
    if (!activeProject) return db;

    const finalization = await prepare(db, activeProject);
    const {
      activationClaimId,
      activationClaimedAt,
      activationLeaseExpiresAt,
      ...preparedProject
    } = { ...activeProject, ...finalization.project, id: projectId, status: "prepared" };
    finalized = { ...finalization, project: preparedProject };
    return {
      ...db,
      visualAnnotationProjects: db.visualAnnotationProjects.map((project) => project.id === projectId ? preparedProject : project),
      visualAnnotationSamples: [...(finalization.samples || []), ...db.visualAnnotationSamples],
      auditLogs: finalization.auditLog ? [finalization.auditLog, ...db.auditLogs] : db.auditLogs
    };
  });
  return finalized;
}

module.exports = {
  appendErrorEventRecord,
  databasePath,
  emptyDatabase,
  ensureDatabase,
  claimGenerationSlot,
  claimImageProcessingJob,
  claimVisualAnnotationProject,
  finalizeVisualAnnotationProject,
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
