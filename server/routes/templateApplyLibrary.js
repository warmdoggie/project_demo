const express = require("express");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");
const {
  listTemplateApplyLibrary,
  refreshTemplateApplyLibrary
} = require("../services/templateApplyLibraryService");

const router = express.Router();

router.get("/library", async (_req, res, next) => {
  try {
    sendSuccess(res, await listTemplateApplyLibrary());
  } catch (error) {
    next(error);
  }
});

router.post("/refresh", requireRole("admin"), async (_req, res, next) => {
  try {
    sendSuccess(res, await refreshTemplateApplyLibrary());
  } catch (error) {
    next(error);
  }
});

module.exports = router;
