const express = require("express");
const metricsService = require("../services/generationAdoptionMetricsService");
const { requireAuth } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.get("/generation-adoption", requireAuth, async (req, res, next) => {
  try {
    const metrics = await metricsService.getGenerationAdoptionMetrics(req.currentUser, req.query);
    sendSuccess(res, { metrics });
  } catch (error) {
    next(error);
  }
});

router.post("/generation-outcomes/:versionId", requireAuth, async (req, res, next) => {
  try {
    const result = await metricsService.recordGenerationOutcome(req.params.versionId, req.body, req.currentUser);
    sendSuccess(res, result, 201);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
