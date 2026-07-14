const express = require("express");
const revisionBatchService = require("../services/revisionBatchService");
const generationRunner = require("../services/generationRunner");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.post("/", requireRole(["admin", "designer"]), async (req, res, next) => {
  try {
    const result = await revisionBatchService.createRevisionBatch({
      ...req.body,
      createdBy: req.currentUser?.id || req.body?.createdBy
    });
    result.jobs.forEach((job) => generationRunner.enqueueGenerationJob(job.id));
    sendSuccess(res, result, 202);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
