const express = require("express");
const precisionWorkflowService = require("../services/precisionWorkflowService");
const generationRunner = require("../services/generationRunner");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();
const actor = (req) => req.currentUser?.id || req.body?.createdBy || "local-user";

router.get("/tasks/:taskId/precision-workspace", async (req, res, next) => {
  try {
    sendSuccess(res, await precisionWorkflowService.getPrecisionWorkspace(req.params.taskId, req.currentUser));
  } catch (error) { next(error); }
});

router.post("/tasks/:taskId/precision-items", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const item = await precisionWorkflowService.createPrecisionItem(req.params.taskId, req.body, actor(req));
    sendSuccess(res, { item }, 201);
  } catch (error) { next(error); }
});

router.patch("/precision-items/:itemId", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const item = await precisionWorkflowService.updatePrecisionItem(req.params.itemId, req.body, actor(req));
    sendSuccess(res, { item });
  } catch (error) { next(error); }
});

router.post("/precision-items/:itemId/source-versions", requireRole(["admin", "designer"]), async (req, res, next) => {
  try {
    const version = await precisionWorkflowService.registerSourceVersion(req.params.itemId, req.body, actor(req));
    sendSuccess(res, { version }, 201);
  } catch (error) { next(error); }
});

router.post("/precision-items/:itemId/manual-versions", requireRole(["admin", "designer"]), async (req, res, next) => {
  try {
    const version = await precisionWorkflowService.registerManualVersion(req.params.itemId, req.body, actor(req));
    sendSuccess(res, { version }, 201);
  } catch (error) { next(error); }
});

router.post("/precision-items/:itemId/exact-edits", requireRole(["admin", "designer"]), async (req, res, next) => {
  try {
    const result = await precisionWorkflowService.createExactEditOperation(req.params.itemId, req.body, actor(req));
    generationRunner.enqueueGenerationJob(result.job.id);
    sendSuccess(res, result, 202);
  } catch (error) { next(error); }
});

router.post("/precision-items/:itemId/performance-feedback", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const result = await precisionWorkflowService.recordPerformanceFeedback(req.params.itemId, req.body, actor(req));
    sendSuccess(res, result, 201);
  } catch (error) { next(error); }
});

module.exports = router;
