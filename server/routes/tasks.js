const express = require("express");
const taskService = require("../services/taskService");
const { requireAuth, requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.post("/from-product-card", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const result = await taskService.createTaskFromProductCard(req.body, req.currentUser?.id || req.body?.createdBy);
    sendSuccess(res, result, 201);
  } catch (error) {
    next(error);
  }
});

router.post("/", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const task = await taskService.createTask({
      ...req.body,
      createdBy: req.currentUser?.id || req.body?.createdBy
    });
    sendSuccess(res, { task }, 201);
  } catch (error) {
    next(error);
  }
});

router.get("/", requireAuth, async (req, res, next) => {
  try {
    const tasks = await taskService.listTasks(req.query);
    sendSuccess(res, { tasks });
  } catch (error) {
    next(error);
  }
});

router.get("/:id", requireAuth, async (req, res, next) => {
  try {
    const detail = await taskService.getTaskDetail(req.params.id);
    sendSuccess(res, detail);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
