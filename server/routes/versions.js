const express = require("express");
const versionService = require("../services/versionService");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.patch("/selection", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const result = await versionService.selectVersions(req.body?.versionIds, req.currentUser);
    sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
});

router.patch("/:id/selection", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const result = await versionService.selectVersion(req.params.id, req.currentUser);
    sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
});

router.post("/:id/revisions", requireRole(["admin", "designer"]), async (req, res, next) => {
  try {
    const result = await versionService.createRevision(req.params.id, req.body, req.currentUser);
    sendSuccess(res, result, 201);
  } catch (error) {
    next(error);
  }
});

router.post("/:id/reviews", requireRole(["admin", "reviewer"]), async (req, res, next) => {
  try {
    const result = await versionService.createReview(req.params.id, req.body, req.currentUser);
    sendSuccess(res, result, 201);
  } catch (error) {
    next(error);
  }
});

router.delete("/:id", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const result = await versionService.deleteVersion(req.params.id, req.currentUser);
    sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
