const fs = require("fs/promises");
const path = require("path");

const storageDir = path.join(__dirname, "..", "storage");
const uploadsDir = path.join(storageDir, "uploads");
const databasePath = path.join(storageDir, "db.json");

const emptyDatabase = {
  tasks: [],
  assets: [],
  generationJobs: [],
  generatedVersions: [],
  revisionRequests: [],
  reviewRecords: []
};

function normalizeDatabase(data) {
  return {
    tasks: Array.isArray(data?.tasks) ? data.tasks : [],
    assets: Array.isArray(data?.assets) ? data.assets : [],
    generationJobs: Array.isArray(data?.generationJobs) ? data.generationJobs : [],
    generatedVersions: Array.isArray(data?.generatedVersions) ? data.generatedVersions : [],
    revisionRequests: Array.isArray(data?.revisionRequests) ? data.revisionRequests : [],
    reviewRecords: Array.isArray(data?.reviewRecords) ? data.reviewRecords : []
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
  await fs.writeFile(databasePath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}

async function updateDatabase(updater) {
  const current = await readDatabase();
  const next = await updater(current);
  return writeDatabase(next);
}

module.exports = {
  databasePath,
  emptyDatabase,
  ensureDatabase,
  readDatabase,
  updateDatabase,
  writeDatabase
};
