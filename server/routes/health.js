const express = require("express");
const { isAuthRequired } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");
const { getStorageDriverName, readDatabase } = require("../repositories/storageRepository");
const { getPromptAgentReadiness } = require("../config/providerReadiness");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const db = await readDatabase();

    sendSuccess(res, {
      status: "ok",
      authRequired: isAuthRequired(),
      providers: {
        promptAgent: getPromptAgentReadiness()
      },
      storage: {
        type: getStorageDriverName(),
        users: db.users.length,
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
