const express = require("express");
const { isAuthRequired } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");
const { getStorageDriverName, readDatabase } = require("../repositories/storageRepository");
const { getPromptAgentReadiness } = require("../config/providerReadiness");
const { ROLE_SPECS, getPromptRoleReadiness } = require("../config/promptModelRoles");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    const db = await readDatabase();

    sendSuccess(res, {
      status: "ok",
      version: String(process.env.APP_VERSION || "development"),
      authRequired: isAuthRequired(),
      providers: {
        promptAgent: getPromptAgentReadiness(),
        promptModelRoles: Object.fromEntries(Object.keys(ROLE_SPECS).map((role) => [role, getPromptRoleReadiness(role).status]))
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
