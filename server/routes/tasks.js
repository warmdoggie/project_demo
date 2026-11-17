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

async function sendTaskWorkspaceSummaries(req, res) {
  const version = await taskService.getTaskWorkspaceSummaryVersion(req.currentUser);
  if (version) {
    const etag = `"task-summaries-${version}"`;
    res.set("Cache-Control", "private, no-cache");
    res.vary("Cookie");
    res.set("ETag", etag);
    const requestEtags = String(req.get?.("If-None-Match") || "")
      .split(/\s*,\s*/)
      .map((value) => value.replace(/^W\//, ""));
    if (requestEtags.includes("*") || requestEtags.includes(etag)) return res.status(304).end();
  }
  return sendSuccess(res, { tasks: await taskService.listTaskWorkspaceSummaries(req.currentUser) });
}

router.get("/summaries", requireAuth, async (req, res, next) => {
  try {
    await sendTaskWorkspaceSummaries(req, res);
  } catch (error) { next(error); }
});

router.post("/:id/sidebar-removal", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    sendSuccess(res, await taskService.removeTaskFromSidebar(req.params.id, req.currentUser));
  } catch (error) {
    next(error);
  }
});

router.post("/:id/copies", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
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

router.post("/:id/conversation-stop", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    sendSuccess(res, await taskService.stopConversationGeneration(req.params.id, req.body, req.currentUser));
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
module.exports.sendTaskWorkspaceSummaries = sendTaskWorkspaceSummaries;
