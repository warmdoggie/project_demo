const express = require("express");
const fidelityService = require("../services/productFidelityService");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.get("/versions/:id/verification-report", async (req, res, next) => {
  try {
    sendSuccess(res, { report: await fidelityService.getVerificationReport(req.params.id) });
  } catch (error) {
    next(error);
  }
});

router.post("/versions/:id/verification-report/manual-approve", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const report = await fidelityService.manualApproveVerification(req.params.id, req.body?.reason, req.currentUser?.id);
    sendSuccess(res, { report });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
