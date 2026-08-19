const express = require("express");
const { isAuthRequired } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");
const { getStorageDriverName } = require("../repositories/storageRepository");
const { getPromptAgentReadiness } = require("../config/providerReadiness");
const { CONFIGURED_ROLE_SPECS, getPromptRoleReadiness } = require("../config/promptModelRoles");

const router = express.Router();

router.get("/", async (req, res, next) => {
  try {
    sendSuccess(res, {
      status: "ok",
      version: String(process.env.APP_VERSION || "development"),
      authRequired: isAuthRequired(),
      providers: {
        promptAgent: getPromptAgentReadiness(),
        promptModelRoles: Object.fromEntries(Object.keys(CONFIGURED_ROLE_SPECS).map((role) => [role, getPromptRoleReadiness(role).status]))
      },
      storage: {
        type: getStorageDriverName()
      }
    });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
