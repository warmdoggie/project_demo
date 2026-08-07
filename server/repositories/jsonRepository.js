const fs = require("fs/promises");
const path = require("path");
const { storageDir, uploadsDir } = require("../config/storagePaths");

const databasePath = path.join(storageDir, "db.json");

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
  promptOptimizationPlans: [],
  promptOptimizationItems: [],
  verificationReports: [],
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
  visualAnnotationAdjudications: [],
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
    promptOptimizationPlans: Array.isArray(data?.promptOptimizationPlans) ? data.promptOptimizationPlans : [],
    promptOptimizationItems: Array.isArray(data?.promptOptimizationItems) ? data.promptOptimizationItems : [],
    verificationReports: Array.isArray(data?.verificationReports) ? data.verificationReports : [],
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
    visualAnnotationAdjudications: Array.isArray(data?.visualAnnotationAdjudications) ? data.visualAnnotationAdjudications : [],
    auditLogs: Array.isArray(data?.auditLogs) ? data.auditLogs : []
  };
}

async function ensureDatabase() {
  await fs.mkdir(uploadsDir, { recursive: true });

  try {
    await fs.access(databasePath);
  } catch {
    await writeDatabase(emptyDatabase);
  }
}

async function readDatabase() {
  await ensureDatabase();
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

async function writeDatabase(data) {
  await fs.mkdir(storageDir, { recursive: true });
  const normalized = normalizeDatabase(data);
  const temporaryPath = `${databasePath}.${process.pid}.${Date.now()}.tmp`;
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

async function updateDatabase(updater) {
  const current = await readDatabase();
  const next = await updater(current);
  return writeDatabase(next);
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
  await updateDatabase((db) => ({ ...db, visualAnnotationProjects: db.visualAnnotationProjects.map((project) => (
    project.id === projectId && project.status === "activating" && project.activationClaimId === claim.claimId
      ? Object.fromEntries(Object.entries({ ...project, status: "draft", updatedAt: claim.now }).filter(([key]) => !["activationClaimId", "activationClaimedAt", "activationLeaseExpiresAt"].includes(key))) : project
  )) }));
}

module.exports = {
  databasePath,
  emptyDatabase,
  ensureDatabase,
  claimImageProcessingJob,
  claimVisualAnnotationProject,
  readDatabase,
  releaseVisualAnnotationProject,
  updateDatabase,
  writeDatabase
};
