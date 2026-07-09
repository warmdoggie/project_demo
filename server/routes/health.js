const express = require("express");
const { sendSuccess } = require("../utils/response");
const { getStorageDriverName, readDatabase } = require("../repositories/storageRepository");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const db = await readDatabase();

    sendSuccess(res, {
      status: "ok",
      storage: {
        type: getStorageDriverName(),
        tasks: db.tasks.length,
        assets: db.assets.length,
        generationJobs: db.generationJobs.length,
        generatedVersions: db.generatedVersions.length
      }
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
