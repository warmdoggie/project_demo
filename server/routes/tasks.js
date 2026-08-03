const express = require("express");
const taskService = require("../services/taskService");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.post("/", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const task = await taskService.createTask(req.body, req.currentUser);
    sendSuccess(res, { task }, 201);
  } catch (error) {
    next(error);
  }
});

router.get("/", async (req, res, next) => {
  try {
    const tasks = await taskService.listTasks(req.query, req.currentUser);
    sendSuccess(res, { tasks });
  } catch (error) {
    next(error);
  }
});

router.get("/:id", async (req, res, next) => {
  try {
    const detail = await taskService.getTaskDetail(req.params.id, req.currentUser);
    sendSuccess(res, detail);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
