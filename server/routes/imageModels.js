const express = require("express");
const { listPublicImageModels, listPublicImageProviders } = require("../config/imageModelCatalog");
const imageModelPreferenceService = require("../services/imageModelPreferenceService");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.get("/image-models", async (req, res, next) => {
  try {
    const preferences = await imageModelPreferenceService.getImageModelPreferences(req.currentUser);
    sendSuccess(res, {
      models: listPublicImageModels(),
      providers: listPublicImageProviders(),
      activeProvider: String(process.env.AI_PROVIDER || "apimart").trim().toLowerCase(),
      ...preferences
    });
  } catch (error) {
    next(error);
  }
});

router.put("/image-model-preferences", async (req, res, next) => {
  try {
    if (!req.currentUser || req.currentUser.isLocalDemo) {
      throw createHttpError(401, "AUTH_REQUIRED", "Login is required to save image model preferences");
    }
    sendSuccess(res, await imageModelPreferenceService.updateImageModelPreferences(req.currentUser, req.body));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
