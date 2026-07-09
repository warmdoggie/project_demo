const jsonRepository = require("./jsonRepository");

const DRIVER_MODULES = {
  json: jsonRepository
};

function normalizeDriver(value) {
  return String(value || "json").trim().toLowerCase();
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
  return getRepository().writeDatabase(data);
}

async function updateDatabase(updater) {
  return getRepository().updateDatabase(updater);
}

module.exports = {
  ensureDatabase,
  getStorageDriverName,
  readDatabase,
  updateDatabase,
  writeDatabase
};
