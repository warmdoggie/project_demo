const express = require("express");
const imageProcessingService = require("../services/imageProcessingService");
const imageProcessingRunner = require("../services/imageProcessingRunner");
const { requireAuthAlways, requireRoleAlways } = require("../middleware/auth");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const writeRoles = ["admin", "operator", "designer"];

router.get("/image-processing/availability", requireAuthAlways, async (req, res, next) => {
  try {
    sendSuccess(res, await imageProcessingRunner.availability());
  } catch (error) {
    next(error);
  }
});

router.post("/assets/:assetId/standardize", requireRoleAlways(writeRoles), async (req, res, next) => {
  try {
    if (!imageProcessingRunner.isEnabled()) {
      throw createHttpError(503, "BACKGROUND_REMOVAL_DISABLED", "Product image standardization is disabled");
    }
    const job = await imageProcessingService.createJob(req.params.assetId, {
      idempotencyKey: req.get("Idempotency-Key"),
      modelName: process.env.BACKGROUND_REMOVAL_MODEL || "u2net"
    }, req.currentUser);
    imageProcessingRunner.enqueue(job.id);
    sendSuccess(res, {
      job,
      pollUrl: `/api/image-processing-jobs/${job.id}`
    }, 202);
  } catch (error) {
    next(error);
  }
});

router.get("/image-processing-jobs/:jobId", requireAuthAlways, async (req, res, next) => {
  try {
    sendSuccess(res, await imageProcessingService.getJob(req.params.jobId, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.post("/image-processing-jobs/:jobId/confirm", requireRoleAlways(writeRoles), async (req, res, next) => {
  try {
    await imageProcessingService.confirmJob(req.params.jobId, req.currentUser);
    sendSuccess(res, await imageProcessingService.getJob(req.params.jobId, req.currentUser));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
