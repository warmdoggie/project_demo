const express = require("express");
const fidelityService = require("../services/productFidelityService");
const precisionFidelityService = require("../services/precisionFidelityService");
const generationService = require("../services/generationService");
const { readDatabase } = require("../repositories/storageRepository");
const { requireRole } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.get("/versions/:id/verification-report", async (req, res, next) => {
  try {
    const db = await readDatabase();
    const version = db.generatedVersions.find((candidate) => candidate.id === req.params.id);
    const report = version?.precisionOperationId
      ? await precisionFidelityService.getPrecisionVerificationReport(req.params.id, req.currentUser)
      : await fidelityService.getVerificationReport(req.params.id, req.currentUser);
    sendSuccess(res, { report });
  } catch (error) {
    next(error);
  }
});

router.post("/versions/:id/verification-report/manual-approve", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const report = await fidelityService.manualApproveVerification(req.params.id, req.body?.reason, req.currentUser);
    sendSuccess(res, { report });
  } catch (error) {
    next(error);
  }
});

router.post("/versions/:id/verification-report/retry", requireRole(["admin", "operator", "designer"]), async (req, res, next) => {
  try {
    const result = await generationService.retryPromptVerification(req.params.id, req.currentUser);
    sendSuccess(res, { report: result.verification.report, job: result.job });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
