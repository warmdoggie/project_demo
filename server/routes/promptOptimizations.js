const express = require("express");
const promptOptimizationService = require("../services/promptOptimizationService");
const promptSuiteGenerationService = require("../services/promptSuiteGenerationService");
const generationRunner = require("../services/generationRunner");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const writeRoles = ["admin", "operator", "designer"];

router.post("/prompt-optimizations", requireRole(writeRoles), async (req, res, next) => {
  try {
    const result = await promptOptimizationService.createPromptOptimization(req.body, req.currentUser);
    sendSuccess(res, result, 201);
  } catch (error) {
    next(error);
  }
});

router.post("/prompt-optimizations/:id/generate", requireRole(writeRoles), async (req, res, next) => {
  try {
    sendSuccess(res, await promptOptimizationService.generatePlanItems(req.params.id, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.post("/prompt-optimizations/:id/analyze", requireRole(writeRoles), async (req, res, next) => {
  try {
    sendSuccess(res, await promptOptimizationService.analyzePromptOptimization(req.params.id, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.patch("/prompt-optimizations/:id/review", requireRole(writeRoles), async (req, res, next) => {
  try {
    sendSuccess(res, await promptOptimizationService.reviewPromptOptimization(req.params.id, req.body, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.patch("/prompt-optimizations/:id/direction", requireRole(writeRoles), async (req, res, next) => {
  try {
    sendSuccess(res, await promptOptimizationService.updateIdentityCreativeDirection(req.params.id, req.body, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.get("/prompt-optimizations/:id", requireRole(writeRoles), async (req, res, next) => {
  try {
    sendSuccess(res, await promptOptimizationService.getPromptOptimization(req.params.id, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.patch("/prompt-optimization-items/:id/prompt", requireRole(writeRoles), async (req, res, next) => {
  try {
    const item = await promptOptimizationService.savePlanItemPrompt(req.params.id, req.body, req.currentUser);
    sendSuccess(res, { item });
  } catch (error) {
    next(error);
  }
});

router.post("/prompt-optimizations/:id/confirm", requireRole(writeRoles), async (req, res, next) => {
  try {
    const plan = await promptOptimizationService.confirmPlan(req.params.id, req.currentUser);
    sendSuccess(res, { plan });
  } catch (error) {
    next(error);
  }
});

router.post("/prompt-optimizations/:id/generate-suite", requireRole(writeRoles), async (req, res, next) => {
  try {
    const result = await promptSuiteGenerationService.startPromptSuiteGeneration(req.params.id, req.body, req.currentUser);
    result.jobs.forEach((entry) => generationRunner.enqueueGenerationJob(entry.job.id));
    sendSuccess(res, result, 202);
  } catch (error) {
    next(error);
  }
});

router.post("/prompt-optimization-items/:id/generation-jobs", requireRole(writeRoles), async (req, res, next) => {
  try {
    const result = await promptOptimizationService.startItemGeneration(req.params.id, req.body, req.currentUser);
    generationRunner.enqueueGenerationJob(result.job.id);
    sendSuccess(res, result, 202);
  } catch (error) {
    next(error);
  }
});

router.post("/prompt-optimization-items/:id/regenerate", requireRole(writeRoles), async (req, res, next) => {
  try {
    const result = await promptOptimizationService.startItemGeneration(
      req.params.id,
      { ...req.body, regenerate: true },
      req.currentUser
    );
    generationRunner.enqueueGenerationJob(result.job.id);
    sendSuccess(res, result, 202);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
