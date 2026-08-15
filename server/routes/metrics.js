const express = require("express");
const metricsService = require("../services/generationAdoptionMetricsService");
const { requireAuth } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.get("/generation-adoption", requireAuth, async (req, res, next) => {
  try {
    const metrics = await metricsService.getGenerationAdoptionMetrics(req.currentUser);
    sendSuccess(res, { metrics });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
