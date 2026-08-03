const express = require("express");
const generationService = require("../services/generationService");
const generationRunner = require("../services/generationRunner");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.post("/tasks/:taskId/generation-jobs", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const result = await generationService.createGenerationJob(req.params.taskId, {
      ...req.body,
      createdBy: req.currentUser?.id || req.body?.createdBy
    });
    generationRunner.enqueueGenerationJob(result.job.id);
    sendSuccess(res, result, 202);
  } catch (error) {
    next(error);
  }
});

router.post("/generation-jobs/:jobId/slots/:slotId/retry", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const result = await generationRunner.retryGenerationSlot(req.params.jobId, req.params.slotId);
    sendSuccess(res, result, 202);
  } catch (error) {
    next(error);
  }
});

router.get("/generation-jobs/:id", async (req, res, next) => {
  try {
    const result = await generationService.getGenerationJob(req.params.id, req.currentUser);
    sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
