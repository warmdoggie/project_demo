const express = require("express");
const taskService = require("../services/taskService");
const suiteTaskCopyService = require("../services/suiteTaskCopyService");
const { requireAuth, requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.post("/from-product-card", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const result = await taskService.createTaskFromProductCard(req.body, req.currentUser);
    sendSuccess(res, result, 201);
  } catch (error) {
    next(error);
  }
});

router.post("/", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const task = await taskService.createTask(req.body, req.currentUser);
    sendSuccess(res, { task }, 201);
  } catch (error) {
    next(error);
  }
});

router.get("/", requireAuth, async (req, res, next) => {
  try {
    const tasks = await taskService.listTasks(req.query, req.currentUser);
    sendSuccess(res, { tasks });
  } catch (error) {
    next(error);
  }
});

router.get("/summaries", requireAuth, async (req, res, next) => {
  try {
    sendSuccess(res, { tasks: await taskService.listTaskWorkspaceSummaries(req.currentUser) });
  } catch (error) { next(error); }
});

router.post("/:id/sidebar-removal", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    sendSuccess(res, await taskService.removeTaskFromSidebar(req.params.id, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.post("/:id/copies", requireRole(["admin"]), async (req, res, next) => {
  try {
    const result = await suiteTaskCopyService.copySuiteTask(
      req.params.id,
      req.body,
      req.currentUser
    );
    sendSuccess(res, result, result.created ? 201 : 200);
  } catch (error) {
    next(error);
  }
});

router.post("/:id/generation-cancellation", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    sendSuccess(res, await taskService.cancelTaskGeneration(req.params.id, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.get("/:id", requireAuth, async (req, res, next) => {
  try {
    const detail = await taskService.getTaskDetail(req.params.id, req.currentUser);
    sendSuccess(res, detail);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
