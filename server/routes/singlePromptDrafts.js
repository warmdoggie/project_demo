const express = require("express");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");
const { generateSinglePromptDraft } = require("../services/singlePromptDraftService");

const router = express.Router();

router.post("/single-prompt-drafts", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    sendSuccess(res, await generateSinglePromptDraft(req.body, req.currentUser?.id), 201);
  } catch (error) {
    next(error);
  }
});

module.exports = router;
