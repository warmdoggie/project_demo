const express = require("express");
const { requireAuthAlways } = require("../middleware/auth");
const { createDirectVisualAnalysisService } = require("../services/directVisualAnalysisService");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

function route(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };
}

function requireOnlyFields(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)
    || Object.keys(body).some((field) => !allowed.includes(field))) {
    throw createHttpError(400, "VALIDATION_ERROR", "Unsupported direct visual analysis fields");
  }
}

function safeQuote(quote) {
  const { provider, model, imageCount, callCount, maxEstimatedCost } = quote;
  return { provider, model, imageCount, callCount, maxEstimatedCost };
}

function createDirectVisualAnalysisRouter({ service = createDirectVisualAnalysisService() } = {}) {
  const router = express.Router();
  router.use(requireAuthAlways);

  router.post("/quote", route(async (req, res) => {
    requireOnlyFields(req.body, ["assetIds", "question"]);
    const quote = await service.quote({
      assetIds: req.body.assetIds,
      question: req.body.question,
      actor: req.currentUser
    });
    sendSuccess(res, { quote: safeQuote(quote) });
  }));

  router.post("/analyze", route(async (req, res) => {
    requireOnlyFields(req.body, ["assetIds", "question", "confirm"]);
    if (req.body.confirm !== true) {
      throw createHttpError(400, "CONFIRMATION_REQUIRED", "Analysis requires confirmation");
    }
    const analysis = await service.analyze({
      assetIds: req.body.assetIds,
      question: req.body.question,
      confirm: req.body.confirm,
      actor: req.currentUser
    });
    sendSuccess(res, { analysis });
  }));

  return router;
}

module.exports = createDirectVisualAnalysisRouter();
module.exports.createDirectVisualAnalysisRouter = createDirectVisualAnalysisRouter;
