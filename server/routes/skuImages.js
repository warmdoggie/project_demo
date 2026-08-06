const express = require("express");
const skuImageService = require("../services/skuImageService");
const generationRunner = require("../services/generationRunner");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const roles = requireRole(["admin", "operator", "designer"]);

router.post("/sku-images/:taskId/prefill", roles, async (req, res, next) => {
  try {
    sendSuccess(res, await skuImageService.prefillSkuImage(req.params.taskId, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.post("/sku-images/:taskId/generations", roles, async (req, res, next) => {
  try {
    const result = await skuImageService.generateSkuImages(
      req.params.taskId,
      req.body,
      req.currentUser
    );
    result.jobs.forEach(({ job }) => generationRunner.enqueueGenerationJob(job.id));
    sendSuccess(res, result, 202);
  } catch (error) {
    next(error);
  }
});

router.patch("/sku-images/:taskId/selection", roles, async (req, res, next) => {
  try {
    sendSuccess(res, await skuImageService.selectSkuImageResults(req.params.taskId, req.body?.versionIds, req.currentUser));
  } catch (error) {
    next(error);
  }
});

module.exports = router;
