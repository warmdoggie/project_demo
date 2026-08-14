const express = require("express");
const { requireRoleAlways } = require("../middleware/auth");
const { createDevelopmentVisualPrefillService } = require("../services/developmentVisualPrefillService");
const { developmentVisualPrefillRunner } = require("../services/developmentVisualPrefillRunner");
const { assertDevelopmentAdmin } = require("../services/developmentVisualPrefillPolicy");
const { createHttpError } = require("../utils/errors");
const { sendSuccess } = require("../utils/response");

const PRIVATE_PROJECTION_KEYS = new Set([
  "apikey",
  "api_key",
  "authorization",
  "rawresponse",
  "raw_response",
  "secret"
]);

function publicProjection(value) {
  if (Array.isArray(value)) return value.map(publicProjection);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !PRIVATE_PROJECTION_KEYS.has(key.toLowerCase()))
    .map(([key, child]) => [key, publicProjection(child)]));
}

function route(handler) {
  return async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };
}

function requireExactConfirmation(value, code, message) {
  if (value !== true) throw createHttpError(400, code, message);
}

function createDevelopmentVisualPrefillRouter({
  service = createDevelopmentVisualPrefillService(),
  runner = developmentVisualPrefillRunner,
  env = process.env
} = {}) {
  const router = express.Router({ mergeParams: true });

  function requireDevelopmentAdmin(req, res, next) {
    try {
      assertDevelopmentAdmin(req.currentUser, env);
      next();
    } catch (error) {
      next(error);
    }
  }

  router.use(requireRoleAlways("admin"), requireDevelopmentAdmin);

  router.post("/smoke", route(async (req, res) => {
    requireExactConfirmation(
      req.body?.confirmPaidCall,
      "DEVELOPMENT_VISUAL_PAID_CALL_CONFIRMATION_REQUIRED",
      "Starting the development smoke call requires explicit confirmation"
    );
    const projectId = req.params.projectId;
    const batch = await service.startSmoke({ projectId, actor: req.currentUser });
    void runner.wake(projectId);
    sendSuccess(res, { batch: publicProjection(batch) }, 202);
  }));

  router.post("/approve-remaining", route(async (req, res) => {
    requireExactConfirmation(
      req.body?.confirmRemainingCalls,
      "DEVELOPMENT_VISUAL_REMAINING_CONFIRMATION_REQUIRED",
      "Approving the remaining development calls requires explicit confirmation"
    );
    const projectId = req.params.projectId;
    const batch = await service.approveRemaining({ projectId, actor: req.currentUser });
    void runner.wake(projectId);
    sendSuccess(res, { batch: publicProjection(batch) }, 202);
  }));

  router.get("/", route(async (req, res) => {
    const batch = await service.getBatch({ projectId: req.params.projectId, actor: req.currentUser });
    sendSuccess(res, { batch: publicProjection(batch) });
  }));

  router.post("/samples/:sampleId/retry", route(async (req, res) => {
    const projectId = req.params.projectId;
    const batch = await service.retrySample({
      projectId,
      sampleId: req.params.sampleId,
      actor: req.currentUser
    });
    void runner.wake(projectId);
    sendSuccess(res, { batch: publicProjection(batch) });
  }));

  router.patch("/samples/:sampleId/confirm", route(async (req, res) => {
    const batch = await service.confirmSample({
      projectId: req.params.projectId,
      sampleId: req.params.sampleId,
      actor: req.currentUser,
      values: req.body?.values,
      resolvedFieldIds: req.body?.resolvedFieldIds
    });
    sendSuccess(res, { batch: publicProjection(batch) });
  }));

  router.post("/bulk-confirm", route(async (req, res) => {
    requireExactConfirmation(
      req.body?.confirm,
      "DEVELOPMENT_VISUAL_BULK_CONFIRMATION_REQUIRED",
      "Bulk confirmation requires explicit confirmation"
    );
    const batch = await service.bulkConfirmZeroException({
      projectId: req.params.projectId,
      actor: req.currentUser,
      confirm: req.body.confirm,
      sampleIds: req.body?.sampleIds
    });
    sendSuccess(res, { batch: publicProjection(batch) });
  }));

  router.post("/report", route(async (req, res) => {
    const report = await service.createReport({ projectId: req.params.projectId, actor: req.currentUser });
    sendSuccess(res, { report: publicProjection(report) });
  }));

  router.get("/report", route(async (req, res) => {
    const batch = await service.getBatch({ projectId: req.params.projectId, actor: req.currentUser });
    sendSuccess(res, { report: publicProjection(batch?.report || null) });
  }));

  return router;
}

const developmentVisualPrefillRouter = createDevelopmentVisualPrefillRouter();

module.exports = developmentVisualPrefillRouter;
module.exports.createDevelopmentVisualPrefillRouter = createDevelopmentVisualPrefillRouter;
