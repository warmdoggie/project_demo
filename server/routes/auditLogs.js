const express = require("express");
const auditService = require("../services/auditService");
const { requireRoleAlways } = require("../middleware/auth");
const { sendSuccess } = require("../utils/response");

const router = express.Router();

router.get("/", requireRoleAlways("admin"), async (req, res, next) => {
  try {
    const auditLogs = await auditService.listAuditLogs(req.query);
    sendSuccess(res, { auditLogs });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
